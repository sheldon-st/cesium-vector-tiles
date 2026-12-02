/**
 * Request rewriting, modelled on MapLibre's `transformRequest`, so the same
 * function can add API keys, headers or credentials for both libraries.
 */

/** What a request is for; passed to `transformRequest`. */
export type ResourceKind = "Style" | "Source" | "Tile" | "FontFace"

/** How to make one request. */
export interface RequestParameters {
  url: string
  headers?: Record<string, string>
  credentials?: RequestCredentials
}

/**
 * Rewrites a request before it is made: return a new URL, full request
 * parameters, or `undefined` to leave it as it is.
 */
export type TransformRequest = (
  url: string,
  kind: ResourceKind,
) => string | RequestParameters | undefined

/** The request to make for `url`, after `transform`. */
export function resolveRequest(
  transform: TransformRequest | undefined,
  url: string,
  kind: ResourceKind,
): RequestParameters {
  const result = transform?.(url, kind)
  if (result === undefined) return { url }
  if (typeof result === "string") return { url: result }
  return result
}

/** Fetches JSON with the request parameters; throws on HTTP errors. */
export async function fetchJson(
  request: RequestParameters,
  signal?: AbortSignal,
): Promise<{ json: unknown; url: string }> {
  const response = await fetch(request.url, {
    signal,
    headers: request.headers,
    credentials: request.credentials,
  })
  if (!response.ok)
    throw new Error(
      `Request for ${request.url} failed (HTTP ${response.status})`,
    )
  return { json: await response.json(), url: response.url || request.url }
}
