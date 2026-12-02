import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SHARED_PATTERNS: readonly RegExp[] = [
  /^(package\.json|pnpm-lock\.yaml|tsconfig[^/]*\.json|vitest\.config\.[^/]+|\.no-mistakes\.yaml|axi-credential\.schema\.json)$/,
  /^(scripts\/|specs\/|inventory\/|bin\/|test\/(support|fixtures)\/|src\/generated\/)/,
  /^src\/(cli|catalogue|transport|transport-core|session|profiles|private-file|writes|writes-core)\.ts$/,
];

const DOCS_ONLY_PATTERNS: readonly RegExp[] = [
  /^(README\.md|CONTRIBUTING\.md|SECURITY\.md|LICENSE|CHANGELOG\.md)$/,
  /^(docs|skills)\/.*\.md$/,
];

function isSharedFile(path: string): boolean {
  return SHARED_PATTERNS.some((pattern) => pattern.test(path));
}

function isDocFile(path: string): boolean {
  return DOCS_ONLY_PATTERNS.some((pattern) => pattern.test(path));
}

function git(args: string[]) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.error || result.status !== 0) throw new Error(`Cannot compute changed files: git ${args.join(" ")} failed`);
  return result.stdout;
}

try {
  const selective = process.argv.includes("--selective");
  const plan = process.argv.includes("--plan");
  const base = git(["merge-base", "origin/main", "HEAD"]).trim();
  if (!base) throw new Error("Cannot compute changed files: merge base is empty");
  const changed = [...new Set([
    ...git(["diff", "--no-renames", "--name-only", "-z", base, "--"]).split("\0"),
    ...git(["ls-files", "--others", "--exclude-standard", "-z"]).split("\0"),
  ].filter(Boolean))];
  const baseline = selective ? [] : ["test/packaged-cli.test.ts", "test/test-selection.test.ts"];
  for (const path of baseline) if (!existsSync(path)) throw new Error(`Required baseline is missing: ${path}`);
  const full = changed.some(isSharedFile);
  const docsOnly = selective && changed.length > 0 && !full && changed.every(isDocFile);
  const noChanges = selective && changed.length === 0;
  const mode = full ? "full-suite" : docsOnly ? "docs-only" : noChanges ? "no-changes" : "affected-only";
  const vitestArgs = full
    ? ["run"]
    : (docsOnly || noChanges)
      ? []
      : ["related", "--run", ...new Set([...changed, ...baseline])];
  if (plan) console.log(JSON.stringify({ mode, changed, baseline, vitestArgs }));
  else if (docsOnly) {
    console.log(`Selective test mode: docs-only; skipping tests (${changed.join(", ")})`);
  } else if (noChanges) {
    console.log("Selective test mode: no-changes; skipping tests");
  } else {
    console.log(selective
      ? `Selective test mode: ${mode}`
      : `Test mode: ${mode}; baseline: ${baseline.join(", ")}`);
    const root = new URL("../", import.meta.url);
    const guard = fileURLToPath(new URL("../test/support/deny-network.ts", import.meta.url));
    const steps: [string, ...string[]][] = [
      ["node_modules/typescript/bin/tsc", "-p", "tsconfig.json"],
      ...(selective ? [["node_modules/typescript/bin/tsc", "-p", "tsconfig.tooling.json"] satisfies [string, ...string[]]] : []),
      ["node_modules/vitest/vitest.mjs", ...vitestArgs],
      ["scripts/specs.ts", "--check"],
      ["scripts/generate-docs.ts", "--check"],
    ];
    for (const [entry, ...args] of steps) {
      const result = spawnSync(process.execPath, ["--import", guard, fileURLToPath(new URL(entry, root)), ...args], {
        stdio: "inherit", env: { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${guard}`.trim() },
      });
      if (result.error) throw result.error;
      if (result.status !== 0) { process.exitCode = result.status ?? 1; break; }
    }
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
