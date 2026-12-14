export function createRequestLog() {
  const requests = [];
  return {
    requests,
    record(entry) { requests.push(entry); }
  };
}

export function safeRequestUrl(url) {
  const parsed = new URL(url);
  return {
    endpoint: parsed.pathname,
    parameters: Object.fromEntries(parsed.searchParams.entries())
  };
}

export function countResults(body) {
  if (Array.isArray(body?.items)) return body.items.length;
  if (Array.isArray(body?.establishments)) return body.establishments.length;
  return null;
}

function inspectorResponse(body) {
  if (!body || typeof body !== "object") return body;
  const collectionKey = Array.isArray(body.items) ? "items"
    : Array.isArray(body.establishments) ? "establishments" : null;
  if (!collectionKey || body[collectionKey].length <= 50) return body;
  return {
    ...body,
    [collectionKey]: body[collectionKey].slice(0, 50),
    _inspectorNote: `Showing the first 50 of ${body[collectionKey].length} records in the inspector preview. The result count reflects the full response.`
  };
}

export async function trackedFetch({
  url,
  source,
  operation,
  headers,
  signal,
  requestLog,
  maxAttempts = 2
}) {
  const request = safeRequestUrl(url);
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const started = Date.now();
    let response;
    let body = null;
    let error = null;

    try {
      response = await fetch(url, { headers, signal });
      body = await response.json().catch(() => null);
      if (!response.ok) {
        error = new Error(
          response.status === 429
            ? `${source} rate limit reached. Please wait before trying again.`
            : `${source} returned HTTP ${response.status}.`
        );
        error.status = response.status;
        error.source = source;
        throw error;
      }
      return body;
    } catch (caught) {
      error = caught;
      if (!error.status) error.status = 502;
      error.source = source;
      lastError = error;
    } finally {
      requestLog?.record({
        source,
        operation,
        method: "GET",
        endpoint: request.endpoint,
        parameters: request.parameters,
        durationMs: Date.now() - started,
        status: response?.status ?? null,
        ok: Boolean(response?.ok),
        resultCount: countResults(body),
        responseBody: inspectorResponse(body),
        error: error ? error.message : null,
        attempt,
        timestamp: new Date().toISOString()
      });
    }

    // Retry only transient failures. Authentication, validation, not-found and
    // rate-limit responses need a configuration/input change or a later retry.
    const transient = !response || [500, 502, 503, 504].includes(response.status);
    if (!transient || attempt === maxAttempts) throw lastError;
    await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
  }

  throw lastError;
}
