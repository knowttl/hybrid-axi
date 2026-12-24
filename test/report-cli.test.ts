import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { decode } from "@toon-format/toon";
import { expect, test, vi } from "vitest";
import { main } from "../src/cli.js";
import { transportBindings } from "../src/catalogue.js";
import { constructTransport } from "../src/transport-core.js";
import { SECRETS_HIDDEN } from "../src/redact.js";
import { fakeHttpsHybrid, fakeTransport, keyBody, quotaBody, syntheticKey, type Reply } from "./support/fake-hybrid.js";

const id = "a".repeat(64) + ":120";
const summary = { job_id: "synthetic-job", state: "SUCCESS", verdict: "malicious", threat_score: 80 };

test("batch reads the selected known IDs with the selected profile and fields", async () => {
  const result = await cli(["--config", "<dir>/config.json", "--profile", "example", "report", "batch", "child-one", id, "--limit", "2", "--fields", "job_id,verdict"], [
    { body: summary }, { body: { ...summary, job_id: "child-two", verdict: "clean" } },
  ], { before: (directory) => writeFileSync(join(directory, "config.json"), JSON.stringify({ version: 1, profiles: { example: {} } }), { mode: 0o600 }) });
  expect(result.code).toBe(0);
  expect(result.output).toEqual({ complete: true, count: 2, results: [
    { id: "child-one", result: { job_id: "synthetic-job", verdict: "malicious" } },
    { id, result: { job_id: "child-two", verdict: "clean" } },
  ] });
  expect(result.requests).toMatchObject([
    { method: "GET", url: "/api/v2/report/child-one/summary", body: "" },
    { method: "GET", url: `/api/v2/report/${encodeURIComponent(id)}/summary`, body: "" },
  ]);
});

test("batch discloses a container failure and continues with the remaining known ID", async () => {
  const result = await cli(["report", "batch", "container", "child", "--limit", "2", "--profile", "example", "--config", "<dir>/config.json"], [
    { status: 410, body: { message: "Container" } }, { body: summary },
  ], { before: (directory) => writeFileSync(join(directory, "config.json"), JSON.stringify({ version: 1, profiles: { example: {} } }), { mode: 0o600 }) });
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ complete: false, count: 2, results: [
    { id: "container", error: { status: 410 }, help: [expect.stringMatching(/report children --config '.+config.json' --profile 'example' container$/)] },
    { id: "child", result: summary },
  ] });
});

test("batch discloses IDs beyond its explicit limit without requesting them", async () => {
  const result = await cli(["report", "batch", "one", "two", "--limit", "1"], [{ body: summary }]);
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ complete: false, results: [
    { id: "one", result: summary }, { id: "two", error: { code: "LIMIT_EXCEEDED" } },
  ] });
  expect(result.requests).toHaveLength(1);
});

test("batch preserves earlier summaries and stops on the shared JSON budget", async () => {
  const body = { ...summary, detail: "x".repeat(11 * 1024 * 1024) };
  const result = await cli(["report", "batch", "one", "two", "three", "--limit", "3"], [{ body }, { body }], { scripted: true });
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ complete: false, results: [
    { id: "one", result: summary }, { id: "two", error: { code: "LIMIT_EXCEEDED" } },
    { id: "three", error: { code: "LIMIT_EXCEEDED" }, skipped: true },
  ] });
  expect(result.requests).toHaveLength(2);
});

test.each([
  ["report", "batch", "a".repeat(64), "--limit", "1"],
  ["report", "wait", "a".repeat(64), "--timeout", "2"],
])("bounded report reads reject ambiguous bare hashes before credentials: %j", async (...argv) => {
  const result = await cli(argv, [], { noCredentials: true });
  expect(result.code).toBe(2);
  expect(result.output).toMatchObject({ error: expect.stringContaining("Bare hashes can match multiple reports"), code: "VALIDATION_ERROR" });
  expect(result.requests).toHaveLength(0);
});

test.each([
  ["report", "batch", "job"], ["report", "batch", "job", "--limit", "21"],
  ["report", "wait", "job"], ["report", "wait", "job", "--timeout", "0"],
  ["quick-scan", "wait", "scan"], ["quick-scan", "wait", "scan", "--timeout", "21"],
])("bounded reads require a valid explicit bound before credentials: %j", async (...argv) => {
  const result = await cli(argv, [], { noCredentials: true });
  expect(result.code).toBe(2);
  expect(result.output).toMatchObject({ code: "VALIDATION_ERROR" });
  expect(result.requests).toHaveLength(0);
});

test.each([
  { group: "report", pending: { state: "IN_PROGRESS" }, finished: { state: "SUCCESS" }, view: "result", path: "report/job/state" },
  { group: "report", pending: { state: "IN_PROGRESS" }, finished: { state: "ERROR" }, view: "result", path: "report/job/state" },
  { group: "quick-scan", pending: { id: "job", finished: false, sha256: "a".repeat(64) }, finished: { id: "job", finished: true, sha256: "a".repeat(64) }, view: "scan", path: "quick-scan/job" },
])("$group wait reads the same ID until completion without resubmission", async ({ group, pending, finished, view, path }) => {
  vi.useFakeTimers();
  try {
    const pendingResult = cli([group, "wait", "job", "--timeout", "3", "--full"], [{ body: pending }, { body: finished }], { scripted: true });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pendingResult;
    expect(result.code).toBe(0);
    expect(result.output).toEqual({ id: "job", complete: true, [view]: finished });
    expect(result.requests).toMatchObject([
      { url: `https://hybrid-analysis.com/api/v2/${path}`, init: { method: "GET" } },
      { url: `https://hybrid-analysis.com/api/v2/${path}`, init: { method: "GET" } },
    ]);
  } finally { vi.useRealTimers(); }
});

