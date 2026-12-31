import { describe, expect, test } from "bun:test"
import type { Message } from "@opencode-ai/sdk/v2/client"
import { getSessionCompactionTimes, getSessionContext, getSessionTokensUsed } from "./session-context-metrics"

const assistant = (
  id: string,
  tokens: { input: number; output: number; reasoning: number; read: number; write: number },
  cost: number,
  providerID = "openai",
  modelID = "gpt-4.1",
) => {
  return {
    id,
    role: "assistant",
    providerID,
    modelID,
    cost,
    tokens: {
      input: tokens.input,
      output: tokens.output,
      reasoning: tokens.reasoning,
      cache: {
        read: tokens.read,
        write: tokens.write,
      },
    },
    time: { created: 1 },
  } as unknown as Message
}

const user = (id: string) => {
  return {
    id,
    role: "user",
    cost: 0,
    time: { created: 1 },
  } as unknown as Message
}

const compactionSummary = (id: string, completed: boolean) => {
  return {
    id,
    role: "assistant",
    providerID: "openai",
    modelID: "gpt-4.1",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1 },
    summary: true,
    finish: completed ? "stop" : undefined,
    error: completed ? undefined : { name: "UnknownError", data: {} },
  } as unknown as Message
}

describe("getSessionContext", () => {
  test("computes token totals and usage from latest assistant with tokens", () => {
    const messages = [
      user("u1"),
      assistant("a1", { input: 600, output: 200, reasoning: 100, read: 50, write: 50 }, 0.5),
      assistant("a2", { input: 300, output: 100, reasoning: 50, read: 25, write: 25 }, 1.25),
    ]
    const providers = [
      {
        id: "openai",
        name: "OpenAI",
        models: {
          "gpt-4.1": {
            name: "GPT-4.1",
            limit: { context: 1000 },
          },
        },
      },
    ]

    const ctx = getSessionContext(messages, providers)

    expect(ctx?.message.id).toBe("a2")
    expect(ctx?.total).toBe(500)
    expect(ctx?.input).toBe(300)
    expect(ctx?.usage).toBe(50)
    expect(ctx?.providerLabel).toBe("OpenAI")
    expect(ctx?.modelLabel).toBe("GPT-4.1")
  })

  test("preserves fallback labels and null usage when model metadata is missing", () => {
    const messages = [assistant("a1", { input: 40, output: 10, reasoning: 0, read: 0, write: 0 }, 0.1, "p-1", "m-1")]
    const providers = [{ id: "p-1", models: {} }]

    const ctx = getSessionContext(messages, providers)

    expect(ctx?.providerLabel).toBe("p-1")
    expect(ctx?.modelLabel).toBe("m-1")
    expect(ctx?.limit).toBeUndefined()
    expect(ctx?.usage).toBeNull()
  })

  test("recomputes when message array is mutated in place", () => {
    const messages = [assistant("a1", { input: 10, output: 10, reasoning: 10, read: 10, write: 10 }, 0.25)]
    const providers = [{ id: "openai", models: {} }]

    const one = getSessionContext(messages, providers)
    messages.push(assistant("a2", { input: 100, output: 20, reasoning: 0, read: 0, write: 0 }, 0.75))
    const two = getSessionContext(messages, providers)

    expect(one?.message.id).toBe("a1")
    expect(two?.message.id).toBe("a2")
  })

  test("returns undefined when inputs are undefined", () => {
    const ctx = getSessionContext(undefined, undefined)

    expect(ctx).toBeUndefined()
  })
})

