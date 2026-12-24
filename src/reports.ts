import { AxiError } from "axi-sdk-js";
import { reportArtifacts, reportCatalogue, reportReads } from "./report-catalogue.js";
import { hostedHelp, transportBindings, suggestion } from "./catalogue.js";
import { artifactOutput, saveArtifact } from "./report-file.js";
import { TransportError, type PassthroughWrite, type RequestOptions, type Transport } from "./transport-core.js";
import { searchCommand } from "./search.js";
import { guardedArtifacts } from "./download-catalogue.js";
import { waitForResult } from "./bounded-wait.js";
import { cut, printedLength, redactCredentialFields } from "./redact.js";

// Raw GETs that are not plain reads: artifact and malware downloads keep their
// guarded commands and opt-in, a refresh starts a new analysis, and the
// hunting feed marks matches delivered. Paths below these routes are refused too.
const rawGetRefusals: readonly { template: string; message: string; help: string }[] = [
  ...Object.values(transportBindings).filter((binding) => binding.method === "GET" && (binding.download || binding.effect !== "read"))
    .map((binding) => ({ template: binding.path, message: binding.download ? "Downloads use their own command and opt-in, never api get" : "This GET changes vendor state. Use its guarded command",
      help: binding.download ? "Use hybrid-axi report file or hash file, which keep the download opt-in and private file checks" : "Use hybrid-axi hunting matches, which previews the account-wide consumption first" })),
  ...["/api/v2/report/{id}/file/{type}", "/api/v2/report/{id}/dropped-file/{hash}", "/api/v2/report/{id}/dropped-file-raw/{hash}",
    "/api/v2/report/{id}/dropped-files"].map((template) => ({ template, message: "Downloads use their own command and opt-in, never api get",
    help: "Use hybrid-axi report file or hash file, which keep the download opt-in and private file checks" })),
  { template: "/api/v2/overview/{sha256}/refresh", message: "A refresh starts a new analysis, so it is not a read",
    help: "No hybrid-axi command sends a refresh yet" },
];

// Removes every trailing .json, dot and comma in one pass from the end.
function withoutSuffixes(part: string): string {
  let end = part.length;
  for (;;) {
    if (part.endsWith(".json", end)) end -= 5;
    else if (part[end - 1] === "." || part[end - 1] === ",") end--;
    else return part.slice(0, end);
  }
}