test.each([
  { group: "report", body: { state: "IN_PROGRESS" }, view: "result" },
  { group: "quick-scan", body: { id: "job", finished: false, sha256: "a".repeat(64) }, view: "scan" },
])("$group wait retains its last result when the explicit deadline expires", async ({ group, body, view }) => {
  vi.useFakeTimers();
  try {
    const pendingResult = cli([group, "wait", "job", "--timeout", "1", "--full"], [{ body }], { scripted: true });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pendingResult;
    expect(result.code).toBe(1);
    expect(result.output).toMatchObject({ id: "job", complete: false, reason: "WAIT_TIMEOUT", [view]: body });
    expect(result.requests).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});

test("report wait retains the selected fields and profile on a later read failure", async () => {
  vi.useFakeTimers();
  try {
    const pendingResult = cli(["report", "wait", "job", "--timeout", "3", "--fields", "state", "--profile", "example", "--config", "<dir>/config.json"], [
      { body: { state: "IN_PROGRESS", error: null } }, { status: 429, body: { message: "Rate limited" }, headers: { "retry-after": "10" } },
    ], { scripted: true, before: (directory) => writeFileSync(join(directory, "config.json"), JSON.stringify({ version: 1, profiles: { example: {} } }), { mode: 0o600 }) });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pendingResult;
    expect(result.code).toBe(1);
    expect(result.output).toMatchObject({ id: "job", complete: false, reason: "RATE_LIMITED", result: { state: "IN_PROGRESS" }, error: { code: "RATE_LIMITED", retryAfter: 10 },
      help: ["Wait for the reported retry interval before a new invocation", expect.stringMatching(/report wait --config '.+config.json' --profile 'example' 'job' --timeout 3 --fields state$/)] });
    expect(result.requests).toHaveLength(2);
  } finally { vi.useRealTimers(); }
});

test("quick-scan wait aborts an in-flight read at its deadline and retains the last scan", async () => {
  vi.useFakeTimers();
  const directory = mkdtempSync(join(tmpdir(), "hybrid-wait-"));
  const scan = { id: "job", finished: false, sha256: "a".repeat(64) };
  const fake = fakeTransport([{ body: scan }, "hang"], { credential: { apiKey: syntheticKey, redact: (value) => value } });
  let stdout = "";
  const previous = process.exitCode;
  try {
    process.exitCode = 0;
    const pending = main(["quick-scan", "wait", "job", "--timeout", "2", "--fields", "finished"], {
      credentials: { env: { HYBRID_AXI_API_KEY: syntheticKey }, home: directory },
      stdout: { write: (chunk) => { stdout += chunk; } }, createTransport: () => fake.transport,
    });
    await vi.advanceTimersByTimeAsync(2000);
    await pending;
    expect(process.exitCode).toBe(1);
    expect(decode(stdout)).toMatchObject({ id: "job", complete: false, reason: "WAIT_TIMEOUT", scan: { finished: false }, error: { code: "REQUEST_CANCELLED" },
      help: expect.arrayContaining(["Run hybrid-axi quick-scan wait job --timeout 2 --fields finished"]) });
    expect(fake.requests).toHaveLength(2);
  } finally { process.exitCode = previous; vi.useRealTimers(); rmSync(directory, { recursive: true, force: true }); }
});

test.each(["C:/Program Files/Git/report/job/summary", "d:/report/job/summary"])("raw API explains Git Bash path conversion: %s", async (path) => {
  const result = await cli(["api", "get", path], [], { noCredentials: true });
  expect(result.code).toBe(2);
  expect(result.output).toMatchObject({ code: "VALIDATION_ERROR",
    help: ["Git Bash rewrote the leading slash. Pass the path without it (report/<id>/summary) or set MSYS_NO_PATHCONV=1"] });
  expect(result.requests).toHaveLength(0);
});

async function cli(argv: string[], replies: Reply[], options: {
  before?: (directory: string) => void;
  inspect?: (directory: string) => void;
  afterRequest?: (directory: string) => void;
  scripted?: boolean;
  noCredentials?: boolean;
  env?: NodeJS.ProcessEnv;
  response?: (response: Response) => Response;
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), "hybrid-report-"));
  const upstream = options.scripted ? undefined : await fakeHttpsHybrid(replies);
  let stdout = "";
  const previous = process.exitCode;
  try {
    options.before?.(directory);
    process.exitCode = 0;
    const scripted = options.scripted ? fakeTransport(replies, { credential: { apiKey: syntheticKey, redact: (value) => value } }) : undefined;
    await main(argv.map((word) => word.replaceAll("<dir>", directory)), {
      credentials: { env: { ...options.noCredentials ? {} : { HYBRID_AXI_API_KEY: syntheticKey }, ...options.env }, home: directory },
      stdout: { write: (chunk) => { stdout += chunk; } },
      createTransport: (credential) => scripted?.transport ?? constructTransport({ credential }, { bindings: transportBindings,
        fetch: async (url, init) => { const response = await upstream!.fetch(url, init); options.afterRequest?.(directory); return options.response?.(response) ?? response; } }),
    });
    options.inspect?.(directory);
    return { output: decode(stdout), stdout, code: process.exitCode, requests: upstream?.requests ?? scripted!.requests };
  } finally { process.exitCode = previous; await upstream?.close(); rmSync(directory, { recursive: true, force: true }); }
}

