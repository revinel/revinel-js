import { afterEach, beforeEach, describe, expect, it, jest, mock } from "bun:test"
import { cleanup, render } from "@testing-library/react"
import type { PropsWithChildren, Ref } from "react"
import { applyRef, useTracking, type RevinelTrackingOptions } from "./hooks"
import { RevinelProvider } from "./provider"
import { fireIntersect, queueIntersect } from "./test-setup"

beforeEach(() => {
  jest.useFakeTimers()
})

afterEach(() => {
  cleanup()
  jest.useRealTimers()
})

interface SlotProps {
  adId?: string
  options?: RevinelTrackingOptions
}

function Slot({ adId = "ad_1", options }: SlotProps) {
  const { impressionRef, getClickProps } = useTracking(adId, options)
  return (
    <a ref={impressionRef} href="https://example.test" {...getClickProps()}>
      ad
    </a>
  )
}

function renderSlot(options?: RevinelTrackingOptions) {
  let impressions = 0

  async function mockFetch(url: RequestInfo | URL) {
    if (String(url).endsWith("/impressions")) {
      impressions++
    }
    return Response.json({ success: true })
  }

  mockFetch.preconnect = mock(() => {})

  function Wrapper({ children }: PropsWithChildren) {
    return (
      <RevinelProvider workspaceId="ws_test" apiUrl="https://api.revinel.test" fetch={mockFetch}>
        {children}
      </RevinelProvider>
    )
  }

  const view = render(<Slot options={options} />, { wrapper: Wrapper })
  return { ...view, impressions: () => impressions }
}

describe("applyRef", () => {
  it("assigns and clears an object ref", () => {
    const ref: { current: string | null } = { current: null }
    const cleanup = applyRef(ref, "node")
    expect(ref.current).toBe("node")
    cleanup?.()
    expect(ref.current).toBeNull()
  })

  it("synthesizes a null detach for a callback ref without cleanup", () => {
    const calls: (string | null)[] = []
    const cleanup = applyRef((value: string | null) => {
      calls.push(value)
    }, "node")
    expect(calls).toEqual(["node"])
    cleanup?.()
    expect(calls).toEqual(["node", null])
  })

  it("honors a callback ref's returned cleanup (React 19) and never calls it with null", () => {
    const calls: (string | null)[] = []
    const userCleanup = mock(() => {})
    const cleanup = applyRef((value: string | null) => {
      calls.push(value)
      return userCleanup
    }, "node")
    cleanup?.()
    expect(userCleanup).toHaveBeenCalledTimes(1)
    expect(calls).toEqual(["node"])
  })

  it("returns undefined for a missing ref", () => {
    expect(applyRef(undefined, "node")).toBeUndefined()
  })
})

describe("useTracking ref composition", () => {
  it("composes an object ref: set on mount, nulled on unmount", () => {
    const ref: Ref<HTMLElement> = { current: null }
    const { unmount } = renderSlot({ ref })
    expect(ref.current).toBeInstanceOf(HTMLAnchorElement)
    unmount()
    expect(ref.current).toBeNull()
  })

  it("composes a callback ref: called with node then null on unmount", () => {
    const calls: (HTMLElement | null)[] = []
    const { unmount } = renderSlot({
      ref: node => {
        calls.push(node)
      },
    })
    expect(calls.at(-1)).toBeInstanceOf(HTMLAnchorElement)
    unmount()
    expect(calls.at(-1)).toBeNull()
  })

  it("records one impression once viewable (no ref passed)", () => {
    const view = renderSlot({ viewabilityDurationMs: 10 })
    fireIntersect(1)
    jest.advanceTimersByTime(30)
    expect(view.impressions()).toBe(1)
  })

  it("swaps external refs on identity change without breaking tracking", () => {
    const first: Ref<HTMLElement> = { current: null }
    const second: Ref<HTMLElement> = { current: null }
    const view = renderSlot({ ref: first, viewabilityDurationMs: 10 })
    expect(first.current).toBeInstanceOf(HTMLAnchorElement)

    view.rerender(<Slot options={{ ref: second, viewabilityDurationMs: 10 }} />)
    expect(first.current).toBeNull()
    expect(second.current).toBeInstanceOf(HTMLAnchorElement)

    fireIntersect(1)
    jest.advanceTimersByTime(30)
    expect(view.impressions()).toBe(1)
  })

  it("applies the external ref even when disabled, without recording", () => {
    const ref: Ref<HTMLElement> = { current: null }
    const view = renderSlot({ ref, disabled: true, viewabilityDurationMs: 10 })
    expect(ref.current).toBeInstanceOf(HTMLAnchorElement)
    fireIntersect(1)
    jest.advanceTimersByTime(30)
    expect(view.impressions()).toBe(0)
    view.unmount()
    expect(ref.current).toBeNull()
  })
})

