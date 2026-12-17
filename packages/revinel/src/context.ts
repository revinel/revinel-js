export interface RevinelAdContext {
  position: string
  path?: string
  product?: string
  primaryTopic?: string
  topics?: readonly string[]
  nearbyTopics?: readonly string[]
  intent?: string
  section?: string
}

const keyPattern = /^[a-z][a-z0-9-]{0,31}$/
const privateSegment =
  /^(?:account|admin|auth|billing|checkout|dashboard|inbox|login|me|profile|search|settings|users?)$/

function key(value: unknown) {
  if (typeof value !== "string") {
    return
  }
  const normalized = value.trim().toLowerCase()
  return keyPattern.test(normalized) ? normalized : undefined
}

function normalizeTopics(values?: readonly string[]) {
  const topics = [...new Set(values?.map(key))].filter((topic): topic is string => !!topic).sort()
  return topics.length ? topics : undefined
}

/**
 * Pass only public catalog paths and publisher-controlled labels. Never
 * derive context from location, document text or visitor input.
 */
export function normalizeAdContext(input?: RevinelAdContext): RevinelAdContext | undefined {
  const position = key(input?.position)
  if (!input || !position) {
    return
  }

  let path: string | undefined
  if (input.path !== undefined) {
    if (typeof input.path !== "string") {
      return
    }
    path = input.path.split(/[?#]/, 1)[0]?.replace(/\/$/, "") || "/"
    if (
      input.path.startsWith("//") ||
      !input.path.startsWith("/") ||
      path.length > 160 ||
      (path !== "/" && !/^(\/[a-z][a-z0-9-]{0,63}){1,4}$/.test(path)) ||
      path.split("/").some(part => privateSegment.test(part))
    ) {
      return
    }
  }

  for (const list of [input.topics, input.nearbyTopics]) {
    if (list !== undefined && (!Array.isArray(list) || list.length > 8)) return
  }
  const topics = normalizeTopics(input.topics)
  const nearbyTopics = normalizeTopics(input.nearbyTopics)
  const primaryTopic = key(input.primaryTopic)
  const product = key(input.product)
  if (!path && !product && !primaryTopic && !topics && !nearbyTopics) {
    return
  }
  return {
    position,
    path,
    product,
    primaryTopic,
    topics,
    nearbyTopics,
    intent: key(input.intent),
    section: key(input.section),
  }
}

export function contextQuery(input?: RevinelAdContext): URLSearchParams {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(normalizeAdContext(input) ?? {})) {
    if (value !== undefined) {
      params.set(`context[${name}]`, Array.isArray(value) ? value.join(",") : String(value))
    }
  }
  return params
}