test.each([
  { argv: ["report", "show", id], path: `/report/${encodeURIComponent(id)}/summary`, body: summary, expected: { result: summary } },
  { argv: ["report", "state", id], path: `/report/${encodeURIComponent(id)}/state`, body: { state: "IN_PROGRESS" }, expected: { result: { state: "IN_PROGRESS" } } },
  { argv: ["report", "children", id], path: `/report/${encodeURIComponent(id)}/children`, body: ["child-one", "child-two"], expected: { count: 2, total: 2, complete: true, results: ["child-one", "child-two"] } },
  { argv: ["report", "memory", "list", id], path: `/report/${encodeURIComponent(id)}/memory-dumps-list`, body: [{ filename: "dump.bin", address: "0x100", flags: "rw", file_process_pid: 7 }], expected: { count: 1, results: [{ filename: "dump.bin", address: "0x100", flags: "rw", file_process_pid: 7 }] } },
  { argv: ["report", "memory", "strings", id, "--filename", "dump & one.bin"], path: `/report/${encodeURIComponent(id)}/memory-dump/extracted-strings?filename=dump+%26+one.bin`, body: { data: ["inert string"] }, expected: { count: 1, results: ["inert string"] } },
  { argv: ["report", "memory", "hex", id, "--filename", "dump.bin"], path: `/report/${encodeURIComponent(id)}/memory-dump/hex-dump?filename=dump.bin`, body: { data: ["0000 00 01"] }, expected: { count: 1, results: ["0000 00 01"] } },
  { argv: ["report", "screenshots", id], path: `/report/${encodeURIComponent(id)}/screenshots`, body: [{ name: "desktop", date: "2026-10-22T00:00:00Z", image: "AAAA" }], expected: { count: 1 } },
  { argv: ["feed", "latest"], path: "/feed/latest", body: { count: 1, status: "ok", data: [{ job_id: "job", sha256: "a".repeat(64), analysis_start_time: "2026-10-22T00:00:00Z" }] }, expected: { deprecated: true, count: 1, total: 1, upstreamCap: 250 } },
  { argv: ["feed", "detonation"], path: "/feed/detonation", body: [{ report_id: "job", sha256: null, verdict: 5 }], expected: { count: 1, upstreamCap: 250 } },
  { argv: ["feed", "quick-scan"], path: "/feed/quick-scan", body: [{ quick_scan_id: "scan", sha256: null, verdict: 1 }], expected: { count: 1, upstreamCap: 2500 } },
  { argv: ["system", "version"], path: "/system/version", body: { sandbox: "1", api: "2" }, expected: { result: { sandbox: "1", api: "2" } } },
  { argv: ["system", "environments"], path: "/system/environments", body: [{ environment_id: 120, description: "synthetic", architecture: "x64", analysis_mode: "default" }], expected: { count: 1 } },
  { argv: ["system", "action-scripts"], path: "/system/action-scripts", body: [{ name: "synthetic", description: "Inert" }], expected: { count: 1 } },
  { argv: ["system", "stats"], path: "/system/stats", body: { total_submissions: 20, total_samples: 10 }, expected: { result: { total_submissions: 20, total_samples: 10 } } },
  { argv: ["system", "configuration"], path: "/system/configuration", body: { submit_allow_offline: true, submit_allow_tor: false, enable_quick_scan: true }, expected: { result: { enable_quick_scan: true } } },
  { argv: ["system", "queue-size"], path: "/system/queue-size", body: { value: 4 }, expected: { result: { value: 4 } } },
  { argv: ["system", "total-submissions"], path: "/system/total-submissions", body: { value: 50 }, expected: { result: { value: 50 } } },
])("named CLI binds the documented route: $argv", async ({ argv, path, body, expected }) => {
  const result = await cli(argv, [{ body }]);
  expect(result.code).toBe(0);
  expect(result.output).toMatchObject(expected);
  expect(result.requests).toHaveLength(1);
  expect(result.requests[0]).toMatchObject({ method: "GET", url: `/api/v2${path}` });
});

test.each([
  { named: ["report", "memory", "list", "job"], path: "/report/job/memory-dumps-list", body: [{ filename: "dump.bin", address: "0x100", flags: "rw", file_process_pid: "7" }] },
  { named: ["report", "memory", "list", "job"], path: "/report/job/memory-dumps-list", body: [{ filename: "dump.bin", address: "0x100", flags: "rw", file_process_pid: 1.5 }] },
  { named: ["feed", "detonation"], path: "/feed/detonation", body: [{ report_id: "job", sha256: null, verdict_human: 5 }] },
  { named: ["feed", "quick-scan"], path: "/feed/quick-scan", body: [{ quick_scan_id: "scan", sha256: null, verdict_human: 1 }] },
  { named: ["system", "stats"], path: "/system/stats", body: { total_submissions: 20, total_samples: 10, behaviour_indicators: "unknown" } },
  { named: ["system", "stats"], path: "/system/stats", body: { total_submissions: 20, total_samples: 10, total_yara_rules: "unknown" } },
  { named: ["system", "stats"], path: "/system/stats", body: { total_submissions: 20, total_samples: 10, behaviour_indicators: null } },
  { named: ["system", "stats"], path: "/system/stats", body: { total_submissions: 20, total_samples: 10, total_yara_rules: null } },
  { named: ["system", "stats"], path: "/system/stats", body: { total_submissions: 20, total_samples: 10, behaviour_indicators: 1.5 } },
  { named: ["system", "stats"], path: "/system/stats", body: { total_submissions: 20, total_samples: 10, total_yara_rules: 1.5 } },
].flatMap(({ named, path, body }) => [{ argv: named, body }, { argv: ["api", "get", path], body }]))("default output rejects mistyped optional fields: $argv $body", async ({ argv, body }) => {
  const result = await cli(argv, [{ body }]);
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ error: { code: "MALFORMED_RESPONSE" } });
});

test.each([
  { named: ["report", "memory", "list", "job"], path: "/report/job/memory-dumps-list", body: [{ filename: "dump.bin", address: "0x100", flags: "rw", file_process_pid: null }], expected: { results: [{ file_process_pid: null }] } },
  { named: ["feed", "detonation"], path: "/feed/detonation", body: [{ report_id: "job", sha256: null, verdict_human: "malicious" }, { report_id: "other", sha256: null, verdict_human: null }], expected: { results: [{ verdict_human: "malicious" }, { verdict_human: null }] } },
  { named: ["feed", "quick-scan"], path: "/feed/quick-scan", body: [{ quick_scan_id: "scan", sha256: null, verdict_human: "clean" }, { quick_scan_id: "other", sha256: null, verdict_human: null }], expected: { results: [{ verdict_human: "clean" }, { verdict_human: null }] } },
  { named: ["system", "stats"], path: "/system/stats", body: { total_submissions: 20, total_samples: 10, behaviour_indicators: 0, total_yara_rules: 3 }, expected: { result: { behaviour_indicators: 0, total_yara_rules: 3 } } },
].flatMap(({ named, path, body, expected }) => [{ argv: named, body, expected }, { argv: ["api", "get", path], body, expected }]))("default output accepts documented optional field types: $argv", async ({ argv, body, expected }) => {
  const result = await cli(argv, [{ body }]);
  expect(result.code).toBe(0);
  expect(result.output).toMatchObject(expected);
});

test("abuse feed uses only the page selector and generates its own continuation", async () => {
  const result = await cli(["feed", "abuse", "--page", "2"], [{ body: { number_of_results: 4, number_of_pages: 3, link_to_next_page: "https://untrusted.invalid/?api-key=secret", falcon_mal_query_results: [{ sha256: "a".repeat(64), deleted_at: null }] } }]);
  expect(result.output).toMatchObject({ count: 1, total: 4, complete: false, continuation: { page: 3 }, help: ["Run hybrid-axi feed abuse --page 3"] });
  expect(result.requests[0]).toMatchObject({ url: "/api/v2/abuse-reports/feed?page=2" });
  expect(result.stdout).not.toContain("untrusted");
});