// The one canonical form of a raw path. The refusal list and the reviewed
// operation lookup compare only this form, and the request keeps the
// caller's spelling. A path that has no single canonical form is refused.
export function canonicalApiPath(pathname: string): string {
  if (!pathname.startsWith("/") || /[\\%#;\x00-\x20\x7f]/u.test(pathname)
    || pathname.slice(1).split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new AxiError("Use a relative reviewed API path without encoding or traversal", "VALIDATION_ERROR", [
      "API paths cannot contain empty, . or .. segments, percent-encoding, semicolons, backslashes or control characters",
    ]);
  }
  // Spellings the vendor may route alike: letter case, a trailing dot or comma, a .json suffix and zero-padded numbers.
  const segments = pathname.toLowerCase().slice(1).split("/")
    .map((part) => withoutSuffixes(part).replace(/^0+(?=\d)/, ""));
  if (segments.some((part) => part === "")) {
    throw new AxiError("Use a relative reviewed API path without encoding or traversal", "VALIDATION_ERROR", [
      "API path segments cannot consist only of dots or commas",
    ]);
  }
  return `/${segments.join("/")}`;
}

// A hosted run accepts the raw paths that release 0.1.x accepted, compared exactly as they are written and sent.
function writtenApiPath(pathname: string): string {
  if (/[\\%#\x00-\x20\x7f]/u.test(pathname) || pathname.includes("//") || pathname.split("/").some((part) => part === "." || part === "..")) {
    throw new AxiError("Use a relative reviewed API path without encoding or traversal", "VALIDATION_ERROR");
  }
  return pathname;
}

const rootless = (route: string): string[] => route.replace(/^\/api\/(?:v2|labs)(?=\/|$)/, "").split("/");

function rawGetRefusal(canonical: string) {
  const segments = rootless(canonical);
  return rawGetRefusals.find(({ template }) => {
    const parts = rootless(template.toLowerCase());
    return parts.length <= segments.length && parts.every((part, index) => part.startsWith("{") || part === segments[index]);
  });
}

const reportId = /^(?:[A-Za-z0-9_-]{1,256}|[a-f\d]{64}:\d+)$/i;
const rawSearch = { hashOverview: "hash show", labsOverview: "hash show", hashSearch: "hash search", queryResults: "search results" } as const;

// `hosted` keeps the routes of release 0.1.x: raw reads reach only the reviewed operations, and raw writes keep that release's paths.
export function parseReport(argv: string[], hosted = false) {
  let prefix = 0;
  while (["--config", "--profile"].includes(argv[prefix] ?? "") && argv[prefix + 1] && !argv[prefix + 1]!.startsWith("-")) prefix += 2;
  argv = [...argv.slice(prefix), ...argv.slice(0, prefix)];
  const command = [argv.slice(0, 3).join(" "), argv.slice(0, 2).join(" ")].find((name) => Object.hasOwn(reportCatalogue, name));
  if (!command) return undefined;
  const entry = hosted ? hostedHelp({ command, ...reportCatalogue[command]! }) as typeof reportCatalogue[string] : reportCatalogue[command]!;
  const rawWrite = command.startsWith("api ") && command !== "api get";
  const usage = (message: string): never => { throw new AxiError(message, "VALIDATION_ERROR", [
    `Valid flags for ${command}: ${Object.keys(entry.flags).join(", ")}`, ...entry.examples,
  ]); };
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let index = command.split(" ").length; index < argv.length; index++) {
    const word = argv[index]!;
    if (!word.startsWith("-")) { positional.push(word); continue; }
    const flagName = word.split("=", 1)[0]!;
    if (!Object.hasOwn(entry.flags, word) || Object.hasOwn(flags, word)) usage(`Unknown or duplicate flag: ${flagName}`);
    if (["--help", "--full", "--labs", "--execute", "--dry-run"].includes(word)) flags[word] = "true";
    else {
      const value = argv[++index];
      const jsonValue = rawWrite && (word === "--body" || word === "--form");
      if (!value?.trim() || (!jsonValue && value.startsWith("-"))) usage(`Flag requires a value: ${flagName}`);
      flags[word] = value!;
    }
  }
  const needsId = command.startsWith("report ") || command === "hash file" || command.startsWith("api ");
  if (positional.length > (command === "report batch" ? 20 : needsId ? 1 : 0)) usage(command === "report batch" ? "Batch accepts at most 20 known IDs" : "Unexpected positional argument");
  if (flags["--help"]) return { command, flags, positional, help: { command, ...entry } };
  if (needsId && (command === "report batch" ? !positional.length : positional.length !== 1)) usage(command === "report batch" ? "At least one known report ID is required" : "One positional identifier or API path is required");
  if (command.startsWith("report ") && positional.some((id) => !reportId.test(id))) usage("Expected a job ID or sha256:environmentId");
  if (["report batch", "report wait"].includes(command) && positional.some((id) => /^(?:[a-f\d]{32}|[a-f\d]{40}|[a-f\d]{64}|[a-f\d]{128})$/i.test(id))) usage("Bare hashes can match multiple reports; use hash search --hash <hash> and supply explicit job IDs or sha256:environmentId");
  const bound = command === "report batch" ? "--limit" : command === "report wait" ? "--timeout" : undefined;
  if (bound && (!flags[bound] || !/^\d+$/.test(flags[bound]!) || Number(flags[bound]) < 1 || Number(flags[bound]) > 20)) usage(`${bound} is required and must be an integer from 1 to 20`);
  if (command === "hash file" && !/^[a-f\d]{64}$/i.test(positional[0]!)) usage("Expected a SHA256");
  if (flags["--execute"] && flags["--dry-run"]) usage("--execute and --dry-run are mutually exclusive");
  if (flags["--full"] && flags["--fields"]) usage("Choose --full or --fields");
  if (flags["--fields"] && !/^[A-Za-z_]\w*(,[A-Za-z_]\w*)*$/.test(flags["--fields"])) usage("Use comma-separated field names");
  for (const name of ["--page", "--limit"]) if (flags[name] && (!/^\d+$/.test(flags[name]) || !Number.isSafeInteger(Number(flags[name])) || Number(flags[name]) < 1)) usage(`${name} must be a positive integer`);
  let operation = command;
  let output: string | undefined;
  let guarded = false;
  let passthrough: PassthroughWrite | undefined;
  const request: RequestOptions = { ...(command.startsWith("report ") ? { pathParams: { id: positional[0]! } } : {}) };
  if (command === "report file" || command === "hash file") {
    const type = command === "hash file" ? "bin" : flags["--type"];
    if (!type || !Object.hasOwn(reportArtifacts, type) && !Object.hasOwn(guardedArtifacts, type)) usage("Choose exactly one documented artifact type");
    if (!flags["--output"]) usage("--output is required");
    output = artifactOutput(flags["--output"]!);
    guarded = command === "hash file" || Object.hasOwn(guardedArtifacts, type!);
    if (!guarded && ["--execute", "--dry-run", "--confirm"].some((name) => flags[name] !== undefined)) usage("Execution flags apply only to guarded artifact types");
    operation = command === "hash file" ? "hash-download-bin" : guarded ? guardedArtifacts[type as keyof typeof guardedArtifacts].operation : `report artifact ${type}`;
  } else if (command.startsWith("api ")) {
    const path = positional[0]!;
    if (/^[A-Za-z]:\//.test(path)) throw new AxiError("API path was converted to a Windows drive path", "VALIDATION_ERROR", [
      "Git Bash rewrote the leading slash. Pass the path without it (report/<id>/summary) or set MSYS_NO_PATHCONV=1",
    ]);
    const queryStart = path.indexOf("?");
    const rawPathname = queryStart === -1 ? path : path.slice(0, queryStart);
    const queryText = queryStart === -1 ? undefined : path.slice(queryStart + 1);
    const pathname = rawPathname && !rawPathname.startsWith("/") ? `/${rawPathname}` : rawPathname;
    try { decodeURIComponent(queryText ?? ""); } catch { usage("Invalid API query encoding"); }
    if (!pathname || (!rawWrite && queryText?.includes("?"))) usage("Use a relative reviewed API path without encoding or traversal");
    const absolute = `/api/${flags["--labs"] ? "labs" : "v2"}${pathname}`;
    let canonical: string;
    try { canonical = (hosted ? writtenApiPath : canonicalApiPath)(absolute); } catch { usage("Use a relative reviewed API path without encoding or traversal"); }
    if (rawWrite) return { command, flags, positional, operation, request, output, guarded, passthrough: passthroughWrite(command, absolute, queryText, flags, usage), rawRead: undefined, hosted };
    const allowed = new Set([...Object.keys(reportReads), ...Object.keys(rawSearch), "key.current", "key.submission-quota"]);
    let found = false;
    let mismatch: string | undefined;
    for (const [name, binding] of Object.entries(transportBindings)) {
      if (!allowed.has(name) || binding.method !== "GET" || binding.effect !== "read" || binding.download) continue;
      const template = binding.path.split("/");
      const segments = absolute.split("/");
      const lowered = canonical!.split("/");
      if (template.length !== segments.length || template.some((part, index) => !part.startsWith("{") && part.toLowerCase() !== lowered[index])) continue;
      // Another spelling of a reviewed route is sent as written through the raw read.
      if (template.some((part, index) => !part.startsWith("{") && part !== segments[index])) break;
      const pathParams: Record<string, string> = {};
      template.forEach((part, index) => { if (part.startsWith("{")) pathParams[part.slice(1, -1)] = segments[index]!; });
      if (Object.entries(pathParams).some(([key, value]) => key === "id" ? !reportId.test(value) : !/^[a-f\d]{64}$/i.test(value))) {
        mismatch ??= "Invalid API path identifier";
        continue;
      }
      const query: Record<string, string | number | boolean> = Object.create(null) as Record<string, string | number | boolean>;
      let duplicate = false;
      for (const [key, value] of new URLSearchParams(queryText)) {
        if (Object.hasOwn(query, key)) duplicate = true;
        query[key] = key === "page" && /^\d+$/.test(value) ? Number(value) : value;
      }
      if (duplicate || (binding.query ? !binding.query.safeParse(query).success : Object.keys(query).length)) {
        mismatch ??= duplicate ? "Duplicate API query parameter" : "Query does not match the reviewed operation schema";
        continue;
      }
      Object.assign(request, { pathParams, query });
      operation = name;
      found = true;
      break;
    }
    if (hosted && !found) usage(mismatch ?? "API path is not a reviewed JSON read; binary, mixed, refresh, consuming and unbound routes are blocked");
    const refusal = rawGetRefusal(canonical!);
    if (refusal) throw new AxiError(refusal.message, "VALIDATION_ERROR", [refusal.help]);
    if (!found) {
      if (flags["--limit"]) usage("--limit is only available for reviewed row collections");
      return { command, flags, positional, operation: "api get", request, output, guarded, passthrough, rawRead: { path: absolute, ...(queryText === undefined ? {} : { query: queryText }) }, hosted };
    }
    if (flags["--limit"] && !reportReads[operation]?.rows && !(hosted && ["hashOverview", "labsOverview", "hashSearch"].includes(operation))) usage("--limit is only available for reviewed row collections");
  } else {
    if (command === "report memory strings" || command === "report memory hex") {
      if (!flags["--filename"] || flags["--filename"].length > 4096) usage("--filename is required and must be at most 4096 characters");
      request.query = { filename: flags["--filename"]! };
    }
    if (command === "feed abuse") request.query = { page: Number(flags["--page"] ?? "1") };
  }
  return { command, flags, positional, operation, request, output, guarded, passthrough, rawRead: undefined as { path: string; query?: string } | undefined, hosted };
}

