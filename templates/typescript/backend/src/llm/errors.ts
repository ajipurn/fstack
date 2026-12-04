// Turn provider failures into short, secret-free messages, and decide which may be retried.

export type FailureKind =
  | "auth" | "permission" | "not_found" | "quota" | "rate_limit" | "timeout" | "unavailable"
  | "content_filter" | "invalid" | "model_error" | "config" | "other";

/** A failure a backend raises itself (HTTP listing errors, a missing key). */
export class ProviderFailure extends Error {
  constructor(readonly kind: FailureKind, message: string, readonly status?: number) {
    super(message);
    this.name = "ProviderFailure";
  }
}

const PREFIX: Partial<Record<FailureKind, string>> = {
  auth: "The provider rejected the credentials.",
  permission: "The provider denied access to this model.",
  not_found: "The model was not found at this provider.",
  quota: "The provider quota was exceeded.",
  rate_limit: "The provider rate-limited the request.",
  timeout: "The provider request timed out.",
  unavailable: "The provider is temporarily unavailable.",
  content_filter: "The provider blocked the request as unsafe.",
  invalid: "The provider rejected the request.",
  model_error: "The model failed while generating.",
};

const AWS_KINDS: Record<string, FailureKind> = {
  ThrottlingException: "rate_limit",
  ServiceQuotaExceededException: "quota",
  AccessDeniedException: "auth",
  UnrecognizedClientException: "auth",
  ExpiredTokenException: "auth",
  InvalidSignatureException: "auth",
  ResourceNotFoundException: "not_found",
  ValidationException: "invalid",
  ModelErrorException: "model_error",
  ModelTimeoutException: "timeout",
  ServiceUnavailableException: "unavailable",
  InternalServerException: "unavailable",
  ModelNotReadyException: "unavailable",
};
const CONNECTION_CODES = new Set(["ECONNREFUSED", "ConnectionRefused", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ConnectionClosed"]);
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 529]);

type Described = { name: string; message: string; status?: number; code?: string };

function describe(error: unknown): Described {
  if (!(error instanceof Error)) return { name: "Error", message: String(error) };
  const fields = error as Error & {
    status?: unknown; code?: unknown; type?: unknown; $metadata?: { httpStatusCode?: number };
    error?: { code?: unknown; type?: unknown };
  };
  const status = typeof fields.status === "number" ? fields.status : fields.$metadata?.httpStatusCode;
  const code = [fields.code, fields.type, fields.error?.code, fields.error?.type].find((value) => typeof value === "string");
  return { name: error.constructor?.name && error.constructor.name !== "Error" ? error.constructor.name : error.name, message: error.message, status, code: code as string | undefined };
}

/** What kind of failure this is, from the SDK error class, AWS error name or HTTP status. */
export function classify(error: unknown): ProviderFailure {
  if (error instanceof ProviderFailure) return error;
  const { name, message, status, code } = describe(error);
  const failure = (kind: FailureKind) => new ProviderFailure(kind, message, status);
  if (/Timeout/.test(name) || name === "AbortError") return failure("timeout");
  if (name === "APIConnectionError" || (code && CONNECTION_CODES.has(code))) return failure("unavailable");
  const aws = AWS_KINDS[name] ?? (error instanceof Error ? AWS_KINDS[error.name] : undefined);
  if (aws) return failure(aws);
  if (status === 429 || status === 403) {
    if (/quota|billing/i.test(code ?? "") || /insufficient_quota|exceeded your current quota/i.test(message)) return failure("quota");
  }
  if (status === 400 && /content[_ ]?filter|safety/i.test(code ?? message)) return failure("content_filter");
  if (status === 400 && /authentic/i.test(message)) return failure("auth");
  switch (status) {
    case 400: case 422: return failure("invalid");
    case 401: return failure("auth");
    case 403: return failure("permission");
    case 404: return failure("not_found");
    case 408: return failure("timeout");
    case 429: return failure("rate_limit");
  }
  if (status !== undefined && status >= 500) return failure("unavailable");
  if (name === "TypeError" && /fetch|network|connect/i.test(message)) return failure("unavailable");
  return new ProviderFailure("other", (name && name !== "Error" ? name + ": " : "") + message, status);
}

/**
 * Safe to try again: the provider never processed the request (rate limit, overload, a
 * refused connection). Never a timeout, which may already be billed, and never quota.
 */
export function retryable(error: unknown) {
  const failure = classify(error);
  if (failure.kind === "timeout" || failure.kind === "quota") return false;
  if (failure.kind === "rate_limit" || failure.kind === "unavailable") return true;
  return failure.status !== undefined && RETRYABLE_STATUS.has(failure.status);
}

const BEARER = /(bearer\s+)\S+/gi;
const ASSIGNED = /\b((?:api[_-]?key|access[_-]?key|secret|password|token|x-api-key)\s*[:=]\s*)\S+/gi;
const KEY_LIKE = /\b(?:sk-|sk_|xai-|gsk_|AKIA|ABSK|AIza)[A-Za-z0-9+/=_-]{8,}/g;

export function scrub(text: string, secrets: readonly string[] = []) {
  let cleaned = String(text).split(/\s+/).filter(Boolean).join(" ");
  for (const secret of secrets) {
    if (secret && secret.length >= 6) cleaned = cleaned.replaceAll(secret, "[redacted]");
  }
  return cleaned.replace(BEARER, "$1[redacted]").replace(ASSIGNED, "$1[redacted]").replace(KEY_LIKE, "[redacted]").slice(0, 500);
}

/** "The provider rate-limited the request. 429 Rate limit reached…", scrubbed of secrets. */
export function publicMessage(error: unknown, secrets: readonly string[] = []) {
  const failure = classify(error);
  const detail = scrub(failure.message, secrets);
  const prefix = PREFIX[failure.kind];
  if (!prefix) return detail || "The provider request failed.";
  return detail ? `${prefix} ${detail}` : prefix;
}
