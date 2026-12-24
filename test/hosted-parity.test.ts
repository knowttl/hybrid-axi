import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decode } from "@toon-format/toon";
import { afterEach, beforeEach, expect, test } from "vitest";
import { main } from "../src/cli.js";
import { mutationOperations, transportBindings } from "../src/catalogue.js";
import { SecretRedactor } from "../src/redact.js";
import { constructTransport } from "../src/transport-core.js";
import { constructWriteCoordinator } from "../src/writes-core.js";
import { SecretRedactor as FirstRedactor } from "./fixtures/released/redact-0.1.6.js";
import { SecretRedactor as SecondRedactor } from "./fixtures/released/redact-0.2.0.js";
import { fakeHttpsHybrid, quotaBody, syntheticKey, type Reply } from "./support/fake-hybrid.js";

// A hosted run keeps the access and the hiding of release 0.1.6. The frozen redactors are that release's and 0.2.0's own source.
let directory: string;
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), "hybrid-hosted-")); });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

const operations = [...Object.keys(mutationOperations), "api-write"];
async function cli(argv: string[], replies: Reply[], options: { hosted?: boolean; key?: string; profile?: Record<string, unknown>; env?: Record<string, string> } = {}) {
  const config = join(directory, "config.json");
  writeFileSync(config, JSON.stringify({ version: 1, profiles: { example: { apiKey: { env: "SYNTHETIC_KEY" }, writes: { allowWrites: true, operations }, ...options.profile } } }), { mode: 0o600 });
  const env = { SYNTHETIC_KEY: options.key ?? syntheticKey, HYBRID_AXI_CONFIG: config, XDG_STATE_HOME: join(directory, "state"), ...(options.hosted === false ? {} : { HYBRID_AXI_HOSTED: "1" }), ...options.env };
  const credentials = { env, home: directory };
  const upstream = await fakeHttpsHybrid(replies);
  let stdout = "";
  const previous = process.exitCode;
  try {
    process.exitCode = 0;
    await main(argv, { credentials, stdout: { write: (chunk) => { stdout += chunk; } },
      createTransport: (credential) => constructTransport({ credential }, { bindings: transportBindings, fetch: upstream.fetch }),
      createWriteCoordinator: (selected) => constructWriteCoordinator(selected ?? {}, { credentials, operations: mutationOperations, bindings: transportBindings, fetch: upstream.fetch }) });
    return { code: process.exitCode, stdout, body: decode(stdout) as Record<string, any>, sent: upstream.requests.map((request) => `${request.method} ${request.url}`) };
  } finally { process.exitCode = previous; await upstream.close(); }
}

const sha = "a".repeat(64);
const summary = { job_id: "synthetic-job", state: "SUCCESS", verdict: "malicious", threat_score: 9, note: "more" };

test.each([
  ["future/connectors", [], /not a reviewed JSON read/], ["report/job", []], ["hunting/yara-rules", ["--labs"]], ["REPORT/job/summary", []], ["report/job/summary/", []], ["report/job/summary.", []],
  ["quick-scan/state", []], ["report/job;x/summary", []], [`overview/${sha}?x=1`, [], /Query does not match/], ["feed/latest?page=1", [], /Query does not match/],
  ["abuse-reports/feed?page=1&page=2", [], /Duplicate API query/], ["overview/not-a-hash", [], /Invalid API path identifier/],
] as [string, string[], RegExp?][])("a hosted api get of %s is refused before any request, also with showSecrets on", async (path, flags, reason = /not a reviewed|Invalid API path/) => {
  for (const profile of [{}, { showSecrets: true }]) {
    const hosted = await cli(["api", "get", path, ...flags], [], { profile });
    expect(hosted).toMatchObject({ code: 2, body: { code: "VALIDATION_ERROR" }, sent: [] });
    expect(hosted.body.error).toMatch(reason);
    expect(hosted.body.help).toContain("hybrid-axi api get report/<id>/summary");
    expect(hosted.stdout).not.toContain("overview/<sha256>/summary");
  }
  expect((await cli(["api", "get", path.replace(/[/;].?$|;x/, ""), ...flags], [{ body: {} }], { hosted: false })).sent).toHaveLength(1);
});

test("a hosted api get prints a reviewed route as its named command does", async () => {
  const raw = await cli(["api", "get", "report/job/summary"], [{ body: summary }]);
  expect(raw.body).toEqual((await cli(["report", "show", "job"], [{ body: summary }])).body);
  expect(raw.body.result).not.toHaveProperty("note");
  const overview = { sha256: sha, verdict: "malicious", threat_score: 9, reports: ["one", "two"], webhook_url: "https://hook.example.invalid/x" };
  const search = await cli(["api", "get", `overview/${sha}`, "--limit", "1", "--full"], [{ body: overview }]);
  expect(search.body.overview.reports).toEqual(["one"]);
  expect(search.body.truncation).toEqual([{ path: "overview.reports", returned: 1, total: 2 }]);
  expect(search.body.overview.webhook_url).toBe("***redacted***");
  const shown = await cli(["api", "get", `overview/${sha}`, "--full"], [{ body: overview }], { profile: { showSecrets: true } });
  expect(shown.body.overview.webhook_url).toBe(overview.webhook_url);
});

