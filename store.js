import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

export function shouldOffload(text, threshold) {
  return threshold > 0 && text.length > threshold
}

export function buildStub({ id, tool, text, stubLines }) {
  const lines = text.split('\n')
  const shown = lines.slice(0, stubLines).join('\n')
  return [
    `[offloaded ${id}: ${tool} produced ${text.length} characters; showing the first ${Math.min(stubLines, lines.length)} lines]`,
    shown,
    `Full output is stored locally. Use offload_search("keyword") to find it or offload_read("${id}", offset, limit) to read it back.`,
  ].join('\n')
}

export function openStore({ dir, threshold = 16384, stubLines = 20 }) {
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, 'store.db'))

  db.exec(`
    CREATE TABLE IF NOT EXISTS offloads (
      id TEXT PRIMARY KEY,
      tool TEXT NOT NULL,
      args TEXT NOT NULL,
      cwd TEXT,
      timestamp INTEGER NOT NULL,
      text TEXT NOT NULL,
      char_count INTEGER NOT NULL
    )
  `)
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS offloads_fts USING fts5(id, tool, args, text)
  `)

  const insert = db.prepare(
    'INSERT INTO offloads (id, tool, args, cwd, timestamp, text, char_count) VALUES (?, ?, ?, ?, ?, ?, ?)'
  )
  const insertFts = db.prepare('INSERT INTO offloads_fts (id, tool, args, text) VALUES (?, ?, ?, ?)')
  const searchStmt = db.prepare(`
    SELECT f.id, f.tool, o.char_count, snippet(offloads_fts, 3, '', '', '…', 12) AS snippet
    FROM offloads_fts f JOIN offloads o ON o.id = f.id
    WHERE offloads_fts MATCH ? ORDER BY rank LIMIT ?
  `)
  const readStmt = db.prepare('SELECT tool, text, char_count FROM offloads WHERE id = ?')

  function quoteFts(query) {
    return query
      .split(/\s+/)
      .filter(Boolean)
      .map(token => `"${token.replace(/"/g, '""')}"`)
      .join(' ')
  }

  return {
    threshold,
    stubLines,

    offload({ tool, args, cwd, text }) {
      const id = randomUUID().slice(0, 8)
      const argsJson = JSON.stringify(args ?? {})
      insert.run(id, tool, argsJson, cwd ?? '', Date.now(), text, text.length)
      insertFts.run(id, tool, argsJson, text)
      return { id, charCount: text.length, stub: buildStub({ id, tool, text, stubLines }) }
    },

    search(query, limit = 5) {
      const match = quoteFts(query)
      if (!match) return []
      return searchStmt.all(match, limit).map(row => ({
        id: row.id,
        tool: row.tool,
        charCount: row.char_count,
        snippet: row.snippet,
      }))
    },

    read(id, offset = 0, limit = 200) {
      const row = readStmt.get(id)
      if (!row) throw new Error(`offload ${id} not found`)
      const lines = row.text.split('\n')
      const start = Math.max(0, offset)
      const end = Math.min(start + Math.max(1, limit), lines.length)
      return {
        tool: row.tool,
        text: lines.slice(start, end).join('\n'),
        offset: start,
        returned: end - start,
        totalLines: lines.length,
        charCount: row.char_count,
      }
    },

    close() {
      db.close()
    },
  }
}