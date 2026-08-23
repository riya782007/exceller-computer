/**
 * OpenAI Responses API client.
 *
 * Two entry points:
 *   * `createOpenAiResponse` — one question, one answer. Used by the Owner
 *     Copilot and the WhatsApp reply drafter.
 *   * `runOpenAiToolLoop` — lets the model call server-side functions before it
 *     answers, which is what turns the visitor agent from something that
 *     describes services into something that works out what is wrong, prices it,
 *     and records it.
 *
 * Conversation state is passed in full on every request rather than using
 * `previous_response_id`, and `store: false` is sent, so OpenAI retains nothing
 * between turns. A repair enquiry contains a customer's device, fault and
 * sometimes their phone number; keeping that on a third party's servers when the
 * feature does not need it would be a choice, not a default.
 */

type OpenAiContent = {
  type?: unknown
  text?: unknown
}

type OpenAiOutput = {
  content?: unknown
}

/** How long any single model call may take before we give up on it. */
const REQUEST_TIMEOUT_MS = 25_000

function getRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : null
}

function extractOutputText(payload: unknown): string | null {
  const record = getRecord(payload)
  if (!record) return null

  if (typeof record.output_text === 'string' && record.output_text.trim()) {
    return record.output_text.trim()
  }

  if (!Array.isArray(record.output)) return null
  const parts: string[] = []

  for (const outputItem of record.output) {
    const output = outputItem as OpenAiOutput
    if (!Array.isArray(output.content)) continue

    for (const contentItem of output.content) {
      const content = contentItem as OpenAiContent
      if (content.type === 'output_text' && typeof content.text === 'string') {
        parts.push(content.text)
      }
    }
  }

  const text = parts.join('\n').trim()
  return text || null
}

export class OpenAiConfigurationError extends Error {
  constructor() {
    super('OpenAI is not configured. Add OPENAI_API_KEY in Vercel, then redeploy.')
  }
}

function model(): string {
  return process.env.OPENAI_MODEL || 'gpt-4.1-mini'
}

/** Single POST to /v1/responses, with the provider's error message surfaced. */
async function postResponses(body: Record<string, unknown>): Promise<unknown> {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) throw new OpenAiConfigurationError()

  // Without a timeout a stalled upstream call holds the serverless function
  // until the platform kills it, and the visitor watches a spinner until then.
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  let response: Response
  try {
    response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: model(), store: false, ...body }),
      cache: 'no-store',
      signal: controller.signal,
    })
  } catch (caught) {
    if (caught instanceof Error && caught.name === 'AbortError') {
      throw new Error('OpenAI took too long to respond.')
    }
    throw caught
  } finally {
    clearTimeout(timeout)
  }

  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const record = getRecord(payload)
    const providerError = getRecord(record?.error)
    const message = typeof providerError?.message === 'string'
      ? providerError.message
      : 'OpenAI could not generate a response.'
    throw new Error(message)
  }

  return payload
}

export async function createOpenAiResponse(input: {
  instructions: string
  prompt: string
  maxOutputTokens?: number
}): Promise<string> {
  const payload = await postResponses({
    instructions: input.instructions,
    input: input.prompt,
    max_output_tokens: input.maxOutputTokens ?? 550,
  })

  const output = extractOutputText(payload)
  if (!output) throw new Error('OpenAI returned no usable response.')
  return output
}

/* ------------------------------------------------------------------ tool loop */