test.each(["search/terms/", "report/job;x", "future/..."])("a hosted raw write sends %s as written, and other runs refuse it", async (path) => {
  for (const profile of [{}, { showSecrets: true }]) {
    expect(await cli(["api", "post", path], [{ body: { id: "synthetic", key: "bare" } }], { profile })).toMatchObject({ code: 0, sent: [`POST /api/v2/${path}`] });
  }
  expect(await cli(["api", "post", path], [], { hosted: false })).toMatchObject({ code: 2, sent: [] });
});

test.each(["a//b", "../bff", "a/./b", "%2e%2e/x", "a#b"])("a hosted raw write still refuses the path %s", async (path) => {
  expect(await cli(["api", "delete", path], [])).toMatchObject({ code: 2, sent: [] });
});

const yara = ["hunting", "yara", "create", "--body-file", "rule.json"];
async function executed(replies: Reply[], options: Parameters<typeof cli>[2] = {}) {
  const rule = join(directory, "rule.json");
  writeFileSync(rule, JSON.stringify({ identifier: "synthetic-rule", threat_categories: ["trojan"], rule: "rule synthetic { condition: false }" }));
  const argv = [...yara.slice(0, -1), rule];
  const { body } = await cli(argv, [], options);
  return cli([...argv, "--execute", "--confirm", body.preview.confirm], replies, options);
}
test.each([401, 403])("a write refused with %i shows vendor text only outside a hosted run or with a showSecrets setting", async (status) => {
  const refusal = { status, body: { message: "Synthetic vendor reason" } };
  for (const send of [executed, (replies: Reply[], options?: Parameters<typeof cli>[2]) => cli(["api", "post", "x"], replies, options)]) {
    expect((await send([refusal])).body.error.message).toBe("The write was refused and nothing changed");
    for (const options of [{ hosted: false }, { profile: { showSecrets: true } }]) {
      expect((await send([refusal], options)).body.error.message).toBe("The write was refused and nothing changed. Hybrid Analysis said: Synthetic vendor reason");
    }
  }
});

// The settings that do not show secrets. An explicit off must not hide less than no setting.
const environment = { HYBRID_AXI_API_KEY: syntheticKey };
const notShowing: [string, NonNullable<Parameters<typeof cli>[2]>][] = [
  ["a file profile without a setting", {}],
  ["a file profile with showSecrets false", { profile: { showSecrets: false } }],
  ["an environment profile without a setting", { env: environment }],
  ...["false", "0"].map((value): [string, object] => [`an environment profile with HYBRID_AXI_SHOW_SECRETS=${value}`, { env: { ...environment, HYBRID_AXI_SHOW_SECRETS: value } }]),
];
test.each(notShowing)("a hosted run with %s hides what release 0.1.6 hid, without a notice", async (_name, options) => {
  const body = { ...summary, user: "synthetic-user", api_key: "synthetic-other", password: "synthetic-password", note: `${syntheticKey}eyJhbGci.${inside(syntheticKey, "tail")}.VISIBLE` };
  const { stdout, body: printed } = await cli(["report", "show", "job", "--full"], [{ body }], options);
  expect(printed.result).toEqual({ ...summary, password: "***redacted***", note: "***redacted******redacted***" });
  expect(stdout).not.toContain("showSecrets");
  const failed = await cli(["report", "show", "job"], [{ status: 400, body: { message: body.note } }], options);
  expect(failed.stdout).not.toContain("VISIBLE");
});

test.each(notShowing.slice(0, 2))("a hosted write with %s leaves out vendor text of a refusal and hides a token in its preview", async (_name, options) => {
  const refusal = { status: 403, body: { message: "Synthetic vendor reason" } };
  for (const result of [await cli(["api", "post", "x"], [refusal], options), await executed([refusal], options)]) {
    expect(result.body.error.message).toBe("The write was refused and nothing changed");
  }
  const rule = join(directory, "rule.json");
  writeFileSync(rule, JSON.stringify({ identifier: "synthetic-rule", threat_categories: ["trojan"], rule: `${syntheticKey}eyJhbGci.${inside(syntheticKey, "tail")}.VISIBLE` }));
  const { stdout, body } = await cli([...yara.slice(0, -1), rule], [], options);
  expect(body.preview.proposed.body.identifier).toBe("synthetic-rule");
  expect(stdout).not.toContain("VISIBLE");
});