describe("getSessionTokensUsed", () => {
  test("adds the compacted era total to the current era", () => {
    const messages = [
      user("u1"),
      assistant("a1", { input: 600, output: 200, reasoning: 100, read: 50, write: 50 }, 0.5),
      user("u2"),
      compactionSummary("s1", true),
      user("u3"),
      assistant("a2", { input: 300, output: 100, reasoning: 50, read: 25, write: 25 }, 1.25),
    ]

    expect(getSessionTokensUsed(messages)).toBe(1500)
  })

  test("accumulates every era across multiple compactions", () => {
    const messages = [
      user("u1"),
      assistant("a1", { input: 600, output: 200, reasoning: 100, read: 50, write: 50 }, 0.5),
      user("u2"),
      compactionSummary("s1", true),
      user("u3"),
      assistant("a2", { input: 600, output: 200, reasoning: 100, read: 50, write: 50 }, 0.5),
      user("u4"),
      compactionSummary("s2", true),
      user("u5"),
      assistant("a3", { input: 150, output: 30, reasoning: 10, read: 5, write: 5 }, 0.4),
    ]

    expect(getSessionTokensUsed(messages)).toBe(2200)
  })

  test("does not double count an era when a failed compaction is retried", () => {
    const messages = [
      user("u1"),
      assistant("a1", { input: 600, output: 200, reasoning: 100, read: 50, write: 50 }, 0.5),
      user("u2"),
      compactionSummary("s1", false),
      user("u3"),
      assistant("a2", { input: 600, output: 200, reasoning: 100, read: 50, write: 50 }, 0.5),
      user("u4"),
      compactionSummary("s2", true),
      user("u5"),
      assistant("a3", { input: 150, output: 30, reasoning: 10, read: 5, write: 5 }, 0.4),
    ]

    expect(getSessionTokensUsed(messages)).toBe(1200)
  })

  test("returns the current era total when the session was never compacted", () => {
    const messages = [
      user("u1"),
      assistant("a1", { input: 600, output: 200, reasoning: 100, read: 50, write: 50 }, 0.5),
    ]

    expect(getSessionTokensUsed(messages)).toBe(1000)
  })

  test("returns zero when no assistant message has tokens", () => {
    expect(getSessionTokensUsed([user("u1")])).toBe(0)
    expect(getSessionTokensUsed([])).toBe(0)
    expect(getSessionTokensUsed(undefined)).toBe(0)
  })
})

describe("getSessionCompactionTimes", () => {
  test("counts each completed compaction", () => {
    const messages = [
      user("u1"),
      assistant("a1", { input: 600, output: 200, reasoning: 100, read: 50, write: 50 }, 0.5),
      user("u2"),
      compactionSummary("s1", true),
      user("u3"),
      assistant("a2", { input: 600, output: 200, reasoning: 100, read: 50, write: 50 }, 0.5),
      user("u4"),
      compactionSummary("s2", true),
      user("u5"),
      assistant("a3", { input: 150, output: 30, reasoning: 10, read: 5, write: 5 }, 0.4),
    ]

    expect(getSessionCompactionTimes(messages)).toBe(2)
  })

  test("does not count a failed compaction", () => {
    const messages = [
      user("u1"),
      assistant("a1", { input: 600, output: 200, reasoning: 100, read: 50, write: 50 }, 0.5),
      user("u2"),
      compactionSummary("s1", false),
      user("u3"),
      assistant("a2", { input: 600, output: 200, reasoning: 100, read: 50, write: 50 }, 0.5),
    ]

    expect(getSessionCompactionTimes(messages)).toBe(0)
  })

  test("does not count a finished summary that errored", () => {
    const errored = { ...compactionSummary("s1", true), error: { name: "UnknownError", data: {} } } as unknown as Message

    expect(getSessionCompactionTimes([errored])).toBe(0)
  })

  test("returns zero when the session was never compacted", () => {
    expect(
      getSessionCompactionTimes([
        user("u1"),
        assistant("a1", { input: 600, output: 200, reasoning: 100, read: 50, write: 50 }, 0.5),
      ]),
    ).toBe(0)
    expect(getSessionCompactionTimes([])).toBe(0)
    expect(getSessionCompactionTimes(undefined)).toBe(0)
  })
})