describe("useTracking impressions", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "visibilityState")
  })

  function setVisibility(state: DocumentVisibilityState) {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: state })
    document.dispatchEvent(new Event("visibilitychange"))
  }

  it("ignores an ad that stays 10% visible past the default duration", () => {
    const view = renderSlot()
    fireIntersect(0.1)
    jest.advanceTimersByTime(550)
    expect(view.impressions()).toBe(0)
  })

  it("counts exactly at a custom threshold after one uninterrupted interval", () => {
    const view = renderSlot({ threshold: 0.75, viewabilityDurationMs: 200 })
    fireIntersect(0.74)
    jest.advanceTimersByTime(200)
    expect(view.impressions()).toBe(0)

    fireIntersect(0.75)
    jest.advanceTimersByTime(100)
    fireIntersect(0.9)
    jest.advanceTimersByTime(99)
    expect(view.impressions()).toBe(0)
    jest.advanceTimersByTime(1)
    expect(view.impressions()).toBe(1)
  })

  it("cancels the timer when an intersecting ad falls below the threshold", () => {
    const view = renderSlot()
    fireIntersect(0.6)
    jest.advanceTimersByTime(400)
    fireIntersect(0.4)
    jest.advanceTimersByTime(500)
    expect(view.impressions()).toBe(0)
  })

  it("restarts after a dip in the same batch and counts only once on recovery", () => {
    const view = renderSlot()
    fireIntersect(1)
    jest.advanceTimersByTime(400)
    fireIntersect(0.8, 0.4, 0.5)
    jest.advanceTimersByTime(499)
    expect(view.impressions()).toBe(0)
    jest.advanceTimersByTime(1)
    expect(view.impressions()).toBe(1)

    fireIntersect(0, 1)
    jest.advanceTimersByTime(500)
    expect(view.impressions()).toBe(1)
  })

  it("checks for a queued dip before the timer records an impression", () => {
    const view = renderSlot()
    fireIntersect(1)
    jest.advanceTimersByTime(499)
    queueIntersect(0.3)
    queueIntersect(1)
    jest.advanceTimersByTime(1)
    expect(view.impressions()).toBe(0)
    jest.advanceTimersByTime(500)
    expect(view.impressions()).toBe(1)
  })

  it("discards time before and during a hidden tab, even without another intersection", () => {
    const view = renderSlot()
    fireIntersect(1)
    jest.advanceTimersByTime(400)
    setVisibility("hidden")
    jest.advanceTimersByTime(600)
    expect(view.impressions()).toBe(0)

    setVisibility("visible")
    jest.advanceTimersByTime(499)
    expect(view.impressions()).toBe(0)
    jest.advanceTimersByTime(1)
    expect(view.impressions()).toBe(1)
  })

  it("uses the latest ratio when a hidden tab becomes visible", () => {
    setVisibility("hidden")
    const view = renderSlot()
    fireIntersect(1)
    jest.advanceTimersByTime(500)
    fireIntersect(0.1)
    setVisibility("visible")
    jest.advanceTimersByTime(500)
    expect(view.impressions()).toBe(0)
  })

  it("cancels repeated notifications when the ad changes or unmounts", () => {
    const view = renderSlot()
    fireIntersect(1)
    fireIntersect(1)
    view.rerender(<Slot adId="ad_2" />)
    jest.advanceTimersByTime(500)
    expect(view.impressions()).toBe(0)

    fireIntersect(1)
    view.unmount()
    jest.advanceTimersByTime(500)
    expect(view.impressions()).toBe(0)
  })

  it("re-arms the same ad when the reset key changes", () => {
    const view = renderSlot()
    fireIntersect(1)
    jest.advanceTimersByTime(500)
    expect(view.impressions()).toBe(1)

    view.rerender(<Slot options={{ disabled: true }} />)
    view.rerender(<Slot />)
    fireIntersect(1)
    jest.advanceTimersByTime(500)
    expect(view.impressions()).toBe(1)

    view.rerender(<Slot options={{ resetKey: 1 }} />)
    fireIntersect(1)
    jest.advanceTimersByTime(500)
    expect(view.impressions()).toBe(2)
  })
})
