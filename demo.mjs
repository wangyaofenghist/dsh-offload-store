#!/usr/bin/env node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from './store.js'

const dir = mkdtempSync(join(tmpdir(), 'dsh-offload-demo-'))
const store = openStore({ dir, threshold: 100 })

const mockBash = Array.from({ length: 20000 }, (_, i) => `line ${i}: echo hello`).join('\n')
console.log(`[demo] mock bash output: ${mockBash.length} characters`)

const offloaded = store.offload({
  tool: 'bash',
  args: { command: 'echo hello' },
  cwd: process.cwd(),
  text: mockBash,
})

console.log(`[demo] offloaded as ${offloaded.id}`)
console.log('\n--- what the model sees ---\n')
console.log(offloaded.stub)
console.log('\n--- end stub ---\n')

const results = store.search('line 19999', 5)
console.log(`[demo] offload_search("line 19999") -> ${results.length} result(s)`)
for (const result of results) console.log(`  - [${result.id}] ${result.tool} (${result.charCount} chars)`)

const page = store.read(offloaded.id, 0, 200)
console.log(`[demo] offload_read("${offloaded.id}", 0, 200) -> ${page.returned}/${page.totalLines} lines`)

const originalFirst200 = mockBash.split('\n').slice(0, 200).join('\n')
if (page.text !== originalFirst200) {
  console.error('[demo] FAIL: read-back does not match the original lines')
  process.exit(1)
}

const tail = store.read(offloaded.id, 19990, 20)
if (!tail.text.includes('line 19999: echo hello')) {
  console.error('[demo] FAIL: tail lines missing')
  process.exit(1)
}

store.close()
rmSync(dir, { recursive: true, force: true })
console.log('\n[demo] read-back matches the original output; demo passed')