test("abuse feed decodes observed results and preserves pagination", async () => {
  const rows = [{ sha256: "b".repeat(64), deleted_at: "2026-01-01" }];
  const result = await cli(["feed", "abuse"], [{ body: { results: rows, number_of_results: 4, number_of_pages: 2,
    link_to_previous_page: null, link_to_next_page: "https://example.invalid/page/2" } }]);
  expect(result.code).toBe(0);
  expect(result.output).toMatchObject({ results: rows, count: 1, total: 4, complete: false, continuation: { page: 2 } });
});

test.each([
  { body: [], expected: { count: 0, total: 0, available: 0, complete: true, results: [], message: "0 results for report children" } },
  { body: ["first", "second", "third"], expected: { count: 2, total: 3, available: 3, complete: false, results: ["first", "second"], help: ["Run hybrid-axi report children 'job' --limit 3"] } },
])("children counts and local limit describe the returned window: $body", async ({ body, expected }) => {
  const result = await cli(["report", "children", "job", "--limit", "2"], [{ body }]);
  expect(result.output).toMatchObject(expected);
});

test("raw and named report reads share projection, recursive text bounds and redaction", async () => {
  const body = { ...summary, future: { text: "x".repeat(1200), token: "synthetic-token", echo: syntheticKey } };
  for (const argv of [["report", "show", "job"], ["api", "get", "/report/job/summary"]]) {
    const preview = await cli([...argv, "--fields", "future"], [{ body }]);
    expect(preview.output).toMatchObject({ result: { future: { text: expect.stringContaining("1200 chars total"), token: "***redacted***", echo: "***redacted***" } }, truncation: [{ returned: 1000, total: 1200 }] });
    const full = await cli([...argv, "--full"], [{ body }]);
    expect(full.output).toMatchObject({ result: { future: { text: "x".repeat(1200), token: "***redacted***" } } });
    expect(full.stdout).not.toContain(syntheticKey);
  }
});

test("raw read query validation and local collection bounds match named memory reads", async () => {
  const result = await cli(["api", "get", "/report/job/memory-dump/extracted-strings?filename=dump%20one.bin", "--limit", "1"], [{ body: { data: ["one", "two"] } }]);
  expect(result.code).toBe(0);
  expect(result.output).toMatchObject({ count: 1, total: 2, complete: false, results: ["one"] });
  expect(result.requests[0]).toMatchObject({ url: "/api/v2/report/job/memory-dump/extracted-strings?filename=dump+one.bin" });
});

test.each([
  { path: "/key/current", body: keyBody, expected: { result: { auth_level_name: "restricted" } } },
  { path: "/key/submission-quota", body: quotaBody, expected: { result: { detonation: { keyQuota: { quota: { day: 100 } } } } } },
])("raw key reads cannot expose credentials or user details: $path", async ({ path, body, expected }) => {
  const result = await cli(["api", "get", path, "--full"], [{ body }]);
  expect(result.code).toBe(0);
  expect(result.output).toMatchObject(expected);
  expect(result.stdout).not.toContain(syntheticKey);
  expect(result.stdout).not.toContain("synthetic-user");
});

test("reviewed raw hash overview refuses the row limit, which only row collections take", async () => {
  const sha = "a".repeat(64);
  const result = await cli(["api", "get", `/overview/${sha}`, "--limit", "1"], [], { noCredentials: true });
  expect(result.code).toBe(2);
  expect(result.requests).toHaveLength(0);
});

test("reviewed raw Labs overview is a raw result from the Labs root", async () => {
  const sha = "a".repeat(64);
  const result = await cli(["api", "get", `/sample/${sha}/overview`, "--labs", "--fields", "future"], [{ body: { sha256: sha, report_ids: { sandbox_job_ids: ["job"] }, future: "new" } }]);
  expect(result.output).toEqual({ result: { future: "new" } });
  expect(result.requests[0]).toMatchObject({ url: `/api/labs/sample/${sha}/overview` });
});

test.each(["crt", "pcap", "json", "memory-strings", "xml", "html", "pdf", "maec", "stix", "misp", "misp-json", "openioc"])("one %s artifact is published unchanged and private", { timeout: 60_000 }, async (type) => {
  const bytes = Uint8Array.from([0, 1, 128, 255, 10]);
  const paths: Record<string, string> = { crt: "certificate", pcap: "pcap", json: "report/json", "memory-strings": "memory-strings" };
  const result = await cli(["report", "file", "job", "--type", type, "--output", "<dir>/artifact"], [{ bytes, headers: { "vx-filename": "../../ignored" } }], {
    inspect: (directory) => {
      expect(readFileSync(join(directory, "artifact"))).toEqual(Buffer.from(bytes));
      expect(readdirSync(directory)).toEqual(["artifact"]);
      if (process.platform !== "win32") expect(lstatSync(join(directory, "artifact")).mode & 0o777).toBe(0o600);
    },
  });
  expect(result.code).toBe(0);
  expect(result.output).toMatchObject({ id: "job", type, bytes: 5 });
  if (!paths[type]) expect(result.output).toMatchObject({ deprecated: true, warning: expect.stringContaining("deprecated") });
  expect(result.requests).toHaveLength(1);
  expect(result.requests[0]).toMatchObject({ method: "GET", url: `/api/v2/report/job/${paths[type] ?? `file/${type}`}` });
});

test("gzip artifact bytes delivered without content encoding remain compressed", async () => {
  const bytes = gzipSync("synthetic capture");
  const result = await cli(["report", "file", "job", "--type", "pcap", "--output", "<dir>/capture.gz"], [{ bytes }], {
    inspect: (directory) => expect(readFileSync(join(directory, "capture.gz"))).toEqual(bytes),
  });
  expect(result.code).toBe(0);
  expect(result.requests[0]).toMatchObject({ headers: { "accept-encoding": "identity" } });
});