function passthroughWrite(command: string, path: string, queryText: string | undefined, flags: Record<string, string>, usage: (message: string) => never): PassthroughWrite {
  if (flags["--body"] !== undefined && flags["--form"] !== undefined) usage("Choose --body or --form");
  const method = command.slice(4).toUpperCase() as PassthroughWrite["method"];
  const target = { method, path, query: queryText };
  const form = flags["--form"];
  const text = flags["--body"] ?? form;
  if (text === undefined) return target;
  let body: unknown;
  try {
    body = JSON.parse(text, form === undefined ? undefined : (_key, value: unknown, context?: { source: string }) =>
      typeof value === "number" && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)) ? context!.source : value);
  } catch { usage(`${form === undefined ? "--body" : "--form"} must be valid JSON`); }
  if (form === undefined) return { ...target, body: text };
  const field = (value: unknown) => typeof value === "string" || typeof value === "boolean";
  if (body && typeof body === "object" && !Array.isArray(body)
    && Object.values(body).every((value) => Array.isArray(value) ? value.every(field) : field(value))) {
    return { ...target, body, bodyEncoding: "form" };
  }
  return usage("--form must be a JSON object of strings, finite numbers with safe integers, booleans or arrays of those values");
}

// Answers from these routes carry the API key in a bare `key` field, also with a suffix such as key/current/x or a repeated API root.
const OWN_KEY_ROUTE = /^(?:\/api\/(?:v2|labs))+\/key[^/]*(?:\/|$)/;
// A path without a canonical form counts as one, which only hides more.
export const isOwnKeyRoute = (path: string): boolean => {
  try { return OWN_KEY_ROUTE.test(canonicalApiPath(path)); } catch { return true; }
};

