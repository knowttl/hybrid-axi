import { z } from "zod";
import { multipartBody } from "./uploads.js";
import { ResponseDiagnostics } from "./response-diagnostics.js";
import { cut } from "./redact.js";

export const HYBRID_ORIGIN = "https://hybrid-analysis.com";
// redact keeps errors and headers strict. reveal, when given, redacts successful answers.
// vendorText, when given, also hides the caller's inputs in the vendor's error message of a write.
// plainRefusals leaves the vendor's message out of a write answered 401 or 403, as release 0.1.x did.
export type Credential = Readonly<{ apiKey: string; redact: (value: unknown) => unknown; reveal?: (value: unknown) => unknown;
  vendorText?: (text: string) => string; plainRefusals?: boolean }>;
export type OperationBinding = Readonly<{
  method: "GET" | "POST" | "DELETE";
  path: string;
  effect: "read" | "write";
  decoder: z.ZodType;
  query?: z.ZodType<Record<string, string | number | boolean | string[] | undefined>>;
  body?: z.ZodType;
  bodyEncoding?: "form" | "multipart";
  retrySafe?: boolean;
  download?: boolean;
  requiredKeyLevel?: string;
}>;
export type RequestOptions = {
  pathParams?: Readonly<Record<string, string>>;
  query?: Readonly<Record<string, string | number | boolean | string[]>>;
  body?: unknown;
  retry?: false;
  signal?: AbortSignal;
  authorization?: unknown;
};
export type Transport = {
  request(operation: string, options?: RequestOptions): Promise<{ status: number; body: unknown; rateLimits: Record<string, unknown> }>;
  read?(path: string, query?: string): Promise<{ status: number; body: unknown; rateLimits: Record<string, unknown> }>;
};
export type PreparedRequest = Readonly<{ operation: string; method: string; url: string; body?: string; effect: "read" | "write" }>;
export type PassthroughWrite = Readonly<{
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  query?: string;
} & ({ body?: string; bodyEncoding?: never } | { body: object; bodyEncoding: "form" })>;
export class TransportError extends Error {
  constructor(readonly error: {
    code: string; message: string; operation: string; status?: number; keyLevel?: string;
    requiredKeyLevel?: string; retryAfter?: number; rateLimits?: Record<string, unknown>; auditId?: string; validation_errors?: unknown;
    contentType?: string | null; shape?: readonly { path: string; type: string; count?: number; expected?: string }[];
    shapeTruncated?: boolean; issues?: readonly { path: string; received: string; expected: string; code?: string; pathTruncated?: boolean }[];
    issuePaths?: readonly string[]; issuePathsTruncated?: boolean;
  }, readonly help: readonly string[] = []) {
    super(error.message);
    this.name = "TransportError";
  }
  toJSON() { return { error: this.error, ...(this.help.length ? { help: this.help } : {}) }; }
}