test.each(["crt", "pcap", "json", "memory-strings", "xml", "html", "pdf", "maec", "stix", "misp", "misp-json", "openioc"])("encoded %s delivery cannot publish transformed bytes", async (type) => {
  const result = await cli(["report", "file", "job", "--type", type, "--output", "<dir>/artifact"], [{ text: "synthetic capture", headers: { "content-encoding": "gzip" } }], {
    inspect: (directory) => expect(readdirSync(directory)).toEqual([]),
  });
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ error: { code: "MALFORMED_RESPONSE" } });
  expect(result.requests).toHaveLength(1);
  expect(result.requests[0]).toMatchObject({ headers: { "accept-encoding": "identity" } });
});

test("an artifact destination created during the request is never overwritten", async () => {
  const result = await cli(["report", "file", "job", "--type", "json", "--output", "<dir>/artifact"], [{ text: "inert" }], {
    afterRequest: (directory) => writeFileSync(join(directory, "artifact"), "existing"),
    inspect: (directory) => { expect(readFileSync(join(directory, "artifact"), "utf8")).toBe("existing"); expect(readdirSync(directory)).toEqual(["artifact"]); },
  });
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ error: { code: "OUTPUT_FAILED" } });
});

test.each([
  { status: 403, expected: "PERMISSION_DENIED" }, { status: 500, expected: "UPSTREAM_ERROR" },
])("artifact HTTP $status leaves no file or staging artifact", async ({ status, expected }) => {
  const result = await cli(["report", "file", "job", "--type", "json", "--output", "<dir>/artifact"], [{ status, body: { message: "synthetic failure" } }], {
    inspect: (directory) => expect(readdirSync(directory)).toEqual([]),
  });
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ error: { code: expected } });
});

test("oversized artifact headers fail before publication", async () => {
  const result = await cli(["report", "file", "job", "--type", "json", "--output", "<dir>/artifact"], [{ text: "inert", headers: { "content-length": String(250 * 1024 * 1024 + 1) } }], {
    scripted: true, inspect: (directory) => expect(existsSync(join(directory, "artifact"))).toBe(false),
  });
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ error: { code: "LIMIT_EXCEEDED" } });
});

test("streamed bytes enforce the artifact ceiling even without a content length", async () => {
  const chunk = new Uint8Array(1024 * 1024);
  const result = await cli(["report", "file", "job", "--type", "pcap", "--output", "<dir>/artifact"], [{ text: "inert" }], {
    response: () => new Response(new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(chunk); } })),
    inspect: (directory) => expect(readdirSync(directory)).toEqual([]),
  });
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ error: { code: "LIMIT_EXCEEDED" } });
  expect(result.requests).toHaveLength(1);
});

test("an interrupted artifact response publishes no partial file and is never replayed", async () => {
  const result = await cli(["report", "file", "job", "--type", "pcap", "--output", "<dir>/artifact"], [{ text: "inert" }], {
    response: () => new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array([1, 2])); }, pull(controller) { controller.error(new Error("synthetic stream failure")); } })),
    inspect: (directory) => expect(readdirSync(directory)).toEqual([]),
  });
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ error: { code: "NETWORK_ERROR" } });
  expect(result.requests).toHaveLength(1);
});

test.each([
  { path: "report/job/summary", body: summary, expected: { result: summary }, url: "/api/v2/report/job/summary" },
  { path: "report/job/memory-dump/extracted-strings?filename=dump%20one.bin", body: { data: ["one"] }, expected: { count: 1, results: ["one"] }, url: "/api/v2/report/job/memory-dump/extracted-strings?filename=dump+one.bin" },
  { path: "system/version", body: { sandbox: "1", api: "2" }, expected: { result: { sandbox: "1", api: "2" } }, url: "/api/v2/system/version" },
])("slash-less reviewed api get is normalized before validation: $path", async ({ path, body, expected, url }) => {
  const result = await cli(["api", "get", path], [{ body }]);
  expect(result.code).toBe(0);
  expect(result.output).toMatchObject(expected);
  expect(result.requests).toHaveLength(1);
  expect(result.requests[0]).toMatchObject({ method: "GET", url });
});

test("slash-less reviewed raw Labs overview is a raw result from the Labs root", async () => {
  const sha = "a".repeat(64);
  const result = await cli(["api", "get", `sample/${sha}/overview`, "--labs", "--fields", "future"], [{ body: { sha256: sha, report_ids: { sandbox_job_ids: ["job"] }, future: "new" } }]);
  expect(result.output).toEqual({ result: { future: "new" } });
  expect(result.requests[0]).toMatchObject({ url: `/api/labs/sample/${sha}/overview` });
});

test("prototype-named query parameters reach the vendor exactly as written", async () => {
  const result = await cli(["api", "get", "/system/version?__proto__=ignored"], [{ body: { sandbox: "1" } }]);
  expect(result.code).toBe(0);
  expect(result.requests).toMatchObject([{ method: "GET", url: "/api/v2/system/version?__proto__=ignored" }]);
});

test.each([
  { path: "/system/version?api-key=x", url: "/api/v2/system/version?api-key=x" },
  { path: "system/version?page=1", url: "/api/v2/system/version?page=1" },
  { path: "report/job/memory-dump/hex-dump?filename=a&filename=b", url: "/api/v2/report/job/memory-dump/hex-dump?filename=a&filename=b" },
  { path: `overview/${"a".repeat(64)}/summary`, url: `/api/v2/overview/${"a".repeat(64)}/summary` },
  { path: "future/route?x=1&x=2", url: "/api/v2/future/route?x=1&x=2" },
  { path: "hunting/future --labs", url: "/api/labs/hunting/future" },
])("api get reads any path under the API roots: $path", async ({ path, url }) => {
  const [route, ...extra] = path.split(" ");
  const body = { id: "synthetic", future_field: { nested: [1, "two"] }, api_key: "vendor-held", nested: { client_secret: "vendor-held", echo: syntheticKey } };
  const result = await cli(["api", "get", route!, ...extra], [{ body }]);
  expect(result.code).toBe(0);
  expect(result.requests).toMatchObject([{ method: "GET", url, headers: { "api-key": syntheticKey } }]);
  expect(result.output).toEqual({ result: { id: "synthetic", future_field: { nested: [1, "two"] }, api_key: "***redacted***",
    nested: { client_secret: "***redacted***", echo: "***redacted***" } }, help: [SECRETS_HIDDEN] });
  expect(result.stdout).not.toContain(syntheticKey);
});