/** A server-side function the model may call. `parameters` is a JSON Schema. */
export interface AgentTool {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface ToolInvocation {
  callId: string
  name: string
  /** Parsed arguments, or null when the model emitted unparseable JSON. */
  arguments: Record<string, unknown> | null
}

/**
 * Runs one tool. Whatever is returned is JSON-encoded and handed back to the
 * model, so return a shape the model can reason about — including for failures,
 * which should come back as data (`{ ok: false, error: '...' }`) rather than a
 * thrown exception, so the model can tell the visitor something useful.
 */
export type ToolExecutor = (invocation: ToolInvocation) => Promise<unknown>

export interface AgentRunResult {
  text: string
  /** Tool names in call order, for logging and for the admin transcript. */
  toolsUsed: string[]
  /** True when the loop hit its iteration cap before the model settled. */
  truncated: boolean
}

interface ParsedFunctionCall {
  /** The item exactly as returned, replayed verbatim on the next request. */
  raw: Record<string, unknown>
  callId: string
  name: string
  arguments: Record<string, unknown> | null
}

function collectFunctionCalls(payload: unknown): ParsedFunctionCall[] {
  const record = getRecord(payload)
  if (!record || !Array.isArray(record.output)) return []

  const calls: ParsedFunctionCall[] = []
  for (const item of record.output) {
    const entry = getRecord(item)
    if (!entry || entry.type !== 'function_call') continue

    const callId = typeof entry.call_id === 'string' ? entry.call_id : null
    const name = typeof entry.name === 'string' ? entry.name : null
    if (!callId || !name) continue

    let parsed: Record<string, unknown> | null = null
    if (typeof entry.arguments === 'string') {
      try {
        parsed = getRecord(JSON.parse(entry.arguments))
      } catch {
        // Left null. The executor decides how to report a malformed call, which
        // is better than aborting a conversation over one bad argument blob.
        parsed = null
      }
    }

    calls.push({ raw: entry, callId, name, arguments: parsed })
  }

  return calls
}

/**
 * Lets the model call tools until it produces an answer.
 *
 * Bounded by `maxIterations`: a model that keeps calling tools would otherwise
 * bill indefinitely and hold the request open. On hitting the cap we make one
 * final call with tools withheld, so the visitor still gets a reply written with
 * everything gathered so far instead of an error.
 */
export async function runOpenAiToolLoop(input: {
  instructions: string
  prompt: string
  tools: AgentTool[]
  execute: ToolExecutor
  maxIterations?: number
  maxOutputTokens?: number
}): Promise<AgentRunResult> {
  const maxIterations = input.maxIterations ?? 4
  const maxOutputTokens = input.maxOutputTokens ?? 700

  const toolSchema = input.tools.map((tool) => ({
    type: 'function' as const,
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    // Non-strict on purpose: triage is partial by nature. The model should be
    // able to report just the brand when that is all it has learned, rather than
    // being forced to invent the rest to satisfy a required-field contract.
    strict: false,
  }))

  const conversation: unknown[] = [{ role: 'user', content: input.prompt }]
  const toolsUsed: string[] = []

  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    const payload = await postResponses({
      instructions: input.instructions,
      input: conversation,
      tools: toolSchema,
      max_output_tokens: maxOutputTokens,
    })

    const calls = collectFunctionCalls(payload)

    if (calls.length === 0) {
      const text = extractOutputText(payload)
      if (text) return { text, toolsUsed, truncated: false }
      // No text and no tool calls means the model returned something we do not
      // understand. Treat it as a failure rather than showing the visitor blank.
      throw new Error('OpenAI returned no usable response.')
    }

    // Any text emitted alongside tool calls is the model thinking out loud; it
    // is not the final answer, so it is deliberately not shown to the visitor.
    for (const call of calls) {
      conversation.push(call.raw)
      toolsUsed.push(call.name)

      let result: unknown
      try {
        result = await input.execute({
          callId: call.callId,
          name: call.name,
          arguments: call.arguments,
        })
      } catch (caught) {
        // A broken tool must not end the conversation. Report it to the model as
        // data so it can apologise or route the visitor to WhatsApp.
        result = {
          ok: false,
          error: caught instanceof Error ? caught.message : 'tool_failed',
        }
      }

      conversation.push({
        type: 'function_call_output',
        call_id: call.callId,
        output: JSON.stringify(result ?? null),
      })
    }
  }

  // Cap reached. Ask once more with no tools available, so the model has to
  // answer from what it already gathered.
  const finalPayload = await postResponses({
    instructions: input.instructions,
    input: conversation,
    max_output_tokens: maxOutputTokens,
  })

  const text = extractOutputText(finalPayload)
  if (!text) throw new Error('OpenAI returned no usable response.')
  return { text, toolsUsed, truncated: true }
}
