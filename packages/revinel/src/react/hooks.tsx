"use client"

import {
  type HTMLAttributes,
  type MouseEvent,
  type Ref,
  type RefCallback,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react"
import { contextQuery } from "../context"
import {
  type RevinelAd,
  type RevinelCheckoutOptions,
  type RevinelCheckoutSession,
  type RevinelMeta,
  type RevinelPlacementListOptions,
  type RevinelPlacementOptions,
  type RevinelTier,
} from "../index"
import {
  getError,
  type RevinelQueryState,
  type SerializableRequest,
  useRevinelClient,
  useRevinelQuery,
} from "./provider"

export type RevinelAdOptions = Omit<RevinelPlacementOptions, "request"> &
  SerializableRequest & {
    enabled?: boolean
  }

export type RevinelAdsOptions = Omit<RevinelPlacementListOptions, "request"> &
  SerializableRequest & {
    enabled?: boolean
  }

export interface RevinelTrackingOptions {
  disabled?: boolean
  threshold?: number
  viewabilityDurationMs?: number
  /**
   * Change this key on navigation to count the same ad again without remounting.
   */
  resetKey?: string | number
  /**
   * Object or callback ref to attach alongside `impressionRef`.
   */
  ref?: Ref<HTMLElement>
}

/**
 * Use the cleanup returned by React 19 callback refs, falling back to
 * `ref(null)` for React 18 callbacks.
 */
export function applyRef<T>(ref: Ref<T> | undefined, node: T): (() => void) | undefined {
  if (typeof ref === "function") {
    const cleanup = ref(node)
    return typeof cleanup === "function" ? cleanup : () => ref(null)
  }
  if (ref) {
    ref.current = node
    return () => {
      ref.current = null
    }
  }
}

export interface RevinelTrackingResult {
  impressionRef: RefCallback<HTMLElement>
  trackClick: () => void
  getClickProps: <TElement extends HTMLElement>(
    props?: HTMLAttributes<TElement>,
  ) => HTMLAttributes<TElement>
}

export function useAd<TMeta = RevinelMeta>({
  enabled = true,
  weight,
  tierId,
  excludeIds,
  context,
  request,
}: RevinelAdOptions = {}): RevinelQueryState<RevinelAd<TMeta> | null> {
  const client = useRevinelClient()
  const contextKey = contextQuery(context).toString()
  const excludeKey = excludeIds?.join(",") ?? ""
  // Compare inline options by value so rerenders do not trigger extra requests.
  const weightKey = JSON.stringify(weight)
  const tierKey = Array.isArray(tierId) ? tierId.join(",") : (tierId ?? "")
  const requestKey = JSON.stringify(request)

  const getData = useCallback(
    () => client.getAd<TMeta>({ context, weight, tierId, excludeIds, request }),
    [client, contextKey, excludeKey, requestKey, weightKey, tierKey],
  )

  return useRevinelQuery<RevinelAd<TMeta> | null>(enabled, null, getData)
}

export function useAds<TMeta = RevinelMeta>({
  enabled = true,
  weight,
  tierId,
  excludeIds,
  context,
  count,
  request,
}: RevinelAdsOptions = {}): RevinelQueryState<RevinelAd<TMeta>[]> {
  const client = useRevinelClient()
  const contextKey = contextQuery(context).toString()
  const excludeKey = excludeIds?.join(",") ?? ""
  const weightKey = JSON.stringify(weight)
  const tierKey = Array.isArray(tierId) ? tierId.join(",") : (tierId ?? "")
  const requestKey = JSON.stringify(request)

  const getData = useCallback(
    () => client.getAds<TMeta>({ context, weight, tierId, excludeIds, count, request }),
    [client, count, contextKey, excludeKey, requestKey, weightKey, tierKey],
  )

  return useRevinelQuery<RevinelAd<TMeta>[]>(enabled, [], getData)
}

function observeImpression(
  element: HTMLElement,
  threshold: number,
  durationMs: number,
  onImpression: () => void,
) {
  const page = element.ownerDocument
  let meetsThreshold = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false

  function cancelTimer() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  function stop() {
    stopped = true
    cancelTimer()
    observer.disconnect()
    page.removeEventListener("visibilitychange", updateTimer)
  }

  function handleEntries(entries: IntersectionObserverEntry[]) {
    // A single batch can contain both a dip and a recovery.
    for (const entry of entries) {
      meetsThreshold = entry.isIntersecting && entry.intersectionRatio >= threshold
      if (!meetsThreshold) {
        cancelTimer()
      }
    }
    updateTimer()
  }

  function updateTimer() {
    if (stopped || !meetsThreshold || page.visibilityState !== "visible") {
      cancelTimer()
      return
    }
    if (timer !== null) {
      return
    }

    const pending = setTimeout(() => {
      // Undelivered changes can cancel or replace the timer that just expired.
      handleEntries(observer.takeRecords?.() ?? [])
      if (timer !== pending) {
        return
      }

      stop()
      onImpression()
    }, durationMs)
    timer = pending
  }

  const observer = new IntersectionObserver(handleEntries, { threshold })
  observer.observe(element)
  page.addEventListener("visibilitychange", updateTimer)
  return stop
}

export function useTracking(
  ad: Pick<RevinelAd, "id" | "decisionId"> | string | null | undefined,
  {
    disabled = false,
    threshold = 0.5,
    viewabilityDurationMs = 500,
    resetKey,
    ref,
  }: RevinelTrackingOptions = {},
): RevinelTrackingResult {
  const client = useRevinelClient()
  const [element, setElement] = useState<HTMLElement | null>(null)
  const adId = (typeof ad === "string" ? ad : ad?.id) ?? null
  const decisionId = typeof ad === "object" ? ad?.decisionId : undefined
  const adKey = adId === null ? null : `${adId}␟${decisionId ?? ""}`
  const page = useRef(resetKey)
  const lastRenderKey = useRef<string | null>(null)
  const lastImpressionKey = useRef<string | null>(null)

  const cleanupRef = useRef<(() => void) | null>(null)

  const impressionRef = useCallback<RefCallback<HTMLElement>>(
    node => {
      // React 18 detaches with a null node instead of calling the returned cleanup.
      cleanupRef.current?.()
      cleanupRef.current = null

      if (node == null) {
        setElement(null)
        return
      }

      setElement(node)
      const cleanupExternal = applyRef(ref, node)
      function cleanup() {
        cleanupRef.current = null
        cleanupExternal?.()
        setElement(null)
      }
      cleanupRef.current = cleanup
      return cleanup
    },
    [ref],
  )

  // A visit can end without a new ad ever mounting or becoming visible.
  useEffect(() => {
    if (!Object.is(page.current, resetKey)) {
      page.current = resetKey
      lastRenderKey.current = null
      lastImpressionKey.current = null
    }
  }, [resetKey])

  useEffect(() => {
    if (!disabled && element && adId && decisionId && adKey !== lastRenderKey.current) {
      lastRenderKey.current = adKey
      void client.recordRender(adId, { decisionId }).catch(() => {})
    }
  }, [adId, decisionId, adKey, resetKey, client, disabled, element])

  useEffect(() => {
    if (disabled || !adId || !element || typeof IntersectionObserver === "undefined") {
      return
    }
    if (lastImpressionKey.current === adKey) {
      return
    }

    return observeImpression(element, threshold, viewabilityDurationMs, () => {
      lastImpressionKey.current = adKey
      void client.recordImpression(adId, { decisionId }).catch(() => {})
    })
  }, [
    adId,
    decisionId,
    adKey,
    resetKey,
    client,
    disabled,
    element,
    threshold,
    viewabilityDurationMs,
  ])

  const trackClick = useCallback(() => {
    if (disabled || !adId) {
      return
    }
    void client.recordClick(adId, { decisionId }).catch(() => {})
  }, [adId, decisionId, client, disabled])

  const getClickProps = useCallback(
    <TElement extends HTMLElement>(
      props: HTMLAttributes<TElement> = {},
    ): HTMLAttributes<TElement> => {
      return {
        ...props,
        onClick: (event: MouseEvent<TElement>) => {
          trackClick()
          props.onClick?.(event)
        },
        // Middle clicks open a new tab. Right clicks only open the context menu.
        onAuxClick: (event: MouseEvent<TElement>) => {
          if (event.button === 1) {
            trackClick()
          }
          props.onAuxClick?.(event)
        },
      }
    },
    [trackClick],
  )

  return { impressionRef, trackClick, getClickProps }
}

export type RevinelTiersOptions = SerializableRequest & { enabled?: boolean }

export function useTiers({ enabled = true, request }: RevinelTiersOptions = {}): RevinelQueryState<
  RevinelTier[]
> {
  const client = useRevinelClient()
  const requestKey = JSON.stringify(request)

  const getData = useCallback(() => client.getTiers(request), [client, requestKey])

  return useRevinelQuery<RevinelTier[]>(enabled, [], getData)
}

export interface RevinelCheckoutResult {
  createCheckout: (options: RevinelCheckoutOptions) => Promise<RevinelCheckoutSession>
  redirectToCheckout: (options: RevinelCheckoutOptions) => Promise<void>
  isPending: boolean
  error: Error | null
}

export function useCheckout(): RevinelCheckoutResult {
  const client = useRevinelClient()
  const [isPending, setIsPending] = useState(false)
  const [error, setError] = useState<Error | null>(null)

  const createCheckout = useCallback(
    async (options: RevinelCheckoutOptions) => {
      setIsPending(true)
      setError(null)

      try {
        return await client.createCheckout(options)
      } catch (caught) {
        const nextError = getError(caught)
        setError(nextError)
        throw nextError
      } finally {
        setIsPending(false)
      }
    },
    [client],
  )

  const redirectToCheckout = useCallback(
    async (options: RevinelCheckoutOptions) => {
      const { url } = await createCheckout(options)
      // Break out of any embedding iframe so Stripe Checkout loads at top level
      // (same as self when not framed).
      const target = window.top ?? window
      target.location.href = url
    },
    [createCheckout],
  )

  return { createCheckout, redirectToCheckout, isPending, error }
}