test("api get shows unknown fields of a reviewed read without --full", async () => {
  const result = await cli(["api", "get", "report/job/summary"], [{ body: { ...summary, future_field: "new" } }]);
  expect(result.output).toEqual({ result: { ...summary, future_field: "new" } });
});

test.each([
  { status: 403, code: "PERMISSION_DENIED" },
  { status: 401, code: "AUTH_REQUIRED" },
  { status: 404, code: "UPSTREAM_ERROR" },
])("api get passes the vendor's $status refusal on", async ({ status, code }) => {
  const result = await cli(["api", "get", "future/route"], [{ status, body: { message: "denied by vendor" } }]);
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ error: { code, status } });
  expect(result.requests).toHaveLength(1);
});

test("api get refuses a binary body without printing it", async () => {
  const result = await cli(["api", "get", "future/binary"], [{ bytes: new Uint8Array([0x4d, 0x5a, 0x90, 0xff]), headers: { "content-type": "application/octet-stream" } }]);
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ error: { code: "MALFORMED_RESPONSE" } });
  expect(result.stdout).not.toContain("MZ");
});

test.each(["report/job/sample", "report/job/sample/extra", "report/job/file/memory", "report/job/dropped-file/abc", "report/job/dropped-files",
  `overview/${"a".repeat(64)}/sample`, `overview/${"a".repeat(64)}/refresh`, "hunting/matches/recent --labs"])("api get still refuses %s before any request", async (path) => {
  const [route, ...extra] = path.split(" ");
  const result = await cli(["api", "get", route!, ...extra], [], { noCredentials: true });
  expect(result.code).toBe(2);
  expect(result.output).toMatchObject({ code: "VALIDATION_ERROR" });
  expect(result.requests).toHaveLength(0);
});

test("api get reads while HYBRID_AXI_READ_ONLY=1 and refuses --limit on an uncatalogued route", async () => {
  const read = await cli(["api", "get", "future/route"], [{ body: { ok: true } }], { env: { HYBRID_AXI_READ_ONLY: "1" } });
  expect(read).toMatchObject({ code: 0, output: { result: { ok: true } } });
  const limited = await cli(["api", "get", "future/route", "--limit", "2"], [], { noCredentials: true });
  expect(limited).toMatchObject({ code: 2, requests: [] });
});

test("raw list truncation hints preserve profile, configuration and query selectors", async () => {
  const result = await cli(["--config", "<dir>/config.json", "--profile", "example", "api", "get", "/report/job/memory-dump/hex-dump?filename=dump.bin", "--limit", "1"], [{ body: { data: ["one", "two"] } }], {
    before: (directory) => writeFileSync(join(directory, "config.json"), JSON.stringify({ version: 1, profiles: { example: {} } }), { mode: 0o600 }),
  });
  expect(result.code).toBe(0);
  expect(result.output).toMatchObject({ help: [expect.stringMatching(/^Run hybrid-axi api get --config '.+config.json' --profile 'example' '\/report\/job\/memory-dump\/hex-dump\?filename=dump.bin' --limit 2$/)] });
});

const fileProfile = ["--config", "<dir>/config.json", "--profile", "example"];
const writeConfig = (directory: string) => writeFileSync(join(directory, "config.json"), JSON.stringify({ version: 1, profiles: { example: {} } }), { mode: 0o600 });

test.each([
  { verb: "post", argv: ["synthetic/item", "--form", '{"url":"https://example.com/a?b=1&c=2","id":9007199254740991,"tag":["one",1.2e-3,-0,true]}'],
    url: "/api/v2/synthetic/item", body: "url=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1%26c%3D2&id=9007199254740991&tag=one&tag=1.2e-3&tag=-0&tag=true",
    type: "application/x-www-form-urlencoded", status: 201 },
  { verb: "put", argv: ["synthetic/item", "--labs", "--body", '{"id":9007199254740993, "values":[1e400,-0]}'], url: "/api/labs/synthetic/item",
    body: '{"id":9007199254740993, "values":[1e400,-0]}', type: "application/json", status: 200 },
  { verb: "patch", argv: ["/synthetic/item?q=%20&flag&tag=a&tag=%62&name=O'Reilly&next=a?b", "--body", "-1"],
    url: "/api/v2/synthetic/item?q=%20&flag&tag=a&tag=%62&name=O%27Reilly&next=a?b",
    body: "-1", type: "application/json", status: 200 },
  { verb: "delete", argv: ["hunting/yara-rules/rule-one", "--labs"], url: "/api/labs/hunting/yara-rules/rule-one", body: "", type: undefined, status: 204 },
])("api $verb sends the write to the requested path without a write scope, preview or confirmation", async ({ verb, argv, url, body, type, status }) => {
  const responseBody = status === 204 ? null : { id: "synthetic-result" };
  const result = await cli([...fileProfile, "api", verb, ...argv], [status === 204 ? { status } : { status, body: responseBody }], { before: writeConfig });
  expect(result.code).toBe(0);
  expect(result.output).toEqual({ method: verb.toUpperCase(), path: url.split("?")[0], status, result: responseBody });
  expect(result.requests).toHaveLength(1);
  expect(result.requests[0]).toMatchObject({ method: verb.toUpperCase(), url, body, headers: { "api-key": syntheticKey } });
  expect((result.requests[0] as { headers: Record<string, unknown> }).headers["content-type"]).toBe(type);
});

test.each<Reply>([{ status: 204 }, { status: 200, text: "" }, { status: 200, text: "null" }])("api writes report a scripted $status response at the key inspection path as null", async (reply) => {
  const result = await cli([...fileProfile, "api", "delete", "key/current"], [reply], { before: writeConfig });
  expect(result.code).toBe(0);
  expect(result.output).toMatchObject({ status: reply.status, result: null });
  expect(result.requests).toHaveLength(1);
});

test("api write responses are redacted like reads", async () => {
  const result = await cli([...fileProfile, "api", "post", "synthetic/echo"], [{ body: { echoed: syntheticKey } }], { before: writeConfig });
  expect(result.code).toBe(0);
  expect(result.stdout).not.toContain(syntheticKey);
});

