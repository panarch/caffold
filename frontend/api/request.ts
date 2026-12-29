import { deviceFetch } from "#app/device-session.js";
import { localizedError } from "#app/localization.js";
import { reportOriginReachable } from "../origin-reachability.js";
import { copy } from "./request.locale.js";
import { responseError } from "./response-error.js";

// The limit for requests that recovery and live updates wait on. On a slow
// link their answers queue behind a large live update; whether the link still
// delivers is the live connection's call, so this ends only a request that
// never answers.
export const SLOW_LINK_TIMEOUT_MS = 30_000;

export async function requestJson<T = unknown>(
  endpoint: string,
  params: Record<string, unknown> = {},
  options: RequestOptions = {},
): Promise<T> {
  const url = new URL(endpoint, window.location.origin);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) {
      url.searchParams.set(key, String(value));
    }
  }

  const fetchOptions: RequestInit = {
    method: options.method ?? "GET",
  };

  const controller = options.timeoutMs ? new AbortController() : null;
  let timedOut = false;
  const timeoutId = controller
    ? window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, options.timeoutMs)
    : null;
  const forwardAbort = () => controller?.abort();
  if (controller && options.signal) {
    if (options.signal.aborted) {
      forwardAbort();
    } else {
      options.signal.addEventListener("abort", forwardAbort, { once: true });
    }
  }

  if (options.signal || controller) {
    fetchOptions.signal = controller?.signal ?? options.signal;
  }

  if (options.rawBody !== undefined) {
    fetchOptions.headers = {
      "content-type": options.contentType ?? "application/octet-stream",
    };
    fetchOptions.body = options.rawBody;
  } else if (options.body !== undefined) {
    fetchOptions.headers = {
      "content-type": "application/json",
    };
    fetchOptions.body = JSON.stringify(options.body);
  }

  if (
    fetchOptions.method !== "GET" &&
    fetchOptions.method !== "HEAD" &&
    url.origin === window.location.origin
  ) {
    fetchOptions.headers = { ...fetchOptions.headers, "x-caffold": "1" };
  }
  let response: Response;
  try {
    response = await deviceFetch(url, fetchOptions);
  } catch (error) {
    if (timedOut) {
      throw Object.assign(localizedError(copy.requestTimedOut), {
        code: "request_timeout",
        status: 0,
      });
    }

    throw error;
  } finally {
    if (timeoutId) {
      window.clearTimeout(timeoutId);
    }
    options.signal?.removeEventListener("abort", forwardAbort);
  }

  reportOriginReachable();
  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    throw responseError(payload, response.status);
  }

  if (options.expectJson === false) {
    return null as T;
  }

  return payload as T;
}

// How one request goes out: its method, a deadline, a caller's cancel, the
// body as JSON or raw bytes, and whether its answer is read.
interface RequestOptions {
  method?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  body?: unknown;
  rawBody?: BodyInit;
  contentType?: string;
  expectJson?: boolean;
}
