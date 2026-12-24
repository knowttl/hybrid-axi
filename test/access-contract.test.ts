import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decode } from "@toon-format/toon";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { main } from "../src/cli.js";
import { mutationOperations, transportBindings } from "../src/catalogue.js";
import { constructTransport, type OperationBinding } from "../src/transport-core.js";
import { constructWriteCoordinator, type MutationOperation } from "../src/writes-core.js";
import { SECRETS_HIDDEN } from "../src/redact.js";
import { fakeHttpsHybrid, syntheticKey, type Reply } from "./support/fake-hybrid.js";

// Synthetic responses only. Routes come from the pinned specs: POST /submit/url,
// GET /report/{id}/sample and the raw api get of any path under /api/v2.
let directory: string;
let config: string;
let env: NodeJS.ProcessEnv;
const profile = (extra: Record<string, unknown> = {}) => ({ apiKey: { env: "SYNTHETIC_KEY" }, ...extra });
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "hybrid-access-"));
  config = join(directory, "config.json");
  env = { SYNTHETIC_KEY: syntheticKey, XDG_STATE_HOME: join(directory, "state") };
  writeFileSync(config, JSON.stringify({ version: 1, profiles: {
    open: profile(),
    all: profile({ writes: { allowWrites: true } }),
    off: profile({ writes: { allowWrites: false } }),
    listed: profile({ writes: { operations: ["submitUrl", "api-write"] } }),
    empty: profile({ writes: { allowWrites: true, operations: [] } }),
    noDownloads: profile({ allowDownloads: false }),
    shown: profile({ showSecrets: true }),
  } }), { mode: 0o600 });
});
afterEach(() => { vi.useRealTimers(); rmSync(directory, { recursive: true, force: true }); });

// A hosted run refuses a writes setting without both fields, as release 0.1.x did, so hosted cases read the same profiles in that shape.
function hostedConfig(): string {
  const parsed = JSON.parse(readFileSync(config, "utf8")) as { profiles: Record<string, { writes?: { allowWrites?: boolean; operations?: string[] }; allowDownloads?: boolean }> };
  for (const entry of Object.values(parsed.profiles)) {
    delete entry.allowDownloads;
    if (entry.writes) entry.writes = { allowWrites: entry.writes.allowWrites ?? false, operations: entry.writes.operations ?? [] };
  }
  const path = join(directory, "hosted.json");
  writeFileSync(path, JSON.stringify(parsed), { mode: 0o600 });
  return path;
}

async function cli(argv: string[], replies: Reply[] = [], extra: NodeJS.ProcessEnv = {}, name?: string, configPath?: string) {
  const selected = configPath ?? (name !== undefined && extra.HYBRID_AXI_HOSTED ? hostedConfig() : config);
  const upstream = await fakeHttpsHybrid(replies);
  let stdout = "";
  const previous = process.exitCode;
  const credentials = { env: { ...env, ...extra }, home: directory };
  try {
    process.exitCode = 0;
    await main([...argv, ...name === undefined ? [] : ["--config", selected, "--profile", name]], {
      credentials, stdout: { write: (chunk) => { stdout += chunk; } },
      createTransport: (credential) => constructTransport({ credential }, { bindings: transportBindings, fetch: upstream.fetch }),
      createWriteCoordinator: (options) => constructWriteCoordinator(options ?? {}, { credentials, operations: mutationOperations, bindings: transportBindings, fetch: upstream.fetch }),
    });
    return { code: process.exitCode, stdout, body: decode(stdout) as Record<string, any>, requests: upstream.requests };
  } finally { process.exitCode = previous; await upstream.close(); }
}
const submit = ["submit", "url", "--url", "https://example.com/sample", "--environment-id", "160"];
const apiPost = ["api", "post", "submit/url", "--form", '{"url":"https://example.com/sample","environment_id":160}'];
const environment = { HYBRID_AXI_API_KEY: syntheticKey };

test.each([
  ["a file profile with no setting", "open", {}],
  ["allowWrites true without a list", "all", {}],
  ["a list that names the operation", "listed", {}],
  ["an environment profile", undefined, environment],
] as const)("%s previews a named write without sending it", async (_name, name, extra) => {
  const result = await cli(submit, [], extra, name);
  expect(result.code, result.stdout).toBe(0);
  expect(result.body).toMatchObject({ kind: "dry-run", preview: { operation: "submitUrl", confirm: expect.any(String) } });
  expect(result.requests).toHaveLength(0);
});

test.each([
  ["allowWrites false", "off", {}, "WRITES_DISABLED", /allowWrites is false/],
  ["an empty list", "empty", {}, "OPERATION_NOT_WRITABLE", /Add .*submitUrl/],
  ["HYBRID_AXI_READ_ONLY", "open", { HYBRID_AXI_READ_ONLY: "1" }, "WRITES_DISABLED", undefined],
  ["a hosted file profile without writes", "open", { HYBRID_AXI_HOSTED: "1" }, "WRITES_DISABLED", undefined],
  ["a hosted file profile without a list", "all", { HYBRID_AXI_HOSTED: "1" }, "OPERATION_NOT_WRITABLE", undefined],
  ["a hosted environment profile", undefined, { ...environment, HYBRID_AXI_HOSTED: "1" }, "WRITES_DISABLED", undefined],
] as const)("%s refuses a named write before any request", async (_name, name, extra, code, hint) => {
  const result = await cli(submit, [], extra, name);
  expect(result.code).toBe(1);
  expect(result.body).toMatchObject({ error: { code } });
  if (hint) expect(result.stdout).toMatch(hint);
  expect(result.requests).toHaveLength(0);
});

test.each([
  ["a file profile with no setting", "open", {}],
  ["a list naming api-write", "listed", {}],
  ["an environment profile", undefined, environment],
  ["a hosted file profile without writes, as before", "off", { HYBRID_AXI_HOSTED: "1" }],
] as const)("%s sends an api write once", async (_name, name, extra) => {
  const result = await cli(apiPost, [{ status: 201, body: { job_id: "synthetic-job" } }], extra, name);
  expect(result.code, result.stdout).toBe(0);
  expect(result.requests).toMatchObject([{ method: "POST", url: "/api/v2/submit/url" }]);
});