test("an api write answered 5xx has an unknown outcome and is never replayed", async () => {
  const result = await cli([...fileProfile, "api", "post", "submit/url", "--form", '{"url":"https://example.com","environment_id":160}'], [{ status: 503, body: { message: "Unavailable" } }], { before: writeConfig });
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ error: { code: "OUTCOME_UNKNOWN", status: 503, operation: "api post" } });
  expect(result.requests).toHaveLength(1);
});

test.each(["1", "true", "TRUE"])("HYBRID_AXI_READ_ONLY=%s refuses an api write before resolving credentials", async (value) => {
  const result = await cli([...fileProfile, "api", "post", "synthetic/item"], [], {
    before: (directory) => writeFileSync(join(directory, "config.json"),
      JSON.stringify({ version: 1, profiles: { example: { apiKey: { file: join(directory, "missing-key") } } } }), { mode: 0o600 }),
    env: { HYBRID_AXI_READ_ONLY: value },
  });
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ error: { code: "WRITES_DISABLED", operation: "api post" } });
  expect(result.requests).toHaveLength(0);
});

test.each(["", "0", "false"])("HYBRID_AXI_READ_ONLY=%j leaves api writes open", async (value) => {
  const result = await cli([...fileProfile, "api", "delete", "hunting/yara-rules/rule-one", "--labs"], [{ status: 204 }], { before: writeConfig, env: { HYBRID_AXI_READ_ONLY: value } });
  expect(result.code).toBe(0);
  expect(result.output).toMatchObject({ status: 204, result: null });
  expect(result.requests).toMatchObject([{ method: "DELETE", url: "/api/labs/hunting/yara-rules/rule-one" }]);
});

test("an environment-only profile in a hosted run cannot send an api write", async () => {
  const result = await cli(["api", "post", "submit/url", "--form", '{"url":"https://example.com"}'], [], { env: { HYBRID_AXI_HOSTED: "1" } });
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ error: { code: "WRITES_DISABLED", operation: "api post" } });
  expect(result.requests).toHaveLength(0);
});

test.each([
  ["api", "post", "https://untrusted.invalid/submit/url"], ["api", "post", "//submit/url"], ["api", "post", "submit/../key/current"],
  ["api", "post", "submit/%75rl"], ["api", "post", "submit\\url"], ["api", "post", "submit/url#fragment"], ["api", "post", "submit/url?a=%zz"],
  ["api", "put"], ["api", "patch", "one", "two"], ["api", "delete", "C:/report/job"],
  ["api", "post", "submit/url", "--body", "{", ], ["api", "post", "submit/url", "--form", "[1]"], ["api", "post", "submit/url", "--form", '{"a":{"b":1}}'],
  ["api", "post", "submit/url", "--body", "{}", "--form", "{}"], ["api", "post", "submit/url", "--execute"], ["api", "post", "submit/url", "--confirm", "x"],
  ["api", "post", "submit/url", "--header", "x"], ["api", "post", "submit/url", "--fields", "id"],
  ...['{"id":9007199254740993}', '{"id":1e400}', '{"ids":[-9007199254740993]}', '{"ids":[-1e400]}']
    .map((form) => ["api", "post", "synthetic/item", "--form", form]),
])("invalid api write input fails before credential resolution: %j", async (...argv) => {
  const result = await cli(argv, [], { noCredentials: true });
  expect(result.code).toBe(2);
  expect(result.output).toMatchObject({ code: "VALIDATION_ERROR" });
  expect(result.requests).toHaveLength(0);
});

test.each([
  ["report", "show", "job", "extra"], ["report", "state", "../escape"], ["report", "memory", "strings", "job"],
  ["report", "file", "job", "--type", "json", "--output", "<dir>/artifact", "--execute"],
  ["report", "file", "job", "--type", "unknown", "--output", "<dir>/artifact"],
  ["report", "file", "job", "--type", "json", "--type", "xml", "--output", "<dir>/artifact"],
  ["report", "file", "job", "--type", "json"], ["report", "file", "job", "--type", "json", "--output", "-"],
  ["feed", "latest", "--limit", "0"], ["feed", "latest", "--page", "2"], ["system", "version", "--full", "--fields", "api"],
  ...["https://untrusted.invalid/system/version", "//system/version", "/report/job/file/json", "/report/job/file/bin", "/report/job/sample", "/report/job/memory-strings", "/report/job/pcap", "/report/job/dropped-files-v2", "/report/job/dropped-file-raw/hash", "/overview/hash/refresh", "/system/../version", "/system/%76ersion", "/report/job/memory-dump/hex-dump?filename=%zz"].map((path) => ["api", "get", path]),
  ...["https://untrusted.invalid/system/version", "report/job/file/json", "report/job/file/bin", "report/job/sample", "report/job/memory-strings", "report/job/pcap", "report/job/dropped-files-v2", "report/job/dropped-file-raw/hash", "overview/hash/refresh", "system/../version", "../system/version", "./system/version", "system/./version", "system//version", "system/%76ersion", "system\\version", "system/version#fragment", "report/job/memory-dump/hex-dump?filename=%zz"].map((path) => ["api", "get", path]),
  ["api", "get", "/hunting/matches/recent", "--labs"], ["api", "get", "/system/version", "--headers", "x"],
])("invalid or sensitive input fails before credential resolution: %j", async (...argv) => {
  const result = await cli(argv, [], { noCredentials: true });
  expect(result.code).toBe(2);
  expect(result.requests).toHaveLength(0);
});

test.each([
  ["report", "show", "job"], ["report", "state", "job"],
  ["report", "file", "job"], ["report", "memory", "list", "job"],
  ["feed", "latest"], ["system", "version"], ["api", "get", "/system/version"],
])("inline rejected credentials never appear in diagnostics: %j", async (...argv) => {
  const result = await cli([...argv, `--api-key=${syntheticKey}`], [], { noCredentials: true });
  expect(result.code).toBe(2);
  expect(result.output).toMatchObject({ error: expect.stringContaining("Unknown or duplicate flag: --api-key") });
  expect(result.stdout).not.toContain(syntheticKey);
  expect(result.requests).toHaveLength(0);
});