export async function reportCommand(parsed: NonNullable<ReturnType<typeof parseReport>>, transport: Transport,
  secrets: { show: boolean } = { show: false }): Promise<Record<string, unknown>> {
  if (parsed.help) return parsed.help;
  const { command, flags, positional, operation, request, output } = parsed;
  const next = (suffix: string) => `${suggestion(command, flags["--config"], flags["--profile"])}${positional[0] ? ` '${positional[0].replaceAll("'", "'\"'\"'")}'` : ""}${flags["--labs"] ? " --labs" : ""}${flags["--filename"] ? ` --filename '${flags["--filename"].replaceAll("'", "'\"'\"'")}'` : ""}${flags["--page"] ? ` --page ${flags["--page"]}` : ""}${suffix}`;
  if (command === "report batch") {
    const results: Record<string, unknown>[] = [];
    const { "--limit": _limit, ...summaryFlags } = flags;
    let stopped: TransportError | undefined;
    for (const [index, id] of positional.entries()) {
      if (stopped) {
        results.push({ id, ...stopped.toJSON(), skipped: true });
        continue;
      }
      if (index >= Number(flags["--limit"])) {
        results.push({ id, error: { code: "LIMIT_EXCEEDED", message: "Explicit batch summary limit reached; no request sent" } });
        continue;
      }
      try {
        results.push({ id, ...await reportCommand({ ...parsed, command: "report show", flags: summaryFlags, positional: [id], operation: "report show", request: { pathParams: { id }, retry: false } }, transport) });
      } catch (error) {
        if (!(error instanceof TransportError)) throw error;
        results.push({ id, ...error.toJSON() });
        if (["LIMIT_EXCEEDED", "DEADLINE_EXCEEDED"].includes(error.error.code)) stopped = error;
      }
    }
    return { results, count: results.length, complete: results.every((item) => !item.error) };
  }
  const waiting = command === "report wait" ? await waitForResult(transport, "report state", positional[0]!, Number(flags["--timeout"])) : undefined;
  if (Object.hasOwn(rawSearch, operation!) && (command !== "api get" || parsed.hosted)) {
    const source: Transport = command !== "api get" || secrets.show ? transport : { request: async (...request) => {
      const answer = await transport.request(...request);
      return { ...answer, body: redactCredentialFields(answer.body) };
    } };
    const target = rawSearch[operation as keyof typeof rawSearch];
    return searchCommand({ command: target, flags: { ...flags, ...(operation === "labsOverview" ? { "--labs": "true" } : {}), ...(operation === "hashSearch" ? { "--hash": String(request!.query!.hash) } : {}) },
      positional: [request!.pathParams?.sha256 ?? request!.pathParams?.id ?? ""], body: {} }, source);
  }
  let response;
  try {
    if (parsed.rawRead) {
      if (!transport.read) throw new TransportError({ code: "OPERATION_BLOCKED", message: "This transport cannot send raw reads", operation: command });
      response = await transport.read(parsed.rawRead.path, parsed.rawRead.query);
    } else response = waiting ? { body: waiting.value } : await transport.request(operation!, request);
    if (command === "api get") {
      const keyRoute = operation === "key.current" || (parsed.rawRead !== undefined && isOwnKeyRoute(parsed.rawRead.path));
      response = { ...response, body: keyRoute || !secrets.show ? redactCredentialFields(response.body, keyRoute) : response.body };
    }
  }
  catch (error) {
    if (operation === "report show" && error instanceof TransportError && error.error.status === 410) {
      throw new TransportError(error.error, [`${suggestion("report children", flags["--config"], flags["--profile"])} ${request!.pathParams!.id}`]);
    }
    throw error;
  }
  if (output) {
    const artifact = transportBindings[operation!]!;
    const deprecated = Object.values(reportArtifacts).find((binding) => binding.path === artifact.path)?.deprecated;
    return { id: positional[0], type: flags["--type"], ...saveArtifact(output, response.body as Uint8Array, operation!), ...(deprecated ? { deprecated: true, warning: "This normal report format uses the deprecated /report/{id}/file/{type} route" } : {}) };
  }
  const definition = parsed.rawRead ? undefined : reportReads[waiting ? "report state" : operation!];
  const truncation: { path: string; returned: number; total: number }[] = [];
  function trim(value: unknown, path = "result"): unknown {
    if (flags["--full"]) return value;
    if (typeof value === "string" && printedLength(value) > 1000) {
      const kept = cut(value, 1000);
      truncation.push({ path, returned: printedLength(kept), total: printedLength(value) });
      return `${kept}\n... (truncated, ${printedLength(value)} chars total)`;
    }
    if (Array.isArray(value)) {
      if (value.length > 100) truncation.push({ path, returned: 100, total: value.length });
      return value.slice(0, 100).map((entry, index) => trim(entry, `${path}.${index}`));
    }
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, trim(child, `${path}.${key}`)]));
    return value;
  }
  const select = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) && !flags["--full"]
    ? Object.fromEntries((flags["--fields"]?.split(",") ?? (command === "api get" && !parsed.hosted ? undefined : definition?.fields) ?? Object.keys(value)).filter((key) => Object.hasOwn(value, key)).map((key) => [key, (value as Record<string, unknown>)[key]])) : value;
  const { value: _value, help: _help, ...waitStatus } = waiting ?? {};
  const meta: Record<string, unknown> = { ...waitStatus, ...(waiting ? { id: positional[0] } : {}), ...(definition?.deprecated ? { deprecated: true, warning: "Deprecated latest feed; use hybrid-axi feed detonation for the current feed" } : {}) };
  const help: string[] = [];
  if (waiting && !waiting.complete) help.push(...(waiting.help ?? []), next(` --timeout ${flags["--timeout"]}${flags["--full"] ? " --full" : flags["--fields"] ? ` --fields ${flags["--fields"]}` : ""}`));
  if (definition?.rows) {
    const envelope = response.body as Record<string, unknown>;
    const rows = (definition.rows === true ? response.body : envelope[definition.rows]) as unknown[];
    const limit = Number(flags["--limit"] ?? "100");
    const shown = rows.slice(0, limit);
    const more = shown.length < rows.length;
    const pages = operation === "feed abuse" ? Number(envelope.number_of_pages) : 1;
    const page = Number(request?.query?.page ?? "1");
    Object.assign(meta, { results: shown.map((row, index) => trim(select(row), `results.${index}`)), count: shown.length,
      available: rows.length, ...(definition.total ? { total: envelope[definition.total] } : definition.cap ? {} : { total: rows.length }),
      complete: !more && page >= pages, ...(definition.cap ? { upstreamCap: definition.cap, scope: "Most recent upstream window; older entries are unavailable from this route" } : {}) });
    if (!rows.length) meta.message = `0 results for ${operation}`;
    if (more) help.push(next(` --limit ${rows.length}${flags["--full"] ? " --full" : flags["--fields"] ? ` --fields ${flags["--fields"]}` : ""}`));
    if (page < pages) {
      meta.continuation = { page: page + 1 };
      help.push(`${suggestion("feed abuse", flags["--config"], flags["--profile"])} --page ${page + 1}${flags["--limit"] ? ` --limit ${flags["--limit"]}` : ""}${flags["--full"] ? " --full" : flags["--fields"] ? ` --fields ${flags["--fields"]}` : ""}`);
    }
  } else if (response.body !== undefined) meta.result = trim(select(response.body));
  if (truncation.length) { meta.truncation = truncation; help.push(next(` --full${flags["--limit"] ? ` --limit ${flags["--limit"]}` : ""}${waiting ? ` --timeout ${flags["--timeout"]}` : ""}`)); }
  return { ...meta, ...(help.length ? { help } : {}) };
}
