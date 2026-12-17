#!/usr/bin/env node

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'url'
import { DatabaseSync } from 'node:sqlite'

const __dirname = dirname(fileURLToPath(import.meta.url))

async function main() {
  const storeDir = join(process.cwd(), '.dsh-offload')
  const dbFile = join(storeDir, 'store.db')
  await mkdir(storeDir, { recursive: true })
  const threshold = 100

  console.log('[demo] creating mock 200KB bash output...')

  const mockBash = 'echo hello\n'.repeat(50000)

  console.log(`[demo] generated ${mockBash.length} characters`)

  console.log('[demo] storing to SQLite DB...')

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

    const id = Math.random().toString(36).slice(2, 10)
    const charCount = mockBash.length
    const stubLinesArray = mockBash.split('\n').slice(0, 20).join('\n')
    const stub = `[offload ${id}: bash produces ${charCount} chars, following are first ${stubLinesArray.length} lines]\n${stubLinesArray}\n全文已存，用 offload_search("关键词") 或 offload_read("${id}", offset, limit) 取回`

    await db.prepare('INSERT INTO offloads VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, 'bash', JSON.stringify(['echo', 'hello']), process.cwd(), Date.now(), mockBash, charCount, stub)

    await db.prepare('INSERT INTO offloads_fts VALUES (?, ?, ?, ?)').run(id, 'bash', JSON.stringify(['echo', 'hello']), mockBash)

    console.log(`[demo] stored with id ${id}`)

    console.log('[demo] showing stub...')
    console.log('\n--- STUB ---\n')
    console.log(stub)
    console.log('\n--- END STUB ---\n')

    console.log('[demo] searching for "hello"...')
    const searchRows = db.prepare('SELECT id FROM offloads_fts WHERE offloads_fts MATCH ? ORDER BY rank LIMIT 5').all(
      'hello'
    )
    console.log(`Found ${searchRows.length} result(s):`)
    for (const row of searchRows) {
      const detail = db.prepare('SELECT id, tool, char_count FROM offloads WHERE id = ?').get(
        row.id
      )
      console.log(`  - [${row.id}] ${detail.tool} (${detail.char_count} chars)`)
    }

    console.log('\n[demo] reading back with offload_read...')
    const readText = db.prepare('SELECT text FROM offloads WHERE id = ?').get(searchRows[0].id)
    const readLines = readText.text.split('\n')
    const start = 0
    const end = Math.min(start + 200, readLines.length)
    const readChunk = readLines.slice(start, end)
    console.log('First 200 lines:')
    console.log(readChunk.join('\n'))

    console.log('\n[demo] verifying consistency...')
    console.log(`Original length: ${mockBash.length}`)
    console.log(`Read chunk length: ${readChunk.join('\n').length}`)

    console.log('\n[demo] demo completed successfully!')
  } finally {
    db.close()
  }
}

main().catch(err => {
  console.error('[demo] error:', err)
  process.exit(1)
})
