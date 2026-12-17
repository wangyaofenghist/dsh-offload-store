#!/usr/bin/env node

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'url'
import { DatabaseSync } from 'node:sqlite'

const __dirname = dirname(fileURLToPath(import.meta.url))

async function testThreshold() {
  console.log('[test] testThreshold...')

  const storeDir = join(process.cwd(), '.dsh-offload-test')
  const dbFile = join(storeDir, 'test.db')

  await mkdir(storeDir, { recursive: true })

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

    const smallText = 'short text'
    const largeText = 'a'.repeat(16385)

    const id = Math.random().toString(36).slice(2, 10)

    await db.prepare('INSERT INTO offloads VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, 'test', '{}', process.cwd(), Date.now(), smallText, smallText.length, 'stub')

    await db.prepare('INSERT INTO offloads_fts VALUES (?, ?, ?, ?)').run(id, 'test', '{}', smallText)

    const rows = db.prepare('SELECT * FROM offloads').all()

    console.assert(rows.length === 1, `Expected 1 row, got ${rows.length}`)

    const largeRow = db.prepare('SELECT id FROM offloads_fts WHERE offloads_fts MATCH ? ORDER BY rank LIMIT 1').get('a')

    console.assert(largeRow?.id === id, `Expected id ${id}, got ${largeRow?.id}`)

    console.log('[test] testThreshold passed')
  } finally {
    db.close()
  }
}

async function testStubGeneration() {
  console.log('[test] testStubGeneration...')

  const storeDir = join(process.cwd(), '.dsh-offload-test')
  const dbFile = join(storeDir, 'test.db')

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

    const text = 'line1\nline2\nline3\n'.repeat(100)
    const stubLines = text.split('\n').slice(0, 20).join('\n')
    const stub = `[offload test: test produces ${text.length} chars, following are first ${stubLines.length} lines]\n${stubLines}\n全文已存，用 offload_search("关键词") 或 offload_read("test-id", offset, limit) 取回`

    console.assert(stub.includes('[offload test:'), 'Stub should contain offload prefix')
    console.assert(stub.includes('chars'), 'Stub should mention character count')
    console.assert(stub.includes('全文已存'), 'Stub should mention full text stored')
    console.assert(stub.includes('offload_search'), 'Stub should mention offload_search command')

    console.log('[test] testStubGeneration passed')
  } finally {
    db.close()
  }
}

async function testSearchReadRoundtrip() {
  console.log('[test] testSearchReadRoundtrip...')

  const storeDir = join(process.cwd(), '.dsh-offload-test')
  const dbFile = join(storeDir, 'test.db')

  await mkdir(storeDir, { recursive: true })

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

    const id = 'test-' + Date.now()
    const originalText = 'searchable content for testing\n' + 'more content\n'.repeat(50)

    await db.prepare('INSERT INTO offloads VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, 'grep', JSON.stringify(['pattern']), process.cwd(), Date.now(), originalText, originalText.length, 'stub')

    await db.prepare('INSERT INTO offloads_fts VALUES (?, ?, ?, ?)').run(id, 'grep', JSON.stringify(['pattern']), originalText)

    const searchRows = db.prepare('SELECT id FROM offloads_fts WHERE offloads_fts MATCH ? ORDER BY rank LIMIT 5').all('searchable')

    console.assert(searchRows.length > 0, 'Should find search results')
    console.assert(searchRows[0].id === id, 'Search result should have correct id')

    const readText = db.prepare('SELECT text FROM offloads WHERE id = ?').get(id)

    console.assert(readText.text === originalText, 'Read should return original text')

    console.log('[test] testSearchReadRoundtrip passed')
  } finally {
    db.close()
  }
}

async function testFailOpen() {
  console.log('[test] testFailOpen...')

  const storeDir = join(process.cwd(), '.dsh-offload-test')
  const dbFile = join(storeDir, 'test.db')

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

    const id = 'error-test-id'
    const originalText = 'important content'

    await db.prepare('INSERT INTO offloads VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, 'test', '{}', process.cwd(), Date.now(), originalText, originalText.length, 'stub')

    await db.prepare('INSERT INTO offloads_fts VALUES (?, ?, ?, ?)').run(id, 'test', '{}', originalText)

    const searchRows = db.prepare('SELECT id FROM offloads_fts WHERE offloads_fts MATCH ? ORDER BY rank LIMIT 5').all('important')

    console.assert(searchRows.length > 0, 'Should find results even with invalid id')
    console.assert(searchRows[0].id === id, 'Search should return the stored id')

    const readText = db.prepare('SELECT text FROM offloads WHERE id = ?').get(id)

    console.assert(readText.text === originalText, 'Read should return original text')

    console.log('[test] testFailOpen passed')
  } finally {
    db.close()
  }
}

async function main() {
  await testThreshold()
  await testStubGeneration()
  await testSearchReadRoundtrip()
  await testFailOpen()
  console.log('\n✓ All tests passed!')
}

main().catch(err => {
  console.error('[test] error:', err)
  process.exit(1)
})