test("a hosted quota and home drop user and api_key fields", async () => {
  const replies = (): Reply[] => [{ body: { auth_level_name: "default" } }, { body: { ...quotaBody, user: "synthetic-user", api_key: "synthetic-other" }, headers: { "api-limits": '{"user":"synthetic-user"}' } }, { body: [] }];
  for (const argv of [["quota"], ["home"]]) expect((await cli(argv, replies())).stdout).not.toMatch(/synthetic-user|api_key/);
  expect((await cli(["quota"], replies(), { hosted: false })).stdout).toContain("synthetic-user");
});

test("a hosted partial result searches its errors again after their line breaks became spaces", async () => {
  const message = "-----BEGIN\nPRIVATE KEY-----synthetic-material-----END PRIVATE KEY-----";
  const result = await cli(["report", "batch", "one", "two", "--limit", "2"], [{ status: 400, body: { message } }, { body: summary }]);
  expect(result.body.results[0].error.message).toBe("***redacted***");
});

const inside = (key: string, tail: string) => Buffer.from(`${key}${tail}`).toString("base64url");
test.each([
  ["a JWT right behind the key", (key: string) => `${key}eyJhbGci.VISIBLE.VISIBLE`],
  ["a JWT that starts again inside a dotted run", () => "eyJa.eyJb.--.VISIBLE eyJc.VISIBLE.VISIBLE"],
  ["a private key whose text ends in a JWT", () => "-----BEGIN PRIVATE KEY-----VISIBLE eyJa.b.c-----END PRIVATE KEY-----"],
  ["a private key right behind AccountKey", () => "AccountKey=-----BEGIN PRIVATE KEY-----VISIBLE\nVISIBLE-----END PRIVATE KEY-----"],
  ["base64 of the key inside a JWT", (key: string) => `eyJhbGci.${inside(key, "tail")}.VISIBLE`],
] as const)("a hosted run hides %s in an answer, an error, a partial result and a failed write", async (name, text) => {
  const key = "a-a";
  const note = text(key);
  const reference = new FirstRedactor();
  reference.add(key);
  const allowed = (String(reference.payload(note)).match(/VISIBLE/g) ?? []).length;
  const count = (stdout: string) => (stdout.match(/VISIBLE/g) ?? []).length;
  expect(allowed, name).toBe(0);
  for (const result of [
    await cli(["report", "show", "job", "--full"], [{ body: { ...summary, note } }], { key }),
    await cli(["report", "show", "job"], [{ status: 400, body: { message: note } }], { key }),
    await cli(["report", "batch", "one", "--limit", "1"], [{ status: 400, body: { message: note } }], { key }),
    await executed([{ status: 400, body: { message: note } }], { key }),
  ]) expect(count(result.stdout), result.stdout).toBe(allowed);
});

test("a hosted run hides a token in a field name, also behind the length cut of an error", async () => {
  const name = `${syntheticKey.repeat(6)}eyJa.VISIBLE.VISIBLE`;
  const failed = await cli(["report", "show", "job"], [{ status: 400, body: { message: "Synthetic", validation_errors: { [name]: "note" } } }]);
  expect(failed.body.error.validation_errors).toEqual({ ["***redacted***".repeat(7)]: "note" });
  expect((await cli(["report", "show", "job", "--full"], [{ body: { ...summary, [name]: "note" } }])).stdout).not.toContain("VISIBLE");
});

test("a private key whose text ends in a JWT is hidden outside hosted runs too", async () => {
  const note = "-----BEGIN PRIVATE KEY-----VISIBLE eyJa.b.c-----END PRIVATE KEY-----";
  expect((await cli(["report", "show", "job", "--full"], [{ body: { ...summary, note } }], { hosted: false })).body.result.note).toBe("***redacted***");
});

