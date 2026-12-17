import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, shouldOffload, buildStub } from '../store.js'

const bigText = Array.from({ length: 3000 }, (_, i) => `line ${i}: hello world`).join('\n')

function tempStore(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'offload-test-'))
  const store = openStore({ dir, threshold: 100, ...options })
  return { store, cleanup: () => { store.close(); rmSync(dir, { recursive: true, force: true }) } }
}

test('shouldOffload respects the threshold and disables at zero', () => {
  assert.equal(shouldOffload('x'.repeat(99), 100), false)
  assert.equal(shouldOffload('x'.repeat(101), 100), true)
  assert.equal(shouldOffload('x'.repeat(1_000_000), 0), false)
})

test('buildStub shows the head, the size, and how to retrieve', () => {
  const stub = buildStub({ id: 'abcd1234', tool: 'bash', text: bigText, stubLines: 5 })
  assert.match(stub, /offloaded abcd1234/)
  assert.match(stub, /bash/)
  assert.match(stub, /line 0: hello world/)
  assert.match(stub, /line 4: hello world/)
  assert.doesNotMatch(stub, /line 5: hello world/)
  assert.match(stub, /offload_search/)
  assert.match(stub, /offload_read\("abcd1234"/)
})

test('offload, search, and read round-trip exactly', () => {
  const { store, cleanup } = tempStore()
  try {
    const offloaded = store.offload({ tool: 'bash', args: { command: 'test' }, cwd: '/tmp', text: bigText })
    assert.equal(offloaded.charCount, bigText.length)

    const found = store.search('line 2999')
    assert.equal(found.length, 1)
    assert.equal(found[0].id, offloaded.id)
    assert.match(found[0].snippet, /line 2999/)

    const head = store.read(offloaded.id, 0, 200)
    assert.equal(head.text, bigText.split('\n').slice(0, 200).join('\n'))
    assert.equal(head.totalLines, 3000)

    const tail = store.read(offloaded.id, 2990, 20)
    assert.match(tail.text, /line 2999: hello world/)
    assert.equal(tail.offset + tail.returned, 3000)
  } finally {
    cleanup()
  }
})

test('search with no match returns an empty list', () => {
  const { store, cleanup } = tempStore()
  try {
    store.offload({ tool: 'bash', args: {}, cwd: '/tmp', text: bigText })
    assert.deepEqual(store.search('nothing-matches-this-token'), [])
  } finally {
    cleanup()
  }
})

test('read of an unknown id throws, so the plugin can fail open', () => {
  const { store, cleanup } = tempStore()
  try {
    assert.throws(() => store.read('missing', 0, 10), /not found/)
  } finally {
    cleanup()
  }
})