import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'

const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`)
const preview = (value) => String(value ?? '').slice(0, 4000)
const route = 'llmchat-local'
// Keep the embedded chat's first request within an 8K local-model context.
const workspaceToolRows = [
  'tool-plugin-manager', 'tool-bash', 'tool-pwsh', 'tool-jobs', 'tool-fs-search', 'tool-skill', 'plan-mode',
  'tool-agent-team', 'tool-subagent-control', 'tool-subagent', 'tool-subagent-fork', 'tool-workflow',
  'tool-goal', 'tool-todo', 'tool-document', 'tool-schedule', 'tool-ask-user', 'present', 'tool-cordis',
  'creation-recommendations', 'plugin-recommendations',
]
const decisions = new Map()
const input = createInterface({ input: process.stdin })
let decisionId = 0
let harness

function observe({ method, params }) {
  if (method !== 'session.event') return
  const { sessionId, event } = params
  if (event?.type === 'tool/call') {
    const { callId, name, arguments: args } = event.data
    emit({ type: 'tool', id: `${sessionId}/${callId}`, name, arguments: preview(args) })
  }
  if (event?.type === 'tool/result') {
    const { message, error } = event.data
    const content = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
    emit({ type: 'result', id: `${sessionId}/${message.toolCallId}`, failed: !!message.isError, content: preview(error?.reason || content) })
  }
}

try {
  const first = await new Promise(resolve => {
    input.once('line', resolve)
    input.once('close', () => resolve(null))
  })
  if (!first) throw new Error('缺少 Agent 请求。')
  const { model, apiUrl, apiKey, contextWindow, text, sessionId } = JSON.parse(first)
  const endpoint = new URL(apiUrl)
  if (!['http:', 'https:'].includes(endpoint.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('请选择使用本机 OpenAI 兼容地址的模型。')
  }
  endpoint.pathname = endpoint.pathname.replace(/\/chat\/completions\/?$/, '').replace(/\/$/, '')
  if (!endpoint.pathname || endpoint.pathname === '/') endpoint.pathname = '/v1'
  const patch = join(process.env.DSH_HOME, 'llmchat-model.yml')
  await writeFile(patch, JSON.stringify([
    { id: 'system-prompt', config: { personaPrefix: 'Help the user with their request. When asked to read a web page, use web_fetch and cite the source.' } },
    ...workspaceToolRows.map(id => ({ id, disabled: true })),
    { insert: [{
    id: 'llmchat-local-provider', name: '@deepseek-ai/dsh-llm-pi-ai/provider', config: {
      provider: route, displayName: 'LLMChat 本地模型', api: 'openai-completions', baseURL: endpoint.href.replace(/\/$/, ''),
      apiKeyEnv: 'LLMCHAT_DSH_LOCAL_KEY', retryPolicy: { mode: 'normal', maxRetries: 0 },
      compat: { supportsDeveloperRole: false, supportsStore: false, supportsReasoningEffort: false },
      models: [{ id: model, contextWindow, maxTokens: Math.min(4096, Math.floor(contextWindow / 2)) }],
    },
    }] },
  ]))

  input.on('line', line => {
    const { id, allow } = JSON.parse(line)
    decisions.get(id)?.(allow === true ? 'allowed-once' : 'rejected')
    decisions.delete(id)
  })
  input.on('close', () => { for (const resolve of decisions.values()) resolve('cancelled') })
  harness = new DeepSeekHarness({
    profile: 'sdk', provider: route, model, patches: [patch], initializeTimeoutMs: 35_000, approvalRequests: true,
    dshBin: fileURLToPath(new URL('./node_modules/@deepseek-ai/dsh/lib/bin.js', import.meta.url)),
    env: { ...process.env, LLMCHAT_DSH_LOCAL_KEY: apiKey || 'local' },
  })
  await harness.client.start()
  harness.client.onRequest(async (method, params) => {
    if (method !== 'approval/request') throw new Error('请在 dsh 工作区使用这个交互。')
    const id = ++decisionId
    const outcome = await new Promise(resolve => {
      decisions.set(id, resolve)
      emit({ type: 'approval', id, name: params.toolName, reason: params.reason })
    })
    return { outcome }
  })
  const session = sessionId ? await harness.resumeSession(sessionId) : harness.session()
  if (!sessionId) await session.getWorkingDirectory()
  emit({ type: 'session', id: session.id })
  const result = await session.run(text, { onNotification: observe })
  const terminal = result.events.findLast(event => event.type === 'turn/end')?.data.reason
  const message = terminal?.error?.message || result.finalResponse
  emit({ type: 'finish', text: message, failed: ['error', 'blocked', 'max-tokens'].includes(result.finishReason), reason: result.finishReason })
} catch (error) {
  emit({ type: 'finish', text: error.message, failed: true })
} finally {
  input.close()
  process.stdin.pause()
  await harness?.close()
}