// Internal construction seam: production supplies the executable catalogue and native
// fetch; tests route already validated logical URLs to their own HTTPS service.
export function constructTransport(options: { credential: Credential; origin?: string }, dependencies: {
  bindings: Readonly<Record<string, OperationBinding>>;
  fetch: typeof globalThis.fetch;
  now?: () => number;
  consumeWriteAuthorization?: (authorization: unknown, request: { operation: string; method: string; url: string; body?: string }) => boolean;
}): Transport & { prepare(operation: string, options?: RequestOptions): PreparedRequest; passthrough(write: PassthroughWrite): ReturnType<Transport["request"]>;
  read(path: string, query?: string): ReturnType<Transport["request"]>; handoffs(): number } {
  const fail = (code: string, message: string, operation = "transport", details = {}, help: readonly string[] = []): never => {
    throw new TransportError({ code, message, operation, ...details }, help);
  };
  if ((options.origin ?? HYBRID_ORIGIN) !== HYBRID_ORIGIN || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    fail("CONFIG_INVALID", "Use the reviewed HTTPS origin with TLS verification enabled");
  }
  const { apiKey, redact } = options.credential;
  const reveal = options.credential.reveal ?? redact;
  if (!apiKey || /[\s\x00-\x1f\x7f;,]/u.test(apiKey)) {
    fail("CONFIG_INVALID", "API key must be nonempty and contain no whitespace, controls or header delimiters");
  }
  const bindings = Object.fromEntries(Object.entries(dependencies.bindings).map(([id, binding]) => [id, { ...binding }]));
  const now = dependencies.now ?? performance.now.bind(performance);
  const deadline = now() + 20_000;
  let requests = 0, jsonBytes = 0, downloadBytes = 0, handoffs = 0;
  let keyLevel: string | undefined;

  function destination(operation: string, binding: OperationBinding, input: RequestOptions): URL {
    const names = [...binding.path.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1]!);
    const params = input.pathParams ?? {};
    if (Object.keys(params).some((name) => !names.includes(name)) || names.some((name) => !params[name])) {
      fail("VALIDATION_ERROR", "Supply exactly the operation's required identifiers", operation);
    }
    if (!/^\/api\/(v2|labs)\//.test(binding.path) || /[\\?#%]/u.test(binding.path)
      || binding.path.split("/").some((part) => part === "." || part === "..")) {
      fail("OPERATION_BLOCKED", "Operation path is outside the reviewed API", operation);
    }
    const path = binding.path.replace(/\{([A-Za-z0-9_]+)\}/g, (_, name: string) => {
      const value = params[name]!;
      if (/[\x00-\x20\x7f/\\%?#]/u.test(value) || value === "." || value === "..") {
        fail("VALIDATION_ERROR", "Invalid operation identifier", operation);
      }
      return encodeURIComponent(value);
    });
    const url = new URL(path, HYBRID_ORIGIN);
    if (url.origin !== HYBRID_ORIGIN || url.pathname !== path) fail("OPERATION_BLOCKED", "Invalid operation destination", operation);
    if (binding.query) {
      const decoded = binding.query.safeParse(input.query ?? {});
      if (!decoded.success) fail("VALIDATION_ERROR", "Invalid operation query parameters", operation);
      for (const [name, value] of Object.entries(decoded.data!)) if (value !== undefined) {
        for (const entry of Array.isArray(value) ? value : [value]) url.searchParams.append(name, String(entry));
      }
    } else if (input.query && Object.keys(input.query).length) {
      fail("VALIDATION_ERROR", "This operation does not accept query parameters", operation);
    }
    return url;
  }

  async function readBody(response: Response, operation: string, download: boolean): Promise<Uint8Array> {
    const reader = response.body?.getReader();
    if (!reader) return new Uint8Array();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (download) downloadBytes += chunk.value.byteLength;
        else jsonBytes += chunk.value.byteLength;
        if (download ? downloadBytes > 250 * 1024 * 1024 : jsonBytes > 20 * 1024 * 1024) {
          fail("LIMIT_EXCEEDED", "Invocation response byte limit exceeded", operation, { status: response.status });
        }
        chunks.push(chunk.value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally { reader.releaseLock(); }
    const result = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
    return result;
  }

  function encodeBody(value: unknown, encoding: OperationBinding["bodyEncoding"]): string {
    if (encoding !== "form") return JSON.stringify(value);
    const form = new URLSearchParams();
    for (const [name, field] of Object.entries(value as Record<string, unknown>)) {
      if (field !== undefined) for (const entry of Array.isArray(field) ? field : [field]) form.append(name, String(entry));
    }
    return form.toString();
  }

  function prepare(operation: string, input: RequestOptions = {}): PreparedRequest {
    const binding = Object.hasOwn(bindings, operation) ? bindings[operation] : undefined;
    if (!binding) fail("OPERATION_BLOCKED", "Operation is not bound in the executable catalogue");
    const reviewed = binding!;
    const url = destination(operation, reviewed, input);
    let body: string | undefined;
    if (reviewed.body) {
      const decoded = reviewed.body.safeParse(input.body);
      if (!decoded.success) fail("VALIDATION_ERROR", "Invalid operation request body", operation);
      body = encodeBody(decoded.data, reviewed.bodyEncoding);
    } else if (input.body !== undefined) {
      fail("VALIDATION_ERROR", "This operation does not accept a request body", operation);
    }
    return Object.freeze({ operation, method: reviewed.method, url: url.href, effect: reviewed.effect,
      ...(body !== undefined ? { body } : {}) });
  }

  async function request(operation: string, input: RequestOptions = {}) {
    const { url, body, effect: _effect, ...identity } = prepare(operation, input);
    const reviewed = bindings[operation]!;
    if (reviewed.effect === "write" && !dependencies.consumeWriteAuthorization?.(input.authorization,
      { ...identity, url, ...(body !== undefined ? { body } : {}) })) {
      fail("WRITE_DENIED", "This operation requires guarded write authorization", operation);
    }
    return send(operation, reviewed, url, body, input, false);
  }

  function rawDestination(operation: string, path: string, rawQuery: string | undefined): URL {
    if (!/^\/api\/(v2|labs)\/[^/]/.test(path) || /[\\?#%\x00-\x20\x7f]/u.test(path) || path.includes("//")
      || path.split("/").some((part) => part === "." || part === "..")) {
      fail("OPERATION_BLOCKED", "Passthrough path is outside the reviewed API", operation);
    }
    const url = new URL(path, HYBRID_ORIGIN);
    if (url.origin !== HYBRID_ORIGIN || url.pathname !== path) fail("OPERATION_BLOCKED", "Invalid passthrough destination", operation);
    if (rawQuery !== undefined) {
      const query = rawQuery.replaceAll("'", "%27");
      url.search = `?${query}`;
      if (url.href !== `${HYBRID_ORIGIN}${path}?${query}`) fail("VALIDATION_ERROR", "Percent-encode invalid API query characters", operation);
    }
    return url;
  }

  // Raw JSON read of any path under the API roots. The key's level decides
  // the answer. Binary bodies fail as malformed and are never printed.
  async function read(path: string, query?: string) {
    if (path.includes(";")) fail("OPERATION_BLOCKED", "Passthrough path is outside the reviewed API", "api get");
    const url = rawDestination("api get", path, query);
    return send("api get", { method: "GET", effect: "read", decoder: z.unknown() }, url.href, undefined, {}, false);
  }

  async function passthrough(write: PassthroughWrite) {
    const operation = `api ${write.method.toLowerCase()}`;
    const url = rawDestination(operation, write.path, write.query);
    const body = write.bodyEncoding === "form" ? encodeBody(write.body, "form") : write.body;
    return send(operation, { method: write.method, effect: "write", decoder: z.unknown(), bodyEncoding: write.bodyEncoding }, url.href, body, {}, true);
  }

  async function send(operation: string, reviewed: Omit<OperationBinding, "path" | "method"> & { method: OperationBinding["method"] | PassthroughWrite["method"] }, url: string, body: string | undefined, input: RequestOptions, allowEmpty: boolean) {
    // Identity remains canonical JSON for the write coordinator. Only the sink
    // loads and verifies the content-addressed upload before encoding the wire body.
    const wireBody = reviewed.bodyEncoding === "multipart" && body !== undefined ? multipartBody(JSON.parse(body) as Record<string, unknown>) : body;
    for (let attempt = 0; ; attempt++) {
      const remaining = deadline - now();
      if (remaining <= 0) fail("DEADLINE_EXCEEDED", "Invocation deadline exceeded; no request sent", operation);
      if (requests >= 20) fail("LIMIT_EXCEEDED", "Invocation request limit exceeded", operation);
      if (input.signal?.aborted) fail("REQUEST_CANCELLED", "Request cancelled; no request sent", operation);
      requests++;
      const controller = new AbortController();
      const cancel = () => controller.abort();
      input.signal?.addEventListener("abort", cancel, { once: true });
      const timer = setTimeout(cancel, remaining);
      let rateLimits: Record<string, unknown> | undefined;
      try {
        handoffs++;
        const response = await dependencies.fetch(url, {
          method: reviewed.method, headers: { "api-key": apiKey, "user-agent": "hybrid-axi", accept: reviewed.download ? "*/*" : "application/json",
            ...(reviewed.download ? { "accept-encoding": "identity" } : {}),
            ...(body !== undefined && reviewed.bodyEncoding !== "multipart" ? { "content-type": reviewed.bodyEncoding === "form" ? "application/x-www-form-urlencoded" : "application/json" } : {}) },
          ...(wireBody !== undefined ? { body: wireBody } : {}), redirect: "error", signal: controller.signal,
        });
        rateLimits = {};
        for (const name of ["Api-Limits", "Submission-Limits", "Quick-Scan-Limits", "Sample-Download-Limits"]) {
          const value = [...response.headers].find(([field]) => field.toLowerCase() === name.toLowerCase()
            || name === "Submission-Limits" && field.toLowerCase() === 'submission-limits"')?.[1] ?? null;
          if (value !== null) {
            try { rateLimits[name] = { value: redact(JSON.parse(value)) }; }
            catch { rateLimits[name] = { malformed: true }; }
          }
        }
        for (const name of ["Api-Version", "Webservice-Version", "Retry-After", "RateLimit", "RateLimit-Policy",
          "RateLimit-Limit", "RateLimit-Remaining", "RateLimit-Reset", "X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset"]) {
          const value = response.headers.get(name);
          if (value !== null) rateLimits[name] = { value: cut(String(redact(value)), 1000) };
        }
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel();
          fail("REDIRECT_BLOCKED", "Upstream redirect refused", operation, { status: response.status });
        }
        const encoding = response.headers.get("content-encoding");
        if (reviewed.download && response.ok && encoding !== null && encoding.trim().toLowerCase() !== "identity") {
          await response.body?.cancel();
          fail("MALFORMED_RESPONSE", "Encoded artifact delivery cannot preserve upstream bytes", operation, { status: response.status });
        }
        if (reviewed.download && response.ok && Number(response.headers.get("content-length")) > 250 * 1024 * 1024 - downloadBytes) {
          await response.body?.cancel();
          fail("LIMIT_EXCEEDED", "Invocation response byte limit exceeded", operation, { status: response.status });
        }
        const raw = await readBody(response, operation, Boolean(reviewed.download && response.ok));
        const header = response.headers.get("retry-after");
        let retryAfter: number | undefined;
        if (header && /^\d+$/.test(header)) retryAfter = Number(header);
        else if (header && /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i.test(header) && Number.isFinite(Date.parse(header))) {
          retryAfter = Math.max(0, Math.ceil((Date.parse(header) - Date.now()) / 1000));
        }
        if (!Number.isFinite(retryAfter)) retryAfter = undefined;
        if (!response.ok) {
          if (reviewed.retrySafe && reviewed.effect === "read" && !reviewed.download && input.retry !== false
            && attempt < 2 && [429, 502, 503, 504].includes(response.status)) {
            const wait = (retryAfter ?? 1) * 1000;
            if (retryAfter !== undefined && wait >= deadline - now()) {
              fail("RATE_LIMITED", "Retry interval exceeds the remaining invocation budget", operation,
                { status: response.status, retryAfter }, ["Wait for the reported retry interval before a new invocation"]);
            }
            if (wait < deadline - now()) {
              await new Promise<void>((resolve, reject) => {
                const aborted = () => { clearTimeout(waitTimer); reject(new Error("aborted")); };
                const waitTimer = setTimeout(() => { controller.signal.removeEventListener("abort", aborted); resolve(); }, wait);
                controller.signal.addEventListener("abort", aborted, { once: true });
              });
              continue;
            }
          }
          const details = { status: response.status, ...(retryAfter !== undefined ? { retryAfter } : {}) };
          let vendorMessage: string | undefined;
          try {
            const body: unknown = JSON.parse(new TextDecoder().decode(raw));
            if (body && typeof body === "object" && "message" in body && typeof body.message === "string" && body.message.trim()) {
              vendorMessage = cut((options.credential.vendorText ?? String)(String(redact(body.message))).replace(/[\x00-\x1f\x7f]/g, " "), 1000);
            }
          } catch { /* HTML and malformed failures do not expose raw bodies. */ }
          // A write answered 5xx may have been applied, and a write answered 401 or 403 was refused before it changed anything.
          if (reviewed.effect === "write" && !reviewed.download) {
            if (response.status >= 500) fail("OUTCOME_UNKNOWN", "Operation may have succeeded; never replay this intent", operation, details);
            if (response.status === 401 || response.status === 403) {
              fail(response.status === 401 ? "AUTH_REQUIRED" : "PERMISSION_DENIED", `The write was refused and nothing changed${vendorMessage && !options.credential.plainRefusals ? `. Hybrid Analysis said: ${vendorMessage}` : ""}`,
                operation, details, response.status === 401 ? ["Run hybrid-axi auth status"] : []);
            }
          }
          if (response.status === 401) fail("AUTH_REQUIRED", "API authentication failed", operation, details, ["Run hybrid-axi auth status"]);
          if (response.status === 403 && reviewed.download) {
            if (keyLevel === undefined && bindings["key.current"]) {
              try { await request("key.current", { retry: false }); }
              catch { /* Keep the original denial and an explicitly unknown level. */ }
            }
            const restricted = keyLevel === "restricted";
            fail(restricted ? "KEY_LEVEL_RESTRICTED" : "PERMISSION_DENIED",
              restricted ? "Restricted key: account vetting is needed for download access"
                : `Download denied; key level is ${keyLevel ?? "unknown"}. Non-vetted restricted keys cannot download`,
              operation, { ...details, keyLevel: keyLevel ?? "unknown", ...(reviewed.requiredKeyLevel ? { requiredKeyLevel: reviewed.requiredKeyLevel } : {}) },
              ["Run hybrid-axi quota to inspect key level; request account vetting for restricted download access"]);
          }
          if (response.status === 403) fail("PERMISSION_DENIED", "API operation denied for this key", operation, details);
          if (response.status === 429) fail("RATE_LIMITED", "API rate limit reached", operation, details, ["Wait for the reported retry interval before a new invocation"]);
          const message = vendorMessage ?? "Upstream API request failed";
          let validationErrors: unknown;
          try {
            const body: unknown = JSON.parse(new TextDecoder().decode(raw));
            if (body && typeof body === "object" && "validation_errors" in body) {
              // Redact before truncating so a cut credential cannot escape the registry.
              let nodes = 100, characters = 8000;
              const bounded = (value: unknown, depth = 0): unknown => {
                if (--nodes < 0 || depth > 4 || characters <= 0) return "[truncated]";
                if (typeof value === "string") {
                  const text = cut(value.replace(/[\x00-\x1f\x7f]/g, " "), Math.min(1000, characters));
                  characters -= text.length;
                  return text;
                }
                if (Array.isArray(value)) return value.slice(0, 20).map((child) => bounded(child, depth + 1));
                if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).slice(0, 20)
                  .map(([key, child]) => [key.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 100), bounded(child, depth + 1)]));
                return value;
              };
              validationErrors = bounded(redact(body.validation_errors));
            }
          } catch { /* HTML and malformed failures do not expose raw bodies. */ }
          fail("UPSTREAM_ERROR", message, operation, { ...details, ...(validationErrors !== undefined ? { validation_errors: validationErrors } : {}) });
        }
        let responseBody: unknown;
        const diagnostics = new ResponseDiagnostics({ text: (value) => String(redact(value)) }, ["MALFORMED_RESPONSE"]);
        if (reviewed.download) responseBody = raw;
        else if (response.status === 204 || allowEmpty && !raw.byteLength) responseBody = null;
        else {
          try { responseBody = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); }
          catch {
            diagnostics.record(response.status, response.headers, undefined);
            fail("MALFORMED_RESPONSE", "Upstream returned invalid JSON", operation, diagnostics.forError({ code: "MALFORMED_RESPONSE" }));
          }
        }
        const decoded = reviewed.decoder.safeParse(responseBody);
        if (!decoded.success) {
          diagnostics.record(response.status, response.headers, responseBody);
          diagnostics.validationFailed(decoded.error.issues);
          fail("MALFORMED_RESPONSE", "Upstream response does not match the documented contract", operation, diagnostics.forError({ code: "MALFORMED_RESPONSE" }));
        }
        if (operation === "key.current") {
          const level = (decoded.data as { auth_level_name?: unknown }).auth_level_name;
          keyLevel = typeof level === "string" && ["restricted", "default", "elevated", "super"].includes(level) ? level : undefined;
        }
        return { status: response.status, body: reviewed.download ? decoded.data : reveal(decoded.data), rateLimits };
      } catch (error) {
        if (error instanceof TransportError) {
          if (rateLimits !== undefined) error.error.rateLimits = rateLimits;
          throw error;
        }
        const details = rateLimits !== undefined ? { rateLimits } : {};
        if (controller.signal.aborted) fail(input.signal?.aborted ? "REQUEST_CANCELLED" : "TIMEOUT",
          "Request outcome is ambiguous; it was not replayed", operation, details, ["Inspect any known result ID before deciding whether to send again"]);
        fail("NETWORK_ERROR", "Request failed with an unknown outcome; it was not replayed", operation, details);
      } finally {
        clearTimeout(timer);
        input.signal?.removeEventListener("abort", cancel);
      }
    }
  }

  return { prepare, request, passthrough, read, handoffs: () => handoffs };
}
