import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'url'
import { DatabaseSync } from 'node:sqlite'

const __dirname = dirname(fileURLToPath(import.meta.url))

export const name = 'dsh-offload-store'
export const inject = ['tools']

export async function apply(ctx) {
  const threshold = parseInt(ctx.config.offload?.threshold ?? 16384)
  const stubLines = parseInt(ctx.config.stub?.lines ?? 20)
  let storeDir = ctx.config.store?.dir ?? '<cwd>/.dsh-offload'
  let dbPath = ctx.config.store?.db ?? 'store.db'

  if (storeDir === '<cwd>') {
    storeDir = process.cwd()
  }

  const dbFile = join(storeDir, dbPath)
  const db = new DatabaseSync(dbFile)

  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS offloads (
        id TEXT PRIMARY KEY,
        tool TEXT NOT NULL,
        args TEXT NOT NULL,
        cwd TEXT,
        timestamp INTEGER NOT NULL,
        text TEXT NOT NULL,
        char_count INTEGER NOT NULL,
        stub TEXT
      )
    `)

    await db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS offloads_fts USING fts5(
        id, tool, args, text, content='offloads', content_rowid='rowid'
      )
    `)

    const offload = async (toolName, args, cwd, text) => {
      const id = Math.random().toString(36).slice(2, 10)
      const timestamp = Date.now()
      const charCount = text.length
      const stubLinesArray = text.split('\n').slice(0, stubLines).join('\n')
      const stub = `[offload ${id}: ${toolName} produces ${charCount} chars, following are first ${stubLinesArray.length} lines]\n${stubLinesArray}\n全文已存，用 offload_search("关键词") 或 offload_read("${id}", offset, limit) 取回`

      await db.prepare('INSERT INTO offloads VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run([
        id, toolName, JSON.stringify(args), cwd, timestamp, text, charCount, stub
      ])

      await db.prepare('INSERT INTO offloads_fts VALUES (rowid, ?, ?, ?, ?)').run([
        id, toolName, JSON.stringify(args), text
      ])

      return { id, charCount, stub }
    }

    ctx.on('tools/post-execute', async ({ result }) => {
      if (!result || !result.content || !result.content.text) return

      const text = result.content.text
      if (text.length <= threshold) return

      try {
        const cwd = result.agent?.cwd || process.cwd()
        const offloaded = await offload(result.toolName || 'unknown', result.args || {}, cwd, text)
        result.content.text = offloaded.stub
      } catch (err) {
        console.error('[dsh-offload-store] failed to offload:', err)
      }
    })

    ctx.tools.register(ctx.defineTool({
      name: 'offload_search',
      description: 'Search offloaded tool outputs by keyword. Returns id, tool name, matching snippets, total character count.',
      parameters: {
        query: { type: 'string', required: true, description: 'Search keyword' },
        limit: { type: 'number', description: 'Number of results (default 5)' }
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            results: { type: 'array', items: { type: 'object' } }
          }
        },
        render(args, value) {
          if (!value.results?.length) return [{ type: 'text', text: 'No matching offloads found.' }]
          return [
            { type: 'text', text: `Found ${value.results.length} matching offload(s):` },
            ...value.results.map(r => ({ type: 'text', text: `- [${r.id}] ${r.tool} (${r.charCount} chars)\n  ${r.snippet}` }))
          ]
        }
      },
      async execute(args) {
        const limit = args.limit || 5

        try {
          const rows = db.prepare('SELECT id, tool, char_count FROM offloads_fts WHERE offloads_fts MATCH ? ORDER BY rank LIMIT ?').all(
            [args.query, limit]
          )

          const resultIds = rows.map(r => r.id)
          const detailRows = db.prepare('SELECT id, tool, args FROM offloads WHERE id IN (' + resultIds.map(() => '?').join(',') + ')').all(
            resultIds
          )

          const snippetMap = {}
          for (const row of detailRows) {
            snippetMap[row.id] = row
          }

          return {
            results: rows.map(r => ({
              id: r.id,
              tool: snippetMap[r.id]?.tool || 'unknown',
              charCount: r.char_count || 0,
              snippet: snippetMap[r.id]?.args ? JSON.parse(snippetMap[r.id].args).slice(-3).join(' ') : ''
            }))
          }
        } catch (err) {
          throw new Error(`Search failed: ${err.message}`)
        }
      }
    }))

    ctx.tools.register(ctx.defineTool({
      name: 'offload_read',
      description: 'Read back the full content of an offloaded tool output by id. Supports offset and limit for line-by-line reading.',
      parameters: {
        id: { type: 'string', required: true, description: 'Offload id returned by offload_search' },
        offset: { type: 'number', description: 'Start line number (default 0)' },
        limit: { type: 'number', description: 'Number of lines (default 200)' }
      },
      output: {
        schema: { type: 'string' },
        render(args, value) {
          return [{ type: 'text', text: value }]
        }
      },
      async execute(args) {
        try {
          const row = db.prepare('SELECT id, text, char_count FROM offloads WHERE id = ?').get(
            [args.id]
          )

          if (!row) {
            throw new Error(`Offload ${args.id} not found`)
          }

          const text = row.text
          const lines = text.split('\n')
          const start = args.offset || 0
          const end = Math.min(start + (args.limit || 200), lines.length)
          const chunk = lines.slice(start, end)

          return chunk.join('\n')
        } catch (err) {
          throw new Error(`Read failed: ${err.message}`)
        }
      }
    }))
  } catch (err) {
    db.close()
    throw err
  }
}