test.each(["existing", "symlink"])("artifact %s destinations send nothing", async (kind) => {
  const result = await cli(["report", "file", "job", "--type", "json", "--output", "<dir>/artifact"], [], {
    before: (directory) => kind === "existing" ? writeFileSync(join(directory, "artifact"), "keep") : symlinkSync(join(directory, "absent"), join(directory, "artifact")),
  });
  expect(result.code).toBe(2);
  expect(result.requests).toHaveLength(0);
});

test.each([{ status: 403, body: { message: "Denied" }, expected: "PERMISSION_DENIED" }, { body: {}, expected: "MALFORMED_RESPONSE" }])("summary denial and malformed data remain failures: $expected", async ({ expected, ...reply }) => {
  const result = await cli(["report", "show", "job"], [reply]);
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ error: { code: expected } });
});

test("container 410 points to children without inventing a report summary", async () => {
  const result = await cli(["report", "show", "job"], [{ status: 410, body: { message: "Container", related_id: ["child"] } }]);
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ error: { status: 410 }, help: ["Run hybrid-axi report children job"] });
});

test("HTML login responses render bounded diagnostics on stdout without the body", async () => {
  const result = await cli(["report", "show", "job"], [{ text: `<html>synthetic-login ${syntheticKey}</html>`,
    headers: { "content-type": "text/html; charset=utf-8" } }]);
  expect(result.code).toBe(1);
  expect(result.output).toMatchObject({ error: { code: "MALFORMED_RESPONSE", status: 200, contentType: "text/html",
    shape: [{ path: "$", type: "undefined" }], shapeTruncated: false } });
  expect(result.stdout).not.toMatch(/synthetic-login|synthetic-secret|<html>/);
});

// Every spelling of a refused route reaches the same canonical form.
test.each(["overview/" + "a".repeat(64) + "/REFRESH", "hunting/matches/RECENT --labs", "report/job/SAMPLE", "report/job/FILE/memory",
  "report/job/DROPPED-FILES-V2", "Report/job/Sample/extra", "report/job/Dropped-File/abc", "report/job/sample --labs",
  "report/job/dropped-files-v2 --labs", "report/job/sample/", "report//sample", "report/job/%53ample",
  "report/job/sample;v=1", "report/job/sample;", "report/job/file;x=1/memory", "overview/" + "a".repeat(64) + "/refresh;v=1", "hunting/matches/recent;v=1 --labs",
  "report/job/dropped-files-v2;v=1", "report/job/dropped-file;v=1/abc", "key/current;v=1"])("api get refuses the spelling %s before any request", async (path) => {
  const [route, ...extra] = path.split(" ");
  const result = await cli(["api", "get", route!, ...extra], [], { noCredentials: true });
  expect(result.code).toBe(2);
  expect(result.output).toMatchObject({ code: "VALIDATION_ERROR" });
  expect(result.requests).toHaveLength(0);
});

test("api get sends a reviewed read in the caller's spelling", async () => {
  const result = await cli(["api", "get", "System/Version"], [{ body: { sandbox: "1" } }]);
  expect(result.code).toBe(0);
  expect(result.requests).toMatchObject([{ method: "GET", url: "/api/v2/System/Version" }]);
});

const leaked = { webhook_secret: "vendor-webhook", api_token: "vendor-api-token", session_token: "vendor-session", passphrase: "vendor-pass" };
const sha = "a".repeat(64);
test.each([
  { path: `overview/${sha}`, extra: [] as string[], body: { sha256: sha, reports: ["job"], future_field: "new", ...leaked } },
  { path: `sample/${sha}/overview`, extra: ["--labs"], body: { sha256: sha, report_ids: { sandbox_job_ids: ["job"] }, future_field: "new", ...leaked } },
  { path: `search/hash?hash=${sha}`, extra: [] as string[], body: { sha256s: [sha], reports: [{ id: "job" }], future_field: "new", ...leaked } },
  { path: "search/query/job/results", extra: ["--labs"], body: { id: "job", query_status: "done", future_field: "new", ...leaked } },
])("api get redacts credential fields of reviewed read $path and keeps unknown fields", async ({ path, extra, body }) => {
  for (const full of [[], ["--full"]]) {
    const result = await cli(["api", "get", path, ...extra, ...full], [{ body }]);
    expect(result.code, result.stdout).toBe(0);
    for (const value of Object.values(leaked)) expect(result.stdout).not.toContain(value);
    expect(result.stdout).toContain("future_field");
  }
});

test("api get redacts vendor credential field names and keeps ordinary fields", async () => {
  const body = { id: "synthetic", status: "active", description: "ordinary", cert_expiry: "2027-01-01", key: "ordinary-key-field",
    cookie: "vendor-cookie", webhook_url: "https://hooks.invalid/x", jaas: "vendor-jaas", hmac_key: "vendor-hmac",
    signing_key: "vendor-signing", bearer: "vendor-bearer", jwt: "vendor-jwt", client_cert: "vendor-cert", pem: "vendor-pem",
    notes: "-----BEGIN CERTIFICATE-----\nvendor\n-----END CERTIFICATE-----",
    oauth: { client_id: "vendor-client", client_secret: "vendor-secret" }, owner: { client_id: "ordinary-client", name: "team", token_count: 5 } };
  const result = await cli(["api", "get", "future/connectors"], [{ body }]);
  expect(result.output).toEqual({ result: { id: "synthetic", status: "active", description: "ordinary", cert_expiry: "2027-01-01", key: "ordinary-key-field",
    cookie: "***redacted***", webhook_url: "***redacted***", jaas: "***redacted***", hmac_key: "***redacted***",
    signing_key: "***redacted***", bearer: "***redacted***", jwt: "***redacted***", client_cert: "***redacted***", pem: "***redacted***",
    notes: "***redacted***", oauth: { client_id: "***redacted***", client_secret: "***redacted***" }, owner: { client_id: "ordinary-client", name: "team", token_count: 5 } },
    help: [SECRETS_HIDDEN] });
});

test.each(["key/current", "KEY/Current", "key/current?x=1", "key/current --labs", "key/current.", "key/current,", "key/current/suffix"])("api get redacts the bare key field of %s", async (path) => {
  const result = await cli(["api", "get", ...path.split(" "), "--full"], [{ body: { ...keyBody, key: "vendor-bare-key" } }]);
  expect(result.code, result.stdout).toBe(0);
  expect(result.stdout).not.toContain("vendor-bare-key");
  expect(result.stdout).not.toContain(syntheticKey);
});
