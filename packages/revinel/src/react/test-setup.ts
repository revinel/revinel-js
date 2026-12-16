import { GlobalRegistrator } from "@happy-dom/global-registrator"

// `bun test` runs every suite in one process, so happy-dom's globals leak into
// the pure-logic suites. Its stream implementations are incompatible with
// react-email's `render` (pipeTo rejects happy-dom's WritableStream), so keep
// the native stream constructors after registering the DOM.
const nativeStreams = {
  ReadableStream: globalThis.ReadableStream,
  WritableStream: globalThis.WritableStream,
  TransformStream: globalThis.TransformStream,
}

GlobalRegistrator.register()

Object.assign(globalThis, nativeStreams)

// Happy DOM provides the observer types but does not calculate intersections.
const observers = new Set<MockIntersectionObserver>()

class MockIntersectionObserver extends IntersectionObserver {
  readonly callback: IntersectionObserverCallback
  readonly elements = new Set<Element>()
  readonly records: IntersectionObserverEntry[] = []

  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    super(callback, options)
    this.callback = callback
  }

  observe(element: Element) {
    this.elements.add(element)
    observers.add(this)
  }

  unobserve(element: Element) {
    this.elements.delete(element)
  }

  disconnect() {
    this.elements.clear()
    observers.delete(this)
  }

  takeRecords() {
    return this.records.splice(0)
  }
}

globalThis.IntersectionObserver = MockIntersectionObserver

export function queueIntersect(intersectionRatio: number) {
  for (const { elements, records } of observers) {
    for (const target of elements) {
      records.push(
        Object.assign(new IntersectionObserverEntry(), {
          isIntersecting: intersectionRatio > 0,
          intersectionRatio,
          target,
        }),
      )
    }
  }
}

export function fireIntersect(...ratios: number[]) {
  for (const ratio of ratios) {
    queueIntersect(ratio)
  }
  for (const observer of observers) {
    const entries = observer.takeRecords()
    if (entries.length) {
      observer.callback(entries, observer)
    }
  }
}