test.each([
  ["allowWrites false", "off", {}, /allowWrites is false/],
  ["a list without api-write", "empty", {}, /Add .*api-write/],
  ["a hosted environment profile", undefined, { ...environment, HYBRID_AXI_HOSTED: "1" }, /Environment profiles cannot send API writes/],
] as const)("%s refuses an api write before any request", async (_name, name, extra, hint) => {
  const result = await cli(apiPost, [], extra, name);
  expect(result.code).toBe(1);
  expect(result.stdout).toMatch(hint);
  expect(result.requests).toHaveLength(0);
});

const download = () => ["report", "file", "job", "--type", "bin", "--output", join(directory, "artifact.gz")];
test.each([
  ["a profile without settings", "open", {}],
  ["allowWrites false", "off", {}],
  ["an environment profile", undefined, environment],
] as const)("%s previews a guarded download, which only reads", async (_name, name, extra) => {
  const result = await cli(download(), [], extra, name);
  expect(result.code, result.stdout).toBe(0);
  expect(result.body).toMatchObject({ kind: "dry-run", preview: { operation: "report-download-bin" } });
});

test.each([
  ["allowDownloads false", "noDownloads", {}, "DOWNLOADS_DISABLED"],
  ["HYBRID_AXI_READ_ONLY", "open", { HYBRID_AXI_READ_ONLY: "true" }, "WRITES_DISABLED"],
  ["a hosted profile without the operation", "listed", { HYBRID_AXI_HOSTED: "1" }, "WRITES_DISABLED"],
] as const)("%s refuses a guarded download before any request", async (_name, name, extra, code) => {
  const result = await cli(download(), [], extra, name);
  expect(result.body).toMatchObject({ error: { code } });
  expect(result.requests).toHaveLength(0);
});

test("an existing release profile keeps its meaning in a hosted run", async () => {
  writeFileSync(config, JSON.stringify({ version: 1, profiles: { released: profile({ writes: { allowWrites: false, operations: [] } }) } }), { mode: 0o600 });
  const hosted = { HYBRID_AXI_HOSTED: "1" };
  expect((await cli(submit, [], hosted, "released")).body).toMatchObject({ error: { code: "WRITES_DISABLED" } });
  expect((await cli(download(), [], hosted, "released")).body).toMatchObject({ error: { code: "WRITES_DISABLED" } });
  expect((await cli(apiPost, [{ status: 201, body: {} }], hosted, "released")).code).toBe(0);
  expect((await cli(["auth", "status"], [], hosted, "released")).body).toMatchObject({ readOnly: true });
});

const vendor = { id: "synthetic", password: "synthetic-vendor-password", token: 4242424242, secret: true, private_key: { pem: "synthetic-vendor-key" },
  client_secret: ["synthetic-vendor-secret"], access_key: "", sas_token: null, note: "plain", echo: syntheticKey, api_key: "synthetic-vendor-api-key" };
const shownValues = ["synthetic-vendor-password", "4242424242", "synthetic-vendor-key", "synthetic-vendor-secret", "synthetic-vendor-api-key"];
const get = ["api", "get", "future/connectors"];
// A hosted run reads only reviewed routes.
const hostedGet = ["api", "get", "report/synthetic-job/summary", "--full"];
const hostedVendor = { ...vendor, job_id: "synthetic-job", state: "SUCCESS", verdict: null };

test("vendor secrets of every type are hidden by default and the output says once how to show them", async () => {
  const result = await cli(get, [{ body: vendor }], {}, "open");
  expect(result.code, result.stdout).toBe(0);
  for (const value of shownValues) expect(result.stdout).not.toContain(value);
  expect(result.body.result).toMatchObject({ password: "***redacted***", token: "***redacted***", secret: "***redacted***",
    private_key: "***redacted***", client_secret: "***redacted***", access_key: "***redacted***", sas_token: "***redacted***", note: "plain" });
  expect(result.body.help).toEqual([SECRETS_HIDDEN]);
  expect(result.stdout).not.toContain(syntheticKey);
});

test.each([
  ["a file profile with showSecrets true", "shown", {}],
  ["an environment profile with HYBRID_AXI_SHOW_SECRETS", undefined, { ...environment, HYBRID_AXI_SHOW_SECRETS: "true" }],
] as const)("%s shows vendor secrets but never the API key", async (_name, name, extra) => {
  const result = await cli(get, [{ body: vendor }], extra, name);
  expect(result.code, result.stdout).toBe(0);
  for (const value of shownValues) expect(result.stdout).toContain(value);
  expect(result.stdout).not.toContain(syntheticKey);
  expect(result.stdout).not.toContain(SECRETS_HIDDEN);
});

test("the key/current fields stay hidden with showSecrets on", async () => {
  const result = await cli(["api", "get", "key/current."], [{ body: { key: "synthetic-bare-key", auth_level_name: "default" } }], {}, "shown");
  expect(result.stdout).not.toContain("synthetic-bare-key");
});

test("a read without a secret has no notice, and a hosted run hides by default", async () => {
  const plain = await cli(get, [{ body: { id: "synthetic", note: "plain" } }], {}, "open");
  expect(plain.body).toEqual({ result: { id: "synthetic", note: "plain" } });
  const hosted = await cli(hostedGet, [{ body: hostedVendor }], { HYBRID_AXI_HOSTED: "1" }, "open");
  for (const value of shownValues) expect(hosted.stdout).not.toContain(value);
});

test("a write preview keeps hiding secrets with showSecrets on", async () => {
  const result = await cli([...submit, "--document-password", "synthetic-document-password"], [], {}, "shown");
  expect(result.code, result.stdout).toBe(0);
  expect(result.stdout).not.toContain("synthetic-document-password");
});