// Text pieces that carry a unique mark, so a mark in the output is a place that was not hidden.
function sample(seed: number) {
  let state = seed;
  const random = (limit: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor(state / 4294967296 * limit); };
  const pick = <T,>(values: readonly T[]): T => values[random(values.length)]!;
  const keys = Array.from({ length: 1 + random(3) }, () => pick(["synthetic-own-key", 'k/ey"wi\\th?x&y', "a-a-a", "a-a", "s3", "sig-key&tail", "AccountK", "password", "0123456789ab"]));
  let marks = 0;
  const mark = () => `Z${(46656 + marks++).toString(36).slice(-3)}q`;
  const pieces = [mark, mark, mark, () => pick(keys), () => JSON.stringify(pick(keys)).slice(1, -1), () => encodeURIComponent(pick(keys)), () => encodeURIComponent(pick(keys)).toLowerCase(),
    () => Buffer.from(pick(keys)).toString("base64"), () => `eyJ${mark()}.${inside(pick(keys), mark())}.${mark()}`, () => `eyJ${mark()}.${mark()}.${mark()}`, () => pick(["-----BEGIN PRIVATE KEY-----",
      "-----END PRIVATE KEY-----", "-----BEGIN RSA PRIVATE KEY-----", "-----BEGIN\nPRIVATE KEY-----", "AccountKey=", "?sig=", "&sig=", "eyJa.eyJb.--.", "eyJ", "Bearer ", "Basic ", "https://user:", "@host/", "***redacted***"]),
    () => pick([".", "&", "#", ";", " ", "\n", "\r\n", '"', "\\", ",", "-", "_", "/", "\t"])];
  const text = () => Array.from({ length: 2 + random(12) }, () => pick(pieces)()).join("");
  const names = ["password", "documentPassword", "document-password", "accessKey", "client_secret", "Authorization", "AccountKey", "sasToken", "api_key", "apiKey", "user", "key", "note", "data", "certificate"];
  const value = (depth = 0): unknown => {
    const kind = random(depth > 2 ? 4 : 8);
    if (kind < 3) return text();
    if (kind === 3) return pick([null, true, 12345, "", 0]);
    if (kind < 6) return Object.fromEntries(Array.from({ length: 1 + random(4) }, () => [random(12) ? pick(names) : text(), value(depth + 1)]));
    return Array.from({ length: 1 + random(3) }, () => value(depth + 1));
  };
  return { keys, value: value() };
}
const marksIn = (value: unknown) => JSON.stringify(value).match(/Z[0-9a-z]{3}q/g) ?? [];
// The redactors under test share one interface, so each release can stand in for the current one.
type Redactor = Pick<SecretRedactor, "add" | "payload"> & Partial<Pick<SecretRedactor, "legacy" | "shown">>;
function redactor(Kind: new () => Redactor, keys: readonly string[], legacy = false): Redactor {
  const result = new Kind();
  if (legacy) result.legacy = true;
  for (const key of keys) result.add(key);
  return result;
}

test("a seeded sample shows no value that release 0.1.6 or 0.2.0 hid", () => {
  let hidden = 0;
  for (let seed = 1; seed <= 6000; seed++) {
    const { keys, value } = sample(seed);
    const hosted = marksIn(redactor(SecretRedactor, keys, true).payload(value));
    const direct = redactor(SecretRedactor, keys);
    for (const [shown, released] of [
      [hosted, redactor(FirstRedactor, keys).payload(value)],
      [hosted, redactor(SecondRedactor, keys, true).payload(value)],
      [marksIn(direct.payload(value)), redactor(SecondRedactor, keys).payload(value)],
      [marksIn(direct.shown!(value)), redactor(SecondRedactor, keys).shown!(value)],
    ] as const) {
      const allowed = new Set(marksIn(released));
      hidden += marksIn(value).length - allowed.size;
      expect(shown.filter((mark) => !allowed.has(mark)), `seed ${seed}: ${JSON.stringify({ keys, value })}`).toEqual([]);
    }
  }
  expect(hidden).toBeGreaterThan(50_000);
}, 60_000);

test.each([
  ["a private key before a JWT", "AccountKey=eyJa.b.-----BEGIN PRIVATE KEY-----x-----END PRIVATE KEY-----,VISIBLE", "AccountKey=***redacted***"],
  ["a JWT before AccountKey", "?sig=eyJa.eyJb.--.AccountKey=&accountkey=", "?sig=***redacted******redacted***"],
  ["AccountKey before sig", "AccountKey=&sig=;", "AccountKey=***redacted******redacted***"],
] as const)("the rules of release 0.1.x search for %s", (_name, text, printed) => {
  expect(redactor(SecretRedactor, [], true).payload(text)).toBe(printed);
});

test("release 0.2.0 fails the seeded sample in hosted runs", () => {
  const failing = Array.from({ length: 2000 }, (_, seed) => sample(seed + 1)).filter(({ keys, value }) => {
    const allowed = new Set(marksIn(redactor(FirstRedactor, keys).payload(value)));
    return marksIn(redactor(SecondRedactor, keys, true).payload(value)).some((mark) => !allowed.has(mark));
  });
  expect(failing.length).toBeGreaterThan(5);
});

test("hosted hiding stays linear on long analysis text", () => {
  const texts = ["eyJa.", "-eyJ", "-----BEGIN PRIVATE KEY-----", "AccountKey=a;", "?sig=a&", "a-a-", "synthetic-own-key "];
  const cost = (text: string, times: number) => {
    const subject = redactor(SecretRedactor, ["a-a", "synthetic-own-key"], true);
    const long = text.repeat(times);
    return Math.min(...[0, 1, 2].map(() => { const start = process.cpuUsage().user; subject.payload(long); return process.cpuUsage().user - start; }));
  };
  for (const text of texts) expect(cost(text, 80_000), text).toBeLessThan(12 * Math.max(cost(text, 20_000), 5000));
}, 60_000);
