import type { AssistantMessage, Message } from "@opencode-ai/sdk/v2/client"

type Provider = {
  id: string
  name?: string
  models: Record<string, Model | undefined>
}

type Model = {
  name?: string
  limit: {
    context: number
  }
}

type Context = {
  message: AssistantMessage
  provider?: Provider
  model?: Model
  providerLabel: string
  modelLabel: string
  limit: number | undefined
  input: number
  total: number
  usage: number | null
}

const tokenTotal = (msg: AssistantMessage) => {
  return msg.tokens.input + msg.tokens.output + msg.tokens.reasoning + msg.tokens.cache.read + msg.tokens.cache.write
}

const lastAssistantWithTokens = (messages: Message[]) => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg.role !== "assistant") continue
    if (tokenTotal(msg) <= 0) continue
    return msg
  }
}

// Only a completed compaction (finish set, no error) actually replaced the context.
const completedCompaction = (message: AssistantMessage) => !!message.summary && !!message.finish && !message.error

// Sums the context size of every compaction era: each completed compaction closes an era
// whose total is the last assistant token total before it, and the current era contributes
// its running total. This keeps the session-wide figure growing across compactions, which
// reset the "Total Tokens" stat to the compacted context.
export function getSessionTokensUsed(messages: Message[] = []) {
  let total = 0
  let era = 0
  for (const message of messages) {
    if (message.role !== "assistant") continue
    if (message.summary) {
      if (completedCompaction(message)) {
        total += era
        era = 0
      }
      continue
    }
    const tokens = tokenTotal(message)
    if (tokens > 0) era = tokens
  }
  return total + era
}

export function getSessionCompactionTimes(messages: Message[] = []) {
  return messages.filter((message) => message.role === "assistant" && completedCompaction(message)).length
}

const build = (messages: Message[] = [], providers: Provider[] = []): Context | undefined => {
  const message = lastAssistantWithTokens(messages)
  if (!message) return undefined

  const provider = providers.find((item) => item.id === message.providerID)
  const model = provider?.models[message.modelID]
  const limit = model?.limit.context
  const total = tokenTotal(message)

  return {
    message,
    provider,
    model,
    providerLabel: provider?.name ?? message.providerID,
    modelLabel: model?.name ?? message.modelID,
    limit,
    input: message.tokens.input,
    total,
    usage: limit ? Math.round((total / limit) * 100) : null,
  }
}

export function getSessionContext(messages: Message[] = [], providers: Provider[] = []) {
  return build(messages, providers)
}
