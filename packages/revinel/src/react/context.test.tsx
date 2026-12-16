import { afterEach, expect, it, jest, mock } from "bun:test"
import { act, cleanup, render } from "@testing-library/react"
import { StrictMode } from "react"
import { useAd, useAds, useTracking } from "./hooks"
import { RevinelProvider } from "./provider"
import { fireIntersect } from "./test-setup"

afterEach(() => {
  cleanup()
  jest.useRealTimers()
})

it("clears both hooks on navigation and ignores late responses", async () => {
  const requests: ((response: Response) => void)[] = []
  async function fetcher() {
    return new Promise<Response>(resolve => requests.push(resolve))
  }
  fetcher.preconnect = mock(() => {})
  function Page({ topic }: { topic: string }) {
    const context = { position: "list", topics: [topic] }
    const ad = useAd({ context })
    const ads = useAds({ context, count: 2 })
    return (
      <span>
        {ad.data?.id}/{ads.data[0]?.id}
      </span>
    )
  }
  function page(topic: string) {
    return (
      <RevinelProvider workspaceId="ws_1" fetch={fetcher}>
        <Page topic={topic} />
      </RevinelProvider>
    )
  }
  async function finish(index: number, id: string) {
    await act(async () => {
      requests[index]?.(Response.json({ ads: [{ id }] }))
      requests[index + 1]?.(Response.json({ ads: [{ id }] }))
    })
  }
  const view = render(page("hosting"))
  await finish(0, "host")
  expect(view.container.textContent).toBe("host/host")
  view.rerender(page("HOSTING"))
  expect(requests).toHaveLength(2)
  view.rerender(page("analysis"))
  expect(view.container.textContent).toBe("/")
  view.rerender(page("design"))
  await finish(4, "design")
  await finish(2, "late")
  expect(view.container.textContent).toBe("design/design")
})

it("counts a cached ad again after a visit to an empty page", () => {
  jest.useFakeTimers()
  const events: string[] = []
  async function fetcher(url: RequestInfo | URL) {
    events.push(new URL(String(url)).pathname)
    return Response.json({ success: true })
  }
  fetcher.preconnect = mock(() => {})
  const ad = { id: "ad_a", decisionId: crypto.randomUUID() }
  function Placement({ page }: { page: number }) {
    const { impressionRef } = useTracking(page === 2 ? null : ad, { resetKey: page })
    return page === 2 ? null : <div ref={impressionRef} />
  }
  function page(key: number) {
    return (
      <StrictMode>
        <RevinelProvider workspaceId="ws_1" apiUrl="http://localhost" fetch={fetcher}>
          <Placement page={key} />
        </RevinelProvider>
      </StrictMode>
    )
  }
  const view = render(page(1))
  fireIntersect(1)
  jest.advanceTimersByTime(500)
  view.rerender(page(1))
  view.rerender(page(2))
  view.rerender(page(1))
  fireIntersect(1)
  jest.advanceTimersByTime(500)
  expect(events).toEqual([
    "/v1/ads/ad_a/renders",
    "/v1/ads/ad_a/impressions",
    "/v1/ads/ad_a/renders",
    "/v1/ads/ad_a/impressions",
  ])
})
