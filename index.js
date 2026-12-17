import { defineTool } from '@deepseek-ai/dsh-tools'
import { openStore, shouldOffload } from './store.js'

export const name = 'dsh-offload-store'
export const inject = ['tools']

function resolveConfig(config = {}) {
  const dir = config.store?.dir ?? '.dsh-offload'
  return {
    dir: dir === '<cwd>' ? process.cwd() : dir,
    threshold: Number(config.offload?.threshold ?? 16384),
    stubLines: Number(config.stub?.lines ?? 20),
  }
}

function textOnly(content) {
  return content.filter(block => block.type === 'text')
}

function replaceText(content, stubText) {
  let placed = false
  const next = []
  for (const block of content) {
    if (block.type !== 'text') {
      next.push(block)
      continue
    }
    if (!placed) {
      next.push({ type: 'text', text: stubText })
      placed = true
    }
  }
  return next
}

export function apply(ctx, config) {
  const { dir, threshold, stubLines } = resolveConfig(config)
  const store = openStore({ dir, threshold, stubLines })

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (result.isError) return decision
    if (decision.kind !== 'accept') return decision
    if (decision.value !== undefined) return decision

    try {
      const content = decision.content ?? result.content
      if (!Array.isArray(content)) return decision
      const texts = textOnly(content)
      const text = texts.map(block => block.text).join('\n')
      if (!shouldOffload(text, threshold)) return decision

      const offloaded = store.offload({
        tool: exec.name,
        args: exec.arguments,
        cwd: process.cwd(),
        text,
      })
      return { ...decision, content: replaceText(content, offloaded.stub) }
    } catch (error) {
      console.error('[dsh-offload-store] offload failed, keeping original result:', error)
      return decision
    }
  })

  ctx.tools.register(
    defineTool({
      name: 'offload_search',
      description:
        'Search previously offloaded tool outputs by keyword. Returns matching ids, tool names, character counts, and snippets.',
      parameters: {
        query: { type: 'string', required: true, description: 'Keyword or phrase to search for' },
        limit: { type: 'number', description: 'Maximum results (default 5)' },
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            results: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  tool: { type: 'string' },
                  charCount: { type: 'number' },
                  snippet: { type: 'string' },
                },
              },
            },
          },
        },
        render: (_args, value) => {
          if (!value.results.length) return [{ type: 'text', text: 'No matching offloads.' }]
          const lines = value.results.map(
            item => `- [${item.id}] ${item.tool} (${item.charCount} chars)\n  ${item.snippet}`
          )
          return [{ type: 'text', text: `Found ${value.results.length} offload(s):\n${lines.join('\n')}` }]
        },
      },
      execute: args => ({ results: store.search(args.query, args.limit ?? 5) }),
    })
  )

  ctx.tools.register(
    defineTool({
      name: 'offload_read',
      description:
        'Read back an offloaded tool output by id. Returns the requested line range and how many lines remain.',
      parameters: {
        id: { type: 'string', required: true, description: 'Offload id from offload_search or the stub' },
        offset: { type: 'number', description: 'First line to return (0-based, default 0)' },
        limit: { type: 'number', description: 'Number of lines (default 200)' },
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            text: { type: 'string' },
            offset: { type: 'number' },
            returned: { type: 'number' },
            totalLines: { type: 'number' },
          },
        },
        render: (_args, value) => {
          const remaining = value.totalLines - value.offset - value.returned
          const note = remaining > 0 ? `\n\n[${remaining} more lines; call offload_read("${
            _args.id
          }", ${value.offset + value.returned}) to continue]` : ''
          return [{ type: 'text', text: value.text + note }]
        },
      },
      execute: args => store.read(args.id, args.offset ?? 0, args.limit ?? 200),
    })
  )
}