test("base64 and base64url forms of the API key are redacted inside longer text", async () => {
  const forms = [0, 1, 2].flatMap((offset) => {
    const encoded = Buffer.concat([Buffer.alloc(offset, 120), Buffer.from(syntheticKey)]).toString("base64");
    return [encoded, encoded.replaceAll("+", "-").replaceAll("/", "_")];
  });
  const result = await cli(get, [{ body: { notes: forms.map((form) => `x${form}y`) } }], {}, "shown");
  const core = Buffer.from(syntheticKey).toString("base64").slice(2, -2);
  expect(result.stdout).not.toContain(core);
  expect(result.stdout).not.toContain(core.replaceAll("+", "-").replaceAll("/", "_"));
});

const binding: OperationBinding = { method: "POST", path: "/api/labs/synthetic/{id}", effect: "write",
  body: z.strictObject({ active: z.boolean() }), decoder: z.looseObject({ id: z.string() }) };
const definition: MutationOperation = {
  input: z.strictObject({ id: z.string().min(1), active: z.boolean() }),
  prepare(input) {
    const { id, ...body } = input as { id: string; active: boolean };
    return { target: { ruleId: id }, request: { pathParams: { id }, body } };
  },
  effect: "Change the synthetic rule", readBackHelp: ["Read back the synthetic rule"],
};
test.each([
  ["a write", binding, "The write was not sent"],
  ["a guarded download", { method: "GET", path: "/api/v2/report/{id}/file/bin", effect: "write", download: true }, "The download was not sent"],
] as const)("%s stopped before its request reaches the network is journaled and reported as not sent", async (name, sent, unsent) => {
  const operation: MutationOperation = name === "a write" ? definition
    : { ...definition, prepare: (input) => ({ target: { reportId: (input as { id: string }).id }, request: { pathParams: { id: (input as { id: string }).id } } }) };
  vi.useFakeTimers({ toFake: ["performance", "Date"] });
  const fake = await fakeHttpsHybrid([]);
  try {
    const writes = constructWriteCoordinator({ config, profile: "open", approval: () => { vi.advanceTimersByTime(21_000); return true; } }, {
      operations: { "synthetic-write": operation }, bindings: { "synthetic-write": sent as OperationBinding }, credentials: { env, home: directory }, fetch: fake.fetch });
    const input = { id: "synthetic-rule", active: true };
    const { preview } = await writes.run("synthetic-write", input);
    const error = await writes.run("synthetic-write", input, { execute: true, confirm: preview.confirm }).then(() => undefined, (failure: unknown) => failure);
    expect(error).toMatchObject({ error: { code: "DEADLINE_EXCEEDED", message: expect.stringMatching(new RegExp(`\\. ${unsent}$`)) } });
    expect(fake.requests).toHaveLength(0);
    const records = readFileSync(join(directory, "state", "hybrid-axi", "writes.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(records.map((record) => record.result ?? record.kind)).toEqual(["intent", "NOT_SENT"]);
  } finally { await fake.close(); }
});

test("a hosted run without showSecrets prints what release 0.1.x printed, without a notice", async () => {
  const hosted = await cli(hostedGet, [{ body: hostedVendor }], { HYBRID_AXI_HOSTED: "1" }, "open");
  expect(hosted.body.result).toMatchObject({ password: "***redacted***", note: "plain" });
  expect(hosted.stdout).not.toContain(SECRETS_HIDDEN.slice(0, 40));
  const environmentProfile = await cli(hostedGet, [{ body: hostedVendor }], { ...environment, HYBRID_AXI_HOSTED: "1" });
  expect(environmentProfile.stdout).not.toContain(SECRETS_HIDDEN.slice(0, 40));
});

test("a hosted run hides without a notice for showSecrets false and shows for true", async () => {
  writeFileSync(config, JSON.stringify({ version: 1, profiles: { hidden: profile({ showSecrets: false }), shown: profile({ showSecrets: true }) } }), { mode: 0o600 });
  const hidden = await cli(hostedGet, [{ body: hostedVendor }], { HYBRID_AXI_HOSTED: "1" }, "hidden");
  expect(hidden.body.result).toMatchObject({ password: "***redacted***", note: "plain" });
  expect(hidden.stdout).not.toContain(SECRETS_HIDDEN.slice(0, 40));
  const shown = await cli(hostedGet, [{ body: hostedVendor }], { HYBRID_AXI_HOSTED: "1" }, "shown");
  for (const value of shownValues) expect(shown.stdout).toContain(value);
});

test("the notice follows the printed output, not a field that selection or the row limit dropped", async () => {
  const selected = await cli([...get, "--fields", "id,note"], [{ body: vendor }], {}, "open");
  expect(selected.body).toEqual({ result: { id: "synthetic", note: "plain" } });
  const jwt = "eyJhbGciOiJub25lIn0.eyJzdWIiOiJzeW50aGV0aWMifQ.c2lnbmF0dXJl";
  const dropped = await cli([...get, "--fields", "id"], [{ body: { id: "synthetic", note: `token ${jwt}` } }], {}, "open");
  expect(dropped.body).toEqual({ result: { id: "synthetic" } });
});

test("truncation never cuts a hidden marker and never prints the internal placeholder", async () => {
  const jwt = "eyJhbGciOiJub25lIn0.eyJzdWIiOiJzeW50aGV0aWMifQ.c2lnbmF0dXJl";
  for (const offset of [985, 990, 995, 999]) {
    const result = await cli(get, [{ body: { id: "synthetic", note: `${"x".repeat(offset)} ${jwt} ${"y".repeat(2000)}` } }], {}, "open");
    const note = String(result.body.result.note);
    expect(note).not.toMatch(/\*\*\*redact(?!ed\*\*\*)|\uE000|\uE001/u);
    expect(note).not.toContain("eyJ");
    expect(result.stdout).not.toMatch(/[\uE000\uE001]/u);
  }
});

test("a write preview hides the caller's secrets with showSecrets on and adds no notice", async () => {
  const result = await cli([...submit, "--document-password", "synthetic-document-password"], [], {}, "shown");
  expect(result.stdout).not.toContain("synthetic-document-password");
  expect(result.stdout).not.toContain(SECRETS_HIDDEN.slice(0, 40));
});

test("the API key split over two stream chunks is still redacted", async () => {
  const text = JSON.stringify({ note: `before ${syntheticKey} after` });
  const middle = text.indexOf(syntheticKey) + 5;
  const result = await cli(get, [{ chunks: [text.slice(0, middle), text.slice(middle)] }], {}, "shown");
  expect(result.code, result.stdout).toBe(0);
  expect(result.stdout).not.toContain(syntheticKey);
  expect(result.body.result.note).toBe("before ***redacted*** after");
});

test.each([
  ["a byte order mark", `\uFEFF${JSON.stringify({ password: "synthetic-vendor-password" })}`, true],
  ["one JSON value per line", `${JSON.stringify({ id: 1 })}\n${JSON.stringify({ password: "synthetic-vendor-password" })}\n`, false],
  ["text that only starts like JSON", '{"password":"synthetic-vendor-password", oops', false],
] as const)("a raw read answer with %s never prints the secret", async (_name, text, parsed) => {
  const result = await cli(get, [{ text }], {}, "open");
  expect(result.stdout).not.toContain("synthetic-vendor-password");
  if (parsed) expect(result.body).toMatchObject({ result: { password: "***redacted***" } });
  else expect(result.body).toMatchObject({ error: { code: "MALFORMED_RESPONSE" } });
});

test("a raw write body with credential fields is sent outside hosted runs", async () => {
  const result = await cli(["api", "post", "submit/url", "--body", '{"url":"https://example.com/sample","document_password":"synthetic-document-password"}'],
    [{ body: { id: "synthetic" } }], {}, "open");
  expect(result.code, result.stdout).toBe(0);
  expect(result.requests).toHaveLength(1);
});

test.each([
  "overview/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef/refresh.",
  "overview/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef/refresh,",
  "overview/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef/refresh.json",
  "overview/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef/REFRESH",
])("a refused raw route stays refused when spelled %s", async (path) => {
  const result = await cli(["api", "get", path], [], {}, "open");
  expect(result.code).not.toBe(0);
  expect(result.stdout).toMatch(/refresh starts a new analysis/);
  expect(result.requests).toHaveLength(0);
});

test("the path normalizer collapses zero-padded numbers and refuses segments of only dots or commas", async () => {
  const { canonicalApiPath } = await import("../src/reports.js");
  expect(canonicalApiPath("/api/v2/Feed/007.json,")).toBe("/api/v2/feed/7");
  expect(() => canonicalApiPath("/api/v2/key/...")).toThrow();
});

const sha = "a".repeat(64);
const writeCommands = (dir: string): string[][] => {
  writeFileSync(join(dir, "sample.bin"), "synthetic");
  writeFileSync(join(dir, "rule.json"), JSON.stringify({ identifier: "synthetic-rule", threat_categories: ["trojan"], rule: "rule synthetic { condition: false }" }));
  return [
    ["submitFile", "submit", "file", "--file", join(dir, "sample.bin"), "--environment-id", "160"],
    ["submitUrl", ...submit],
    ["submitDroppedFile", "submit", "dropped-file", "--id", `${sha}:160`, "--file-hash", "b".repeat(64)],
    ["convertQuickScan", "quick-scan", "submit", "synthetic-scan", "--environment-id", "160"],
    ["yaraCreate", "hunting", "yara", "create", "--body-file", join(dir, "rule.json")],
    ["yaraUpdate", "hunting", "yara", "update", "rule-1", "--body-file", join(dir, "rule.json")],
    ["yaraDelete", "hunting", "yara", "delete", "rule-1"],
    ["huntingMatches", "hunting", "matches"],
    ["report-download-bin", "report", "file", "job", "--type", "bin", "--output", join(dir, "out-bin")],
    ["report-download-dropped-files", "report", "file", "job", "--type", "dropped-files", "--output", join(dir, "out-dropped")],
    ["report-download-memory", "report", "file", `${sha}:120`, "--type", "memory", "--output", join(dir, "out-memory")],
    ["hash-download-bin", "hash", "file", sha, "--output", join(dir, "out-hash")],
  ];
};
// Release 0.1.x printed exactly these refusals, with an empty help list.
test.each([
  ["an empty list", "empty", "OPERATION_NOT_WRITABLE", "Operation is outside the configured write scope"],
  ["allowWrites false", "off", "WRITES_DISABLED", "Writes are disabled for the selected profile"],
] as const)("a hosted run with %s refuses every named write and guarded download exactly as release 0.1.x did", async (_name, name, code, message) => {
  for (const [operation, ...argv] of writeCommands(directory)) {
    const result = await cli(argv, [], { HYBRID_AXI_HOSTED: "1" }, name);
    expect(result.code, operation).toBe(1);
    expect(result.body, operation).toEqual({ error: { code, message, operation }, help: [] });
    expect(result.requests).toHaveLength(0);
  }
});

test("an empty HYBRID_AXI_SHOW_SECRETS counts as unset in a hosted run", async () => {
  const unset = await cli(hostedGet, [{ body: hostedVendor }], { ...environment, HYBRID_AXI_HOSTED: "1" });
  const empty = await cli(hostedGet, [{ body: hostedVendor }], { ...environment, HYBRID_AXI_HOSTED: "1", HYBRID_AXI_SHOW_SECRETS: "" });
  expect(empty.stdout).toBe(unset.stdout);
  expect(empty.stdout).not.toContain(SECRETS_HIDDEN.slice(0, 40));
});

const outcomeConfig = () => writeFileSync(config, JSON.stringify({ version: 1, profiles: {
  open: profile(), listed: profile({ writes: { allowWrites: true, operations: ["synthetic-write"] } }) } }), { mode: 0o600 });
async function syntheticWrite(reply: Reply | Reply[], name: string, extra: NodeJS.ProcessEnv = {}, failReread = false, withCurrent = false) {
  outcomeConfig();
  const fake = await fakeHttpsHybrid(Array.isArray(reply) ? reply : [reply]);
  let calls = 0;
  const fetch: typeof globalThis.fetch = (url, init) => calls++ === 2 && failReread ? Promise.reject(new TypeError("fetch failed")) : fake.fetch(url, init);
  const read: OperationBinding = { method: "GET", path: "/api/labs/synthetic/{id}", effect: "read", decoder: z.looseObject({ id: z.string() }) };
  const operation: MutationOperation = withCurrent ? { ...definition, current: async (transport, input) => ({
    state: (await transport.request("synthetic-read", { pathParams: { id: (input as { id: string }).id } })).body }) } : definition;
  try {
    const writes = constructWriteCoordinator({ config, profile: name }, { operations: { "synthetic-write": operation },
      bindings: { "synthetic-write": binding, "synthetic-read": read }, credentials: { env: { ...env, ...extra }, home: directory }, fetch });
    const input = { id: "synthetic-rule", active: true };
    const { preview } = await writes.run("synthetic-write", input);
    const error = await writes.run("synthetic-write", input, { execute: true, confirm: preview.confirm }).then(() => undefined, (failure: unknown) => failure);
    const records = readFileSync(join(directory, "state", "hybrid-axi", "writes.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    return { error: (error as { error: Record<string, unknown> }).error, records };
  } finally { await fake.close(); }
}

test.each([
  ["outside a hosted run", "open", {}],
  ["in a hosted run", "listed", { HYBRID_AXI_HOSTED: "1" }],
] as const)("a write answered 5xx %s has an unknown outcome with its status kept", async (_name, name, extra) => {
  const { error, records } = await syntheticWrite({ status: 503, body: { message: "Unavailable" } }, name, extra);
  expect(error).toMatchObject({ code: "OUTCOME_UNKNOWN", status: 503, auditId: expect.any(String) });
  expect(records.at(-1)).toMatchObject({ kind: "outcome", result: "OUTCOME_UNKNOWN", status: 503 });
});

test.each([
  ["outside a hosted run", "open", {}, 403, "PERMISSION_DENIED", ". Hybrid Analysis said: Synthetic denial for ***redacted***"],
  ["in a hosted run", "listed", { HYBRID_AXI_HOSTED: "1" }, 401, "AUTH_REQUIRED", ""],
] as const)("a write refused with 401 or 403 %s says nothing changed, with the redacted reason outside hosted runs", async (_name, name, extra, status, code, reason) => {
  const { error, records } = await syntheticWrite({ status, body: { message: `Synthetic denial for ${syntheticKey}` } }, name, extra);
  expect(error).toMatchObject({ code, status });
  expect(error.message).toBe(`The write was refused and nothing changed${reason}`);
  expect(records.at(-1)).toMatchObject({ result: "FAILED", status });
});

test("a failed re-read before sending is reported as not sent, like the journal", async () => {
  const { error, records } = await syntheticWrite([{ body: { id: "synthetic-rule" } }, { body: { id: "synthetic-rule" } }], "open", {}, true, true);
  expect(error).toMatchObject({ code: "NOT_SENT", message: "Reading the target again before sending failed with NETWORK_ERROR. The write was not sent" });
  expect(records.map((record) => record.result ?? record.kind)).toEqual(["intent", "NOT_SENT"]);
});

test("the path normalizer removes every trailing .json, dot and comma in linear time", async () => {
  const { canonicalApiPath } = await import("../src/reports.js");
  expect(canonicalApiPath("/api/v2/overview/x/refresh.json.json")).toBe("/api/v2/overview/x/refresh");
  expect(canonicalApiPath("/api/v2/overview/x/refresh.json,.json.")).toBe("/api/v2/overview/x/refresh");
  const started = performance.now();
  canonicalApiPath(`/api/v2/a${".json".repeat(200_000)}`);
  canonicalApiPath(`/api/v2/a${".".repeat(1_000_000)}x`);
  expect(performance.now() - started).toBeLessThan(1000);
  const result = await cli(["api", "get", `overview/${sha}/refresh.json.json`], [], {}, "open");
  expect(result.stdout).toMatch(/refresh starts a new analysis/);
  expect(result.requests).toHaveLength(0);
});

test.each([
  ["outside a hosted run, user fields stay and a foreign api_key is a hidden vendor secret", "open", {}, true],
  ["with showSecrets on, a foreign api_key is shown", "shown", {}, false],
] as const)("%s", async (_name, name, extra, hidden) => {
  const body = { process_list: [{ user: "synthetic-analyst", name: "synthetic.exe" }], api_key: "synthetic-foreign-api-key" };
  const result = await cli(get, [{ body }], extra, name);
  expect(result.body.result.process_list).toEqual([{ user: "synthetic-analyst", name: "synthetic.exe" }]);
  expect(result.body.result.api_key).toBe(hidden ? "***redacted***" : "synthetic-foreign-api-key");
  expect(result.stdout.includes(SECRETS_HIDDEN)).toBe(hidden);
});

test("a hosted run without showSecrets still drops user and api_key fields, as release 0.1.x did", async () => {
  const body = { job_id: "synthetic-job", state: "SUCCESS", verdict: null, process_list: [{ user: "synthetic-analyst", name: "synthetic.exe" }], api_key: "synthetic-foreign-api-key" };
  const result = await cli(hostedGet, [{ body }], { HYBRID_AXI_HOSTED: "1" }, "open");
  expect(result.body.result).toEqual({ job_id: "synthetic-job", state: "SUCCESS", verdict: null, process_list: [{ name: "synthetic.exe" }] });
});

test.each([
  ["api", "get", "key/current/suffix"],
  ["api", "get", "api/v2/key/current"],
  ["api", "post", "key/current"],
  ["api", "post", "api/v2/key/current"],
])("the key route hides its key fields and user with showSecrets on: %s %s %s", async (...argv) => {
  const body = { key: "synthetic-new-key", api_key: "synthetic-new-key", user: { email: "synthetic@example.invalid" }, auth_level_name: "default" };
  const result = await cli(argv, [{ body }], {}, "shown");
  expect(result.code, result.stdout).toBe(0);
  expect(result.stdout).not.toContain("synthetic-new-key");
  expect(result.stdout).not.toContain("synthetic@example.invalid");
});

test.each([
  ["hides a vendor secret and says so", "open", false],
  ["shows a vendor secret with showSecrets on", "shown", true],
] as const)("an executed write result %s, and the caller's input stays hidden", async (_name, name, shown) => {
  const argv = [...submit, "--document-password", "synthetic-document-password"];
  const { body: dry } = await cli(argv, [], {}, name);
  const answer = { job_id: "synthetic-job", submission_id: null, environment_id: 160, sha256: null, password: "synthetic-result-password" };
  const result = await cli([...argv, "--execute", "--confirm", dry.preview.confirm], [{ body: answer }], {}, name);
  expect(result.code, result.stdout).toBe(0);
  expect(result.stdout.includes("synthetic-result-password")).toBe(shown);
  expect(result.stdout.includes(SECRETS_HIDDEN)).toBe(!shown);
  expect(result.stdout).not.toContain("synthetic-document-password");
});

test("an api write result follows the secrets switch", async () => {
  const answer = { id: "synthetic", password: "synthetic-result-password" };
  const hidden = await cli(apiPost, [{ body: answer }], {}, "open");
  expect(hidden.stdout).not.toContain("synthetic-result-password");
  expect(hidden.stdout).toContain(SECRETS_HIDDEN);
  const shown = await cli(apiPost, [{ body: answer }], {}, "shown");
  expect(shown.stdout).toContain("synthetic-result-password");
});

test("readOnly is true for a list that names only api-write, because no named write can be sent", async () => {
  writeFileSync(config, JSON.stringify({ version: 1, profiles: { api: profile({ writes: { operations: ["api-write"] } }) } }), { mode: 0o600 });
  const result = await cli(["auth", "status"], [], {}, "api");
  expect(result.body).toMatchObject({ readOnly: true });
});

test("cut counts a hidden marker by its printed length", async () => {
  const { cut, HIDDEN_TEXT, printedLength, REDACTED } = await import("../src/redact.js");
  const text = `${HIDDEN_TEXT}x`.repeat(50);
  const kept = cut(text, 10 * (REDACTED.length + 1));
  expect(printedLength(kept)).toBe(10 * (REDACTED.length + 1));
  expect(cut(`ab${HIDDEN_TEXT}`, 5)).toBe("ab");
});

test.each([
  ["a raw write --body", ["api", "post", "submit/url", "--body", '{"url":"https://example.com/sample","document_password":"synthetic-caller-password"}']],
  ["a raw write --form", ["api", "post", "submit/url", "--form", '{"url":"https://example.com/sample","client_secret":"synthetic-caller-password"}']],
] as const)("the caller's secret input in %s stays hidden in a credential-named field of the answer, with or without showSecrets", async (_name, argv) => {
  const answer = { id: "synthetic", echo: "synthetic-caller-password", password: "synthetic-caller-password", note: "sent synthetic-caller-password" };
  for (const name of ["open", "shown"]) {
    const result = await cli([...argv], [{ body: answer }], {}, name);
    expect(result.code, result.stdout).toBe(0);
    expect(result.body.result).toEqual({ ...answer, password: "***redacted***" });
    expect(result.stdout).not.toContain(SECRETS_HIDDEN);
  }
  const hosted = await cli([...argv], [{ body: answer }], { HYBRID_AXI_HOSTED: "1" }, "listed");
  expect(hosted.stdout, "a hosted run without showSecrets prints as release 0.1.x did").toContain("synthetic-caller-password");
});

test("an echoed caller password shorter than 8 characters is not tracked, so it does not blank the output", async () => {
  const argv = ["api", "post", "submit/url", "--body", '{"url":"https://example.com/sample","document_password":"a"}'];
  const result = await cli(argv, [{ body: { id: "synthetic", note: "a sample" } }], {}, "open");
  expect(result.code, result.stdout).toBe(0);
  expect(result.stdout).toContain("a sample");
});

test("an executed submission hides the echoed --document-password with showSecrets on", async () => {
  const argv = [...submit, "--document-password", "synthetic-document-password"];
  const { body: dry } = await cli(argv, [], {}, "shown");
  const answer = { job_id: "synthetic-job", submission_id: null, environment_id: 160, sha256: null, document_password: "synthetic-document-password" };
  const result = await cli([...argv, "--execute", "--confirm", dry.preview.confirm], [{ body: answer }], {}, "shown");
  expect(result.code, result.stdout).toBe(0);
  expect(result.stdout).not.toContain("synthetic-document-password");
  expect(result.stdout).not.toContain(SECRETS_HIDDEN);
});

test("setup prints a template without writes, and a hosted run prints the release 0.1.x template", async () => {
  const open = await cli(["setup"]);
  expect(open.body.template.profiles.example.writes).toBeUndefined();
  const hosted = await cli(["setup"], [], { HYBRID_AXI_HOSTED: "1" });
  expect(hosted.body.template.profiles.example.writes).toEqual({ allowWrites: false, operations: [] });
});

// A realistic report for an archive submitted with its password. Only the echo under a credential
// field is hidden, so a verdict stays readable, and field names stay as they are.
const archiveReport = (secret: string) => ({
  job_id: "synthetic-job", verdict: "malicious", threat_score: 100, environment_description: "Windows 10 64 bit",
  submit_name: "invoice.zip", type: "Zip archive data", password: secret, archive_password_used: true, tag: secret,
  extracted_files: [{ name: "dropper.exe", file_path: "C:\\Users\\analyst\\AppData\\Local\\Temp\\infected\\dropper.exe",
    av_label: "Trojan.Infected", verdict: "infected", description: "Archive opened with the password infected" }],
  urls: ["https://example.com/infected/stage2.bin", "http://example.com/password/reset"],
  signatures: [{ name: "Contains a password protected archive", description: "The archive needs a password to open" }],
});

test.each(["infected", "infected1", "password"])("the caller's archive password %s is hidden only in its own field of a realistic answer", async (secret) => {
  const argv = ["api", "post", "submit/file", "--form", JSON.stringify({ environment_id: 160, document_password: secret })];
  const answer = archiveReport(secret);
  for (const name of ["open", "shown"]) {
    const result = await cli(argv, [{ body: answer }], {}, name);
    expect(result.code, result.stdout).toBe(0);
    expect(result.body.result).toEqual({ ...answer, password: "***redacted***" });
    expect(result.stdout).not.toContain(SECRETS_HIDDEN.slice(0, 40));
  }
});

test.each([
  ["infected", "Archive password infected is wrong; infected1 and Infected stay", "Archive password ***redacted*** is wrong; infected1 and Infected stay"],
  ["infected1", "Archive password infected1 is wrong; infected stays", "Archive password ***redacted*** is wrong; infected stays"],
  ["password", "Wrong password for C:\\password\\a.zip, see passwords", "Wrong ***redacted*** for C:\\***redacted***\\a.zip, see passwords"],
])("the vendor's error for the write with password %s hides it as a whole word", async (secret, message, shown) => {
  const raw = await cli(["api", "post", "submit/file", "--form", JSON.stringify({ environment_id: 160, document_password: secret })],
    [{ status: 400, body: { message } }], {}, "open");
  expect(raw.body.error).toMatchObject({ code: "UPSTREAM_ERROR", message: shown });
  const named = [...submit, "--document-password", secret];
  const { body: dry } = await cli(named, [], {}, "open");
  const result = await cli([...named, "--execute", "--confirm", dry.preview.confirm], [{ status: 400, body: { message } }], {}, "open");
  expect(result.body.error).toMatchObject({ code: "UPSTREAM_ERROR", message: shown });
});

test.each([
  ["an exact placeholder", { id: "synthetic", password: "***redacted***", note: "plain" }],
  ["the API key under a secret field", { id: "synthetic", token: syntheticKey, api_key: syntheticKey }],
  ["the API key as an AccountKey", { id: "synthetic", storage: `DefaultEndpointsProtocol=https;AccountName=synthetic;AccountKey=${syntheticKey};EndpointSuffix=example.invalid` }],
  ["the API key as a sig", { id: "synthetic", link: `https://example.invalid/blob?sv=2024&sig=${syntheticKey}&se=1` }],
  ["a placeholder as a sig", { id: "synthetic", link: "https://example.invalid/blob?sig=***redacted***" }],
])("a read whose only hidden value is %s adds no notice", async (_name, body) => {
  const result = await cli(get, [{ body }], {}, "open");
  expect(result.code, result.stdout).toBe(0);
  expect(result.stdout).not.toContain(syntheticKey);
  expect(result.stdout).not.toContain(SECRETS_HIDDEN.slice(0, 40));
  const vendor = await cli(get, [{ body: { ...body, sas: "https://example.invalid/blob?sig=synthetic-vendor-sig" } }], {}, "open");
  expect(vendor.stdout).toContain(SECRETS_HIDDEN);
});

test("the caller's own secret echoed under a credential field adds no notice, even a short one", async () => {
  for (const secret of ["synthetic-caller-password", "abc"]) {
    const argv = ["api", "post", "submit/url", "--body", JSON.stringify({ url: "https://example.com/sample", document_password: secret })];
    const result = await cli(argv, [{ body: { id: "synthetic", password: secret, document_password: secret } }], {}, "open");
    expect(result.body.result).toEqual({ id: "synthetic", password: "***redacted***", document_password: "***redacted***" });
    expect(result.stdout).not.toContain(SECRETS_HIDDEN.slice(0, 40));
  }
});

// Release 0.1.x printed these descriptions, and a hosted run keeps its rules.
const hostedHelp = {
  setup: "Show a read-only config template and SecretRef setup guidance without writing files",
  "report file": "Save one artifact unchanged to a new private file, bounded at 250 MiB; bin, dropped-files and memory require write scope, --execute and exact --confirm.",
  "api get": "Reviewed JSON GET only: same decoders, redaction, fields and bounds as named reads; rejects binary, mixed-effect, consuming, refresh and unbound routes",
  ...Object.fromEntries(["post", "put", "patch", "delete"].map((verb) => [`api ${verb}`, `Send one ${verb.toUpperCase()} to any path under /api/v2, or /api/labs with --labs, as freely as a read: no profile allowlist, preview, --confirm or journal; refused only by the explicit read-only setting or an environment-only profile; never replayed`])),
} as Record<string, string>;

test("a hosted run prints the help text of release 0.1.x, and other runs the current text", async () => {
  const top = await cli(["--help"], [], { HYBRID_AXI_HOSTED: "1" });
  const current = await cli(["--help"]);
  for (const [command, text] of Object.entries(hostedHelp)) {
    expect(String(top.body.commands[command]), command).toContain(text);
    expect(String(current.body.commands[command]), command).not.toContain(text);
    const leaf = await cli([...command.split(" "), "--help"], [], { HYBRID_AXI_HOSTED: "1" });
    expect(String(leaf.body.description ?? leaf.body.help?.description), command).toContain(text);
  }
  const invalid = await cli(["--help"], [], { HYBRID_AXI_HOSTED: "maybe" });
  expect(invalid.body.commands).toEqual(current.body.commands);
});

test("a hosted run refuses a writes setting without both fields, as release 0.1.x did", async () => {
  for (const writes of [{ allowWrites: true }, { operations: ["submitUrl"] }, {}]) {
    writeFileSync(config, JSON.stringify({ version: 1, profiles: { partial: profile({ writes }) } }), { mode: 0o600 });
    const hosted = await cli(["auth", "status", "--config", config, "--profile", "partial"], [], { HYBRID_AXI_HOSTED: "1" });
    expect(hosted.body, JSON.stringify(writes)).toMatchObject({ code: "CONFIG_INVALID" });
    const open = await cli(["auth", "status"], [], {}, "partial");
    expect(open.body, JSON.stringify(writes)).toMatchObject({ profile: "partial" });
  }
});

test.each(["HYBRID_AXI_HOSTED", "HYBRID_AXI_READ_ONLY", "HYBRID_AXI_SHOW_SECRETS"])("an invalid %s stops local commands, and help and version still answer", async (name) => {
  // Only home, bare or named, and auth status keep their local status shape, as release 0.1.x printed it.
  const local = [["auth", "status"], ["home"], ["home", "--offline"], ["--profile", "open"], ["--profile", "open", "home"],
    ["--config", config, "--profile", "open", "auth", "status"], ["--profile=open", "--offline"]];
  const named = [["config", "path"], ["profile", "list"], ["setup"], ["doctor"], ["--profile", "open", "config", "path"],
    ["--config", config, "--profile", "open", "setup"], ["--profile", "open", "doctor"], ["--profile=open", "config", "path"], ["--profile=open", "--config", config, "config", "path"], [`--config=${config}`, "--profile", "open", "setup"]];
  for (const [argv, body] of [...local.map((argv) => [argv, { error: "Invalid local configuration", code: "CONFIG_INVALID" }] as const),
    ...named.map((argv) => [argv, { error: `${name} must be 1, true, 0 or false`, code: "CONFIG_INVALID" }] as const)]) {
    const result = await cli(argv, [], { [name]: "maybe" });
    expect(result.code, argv.join(" ")).toBe(1);
    expect(result.body, argv.join(" ")).toMatchObject(body);
  }
  // The packaged binary answers -v, -V and --version before this entry point, see packaged-cli.test.ts.
  for (const argv of [["--help"], ["setup", "--help"]]) {
    const result = await cli(argv, [], { [name]: "maybe" });
    expect(result.code, argv.join(" ")).toBe(0);
  }
});

test("an own-key route hides its fields with the plain placeholder, so the output equals showSecrets and has no notice", async () => {
  const body = { key: syntheticKey, api_key: syntheticKey, token: "synthetic-vendor-token", user: { email: "synthetic@example.invalid" },
    note: "-----BEGIN PRIVATE KEY-----", full: "-----BEGIN PRIVATE KEY-----abc-----END PRIVATE KEY-----",
    inside: "before -----BEGIN PRIVATE KEY-----abc-----END PRIVATE KEY----- after", auth_level_name: "default" };
  const routes = [["api", "get", "key/current"], ["api", "get", "key/current/extra"], ["api", "get", "/api/v2/key/current"], ["api", "post", "key/current"]];
  for (const [argv, level] of routes.flatMap((route) => ["default", body.full, body.inside].map((name) => [route, name] as const))) {
    const answer = { ...body, auth_level_name: level };
    const hidden = await cli(argv, [{ body: answer }], {}, "open");
    const shown = await cli(argv, [{ body: answer }], {}, "shown");
    expect(hidden.code, hidden.stdout).toBe(0);
    expect(hidden.stdout, argv.join(" ")).not.toContain(SECRETS_HIDDEN.slice(0, 40));
    expect(hidden.stdout, argv.join(" ")).toBe(shown.stdout);
    expect(hidden.stdout).not.toContain("synthetic-vendor-token");
  }
});

test("a hosted run refuses allowDownloads as release 0.1.x did, and other runs accept it", async () => {
  writeFileSync(config, JSON.stringify({ version: 1, profiles: { downloads: profile({ allowDownloads: false }) } }), { mode: 0o600 });
  const hosted = await cli(["auth", "status", "--config", config, "--profile", "downloads"], [], { HYBRID_AXI_HOSTED: "1" });
  expect(hosted.body).toMatchObject({ code: "CONFIG_INVALID" });
  const open = await cli(["auth", "status", "--config", config, "--profile", "downloads"]);
  expect(open.body).toMatchObject({ profile: "downloads" });
});

test("a secret field that holds the API key twice adds the notice, because showSecrets prints it differently", async () => {
  const body = { id: "synthetic", password: `${syntheticKey}-${syntheticKey}` };
  const hidden = await cli(get, [{ body }], {}, "open");
  expect(hidden.body.result.password).toBe("***redacted***");
  expect(hidden.stdout).toContain(SECRETS_HIDDEN);
  const shown = await cli(get, [{ body }], {}, "shown");
  expect(shown.body.result.password).toBe("***redacted***-***redacted***");
});

test("a caller secret that is a word of the placeholder leaves the placeholder intact in the vendor's error", async () => {
  const argv = ["api", "post", "submit/url", "--body", JSON.stringify({ url: "https://example.com/sample", document_password: "redacted" })];
  const result = await cli(argv, [{ status: 400, body: { message: `Key ${syntheticKey} refused, redacted archive` } }], {}, "open");
  expect(result.body.error).toMatchObject({ code: "UPSTREAM_ERROR", message: "Key ***redacted*** refused, ***redacted*** archive" });
});

test("the submission descriptions no longer say a write policy is required, and a hosted run keeps that text", async () => {
  for (const command of ["submit file", "submit url", "quick-scan submit"]) {
    const current = await cli([...command.split(" "), "--help"]);
    expect(String(current.body.description ?? current.body.help?.description), command).not.toContain("write policy");
    const hosted = await cli([...command.split(" "), "--help"], [], { HYBRID_AXI_HOSTED: "1" });
    expect(String(hosted.body.description ?? hosted.body.help?.description), command).toContain("requires write policy");
  }
});
