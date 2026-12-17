import { describe, expect, it, mock } from "bun:test"
import { createRevinelClient, normalizeAdContext } from "./index"

describe("ad context", () => {
  it("uses a stable URL on the server without forwarding private input", async () => {
    const calls: string[] = []
    async function fetcher(url: RequestInfo | URL, init?: RequestInit) {
      calls.push(String(url))
      expect(init?.referrerPolicy).toBe("no-referrer")
      return Response.json({ ads: [] })
    }
    fetcher.preconnect = mock(() => {})
    const client = createRevinelClient({ workspaceId: "ws_1", fetch: fetcher })
    const context = {
      position: " LIST ",
      path: "/alternatives/jira/?q=secret#private",
      topics: ["tools", "AI", "tools"],
      intent: "Compare",
      section: "Directory",
      body: "private",
    }
    await client.getAd({ context })
    await client.getAd({
      context: { ...context, path: "/alternatives/jira", topics: ["ai", "tools"] },
    })
    await client.getAd({ context: { ...context, intent: "replace" } })
    expect(calls[0]).toBe(calls[1])
    expect(calls[2]).not.toBe(calls[0])
    expect(decodeURIComponent(calls[0] ?? "")).toEndWith(
      "count=1&context[position]=list&context[path]=/alternatives/jira&context[topics]=ai,tools&context[intent]=compare&context[section]=directory",
    )
  })

  it("accepts a public product without a path and drops invalid identifiers", () => {
    const position = "first"
    expect(normalizeAdContext({ position, product: " Google-Analytics " })).toEqual({
      position,
      product: "google-analytics",
    })
    expect(normalizeAdContext({ position, product: "personal query" })).toBeUndefined()
    expect(normalizeAdContext({ position, product: "a".repeat(33), topics: ["privacy"] })).toEqual({
      position,
      topics: ["privacy"],
    })
  })

  it("keeps the publisher's main topic separate from sorted page and nearby labels", () => {
    const position = "first"
    expect(
      normalizeAdContext({
        position,
        primaryTopic: " Hosting ",
        topics: ["Hosting", "Cloud"],
        nearbyTopics: ["Storage", "backup", "storage", "someone@example.org"],
      }),
    ).toEqual({
      position,
      primaryTopic: "hosting",
      topics: ["cloud", "hosting"],
      nearbyTopics: ["backup", "storage"],
    })
    expect(normalizeAdContext({ position, primaryTopic: "Hosting" })).toEqual({
      position,
      primaryTopic: "hosting",
    })
    expect(normalizeAdContext({ position, nearbyTopics: ["cloud"] })).toEqual({
      position,
      nearbyTopics: ["cloud"],
    })
    expect(normalizeAdContext({ position, primaryTopic: "a private search" })).toBeUndefined()
    expect(
      normalizeAdContext({ position, path: "/", nearbyTopics: Array(9).fill("a") }),
    ).toBeUndefined()
  })

  it("drops sensitive routes and unbounded values", () => {
    for (const path of [
      "/search/secret",
      "/user/alice",
      "/users/123",
      "/inbox/a",
      "/account",
      "/profile/alice",
      "//host",
      "https://example.test/",
      "/a/../b",
      "/a%2fb",
      "/a/b/c/d/e",
      "/a@example.com",
    ]) {
      expect(normalizeAdContext({ position: "card", path, topics: ["public"] })).toBeUndefined()
    }
    expect(normalizeAdContext({ position: "a".repeat(33), path: "/" })).toBeUndefined()
    expect(normalizeAdContext({ position: "card", topics: Array(9).fill("a") })).toBeUndefined()
    expect(normalizeAdContext({ position: "card", topics: ["search terms"] })).toBeUndefined()
  })

  it("sends a new event per view and allows explicit retries", async () => {
    const bodies: { decisionId: string; eventId: string }[] = []
    async function fetcher(_url: RequestInfo | URL, init?: RequestInit) {
      bodies.push(JSON.parse(String(init?.body)))
      return Response.json({ success: true })
    }
    fetcher.preconnect = mock(() => {})
    const client = createRevinelClient({
      workspaceId: "ws_1",
      fetch: fetcher,
      apiUrl: "http://localhost",
    })
    const decisionId = crypto.randomUUID()
    await client.recordRender("ad", { decisionId })
    await client.recordImpression("ad", { decisionId })
    await client.recordImpression("ad", bodies[1])
    expect(bodies[0]?.decisionId).toBe(decisionId)
    expect(bodies[0]?.eventId).not.toBe(bodies[1]?.eventId)
    expect(bodies[1]).toEqual(bodies[2])
  })
})
