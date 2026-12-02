import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, test } from "vitest";

function repository(options: { missingBase?: boolean; missingBaseline?: boolean } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "hybrid-axi-selector-"));
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: directory, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
  };
  mkdirSync(join(directory, "scripts"));
  mkdirSync(join(directory, "test"));
  mkdirSync(join(directory, "src"));
  copyFileSync(resolve("scripts/test-changes.ts"), join(directory, "scripts/test-changes.ts"));
  writeFileSync(join(directory, "test/test-selection.test.ts"), "// Synthetic baseline\n");
  if (!options.missingBaseline) writeFileSync(join(directory, "test/packaged-cli.test.ts"), "// Synthetic baseline\n");
  git("init", "-b", "main");
  git("add", ".");
  git("-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  if (!options.missingBase) git("update-ref", "refs/remotes/origin/main", "HEAD");
  return { directory,
    plan: (...extraArgs: string[]) => spawnSync(process.execPath, ["scripts/test-changes.ts", "--plan", ...extraArgs], { cwd: directory, encoding: "utf8" }),
    run: (...extraArgs: string[]) => spawnSync(process.execPath, ["scripts/test-changes.ts", ...extraArgs], { cwd: directory, encoding: "utf8" }),
    cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}

test("affected selection always includes the fixed baseline", () => {
  const fixture = repository();
  try {
    writeFileSync(join(fixture.directory, "src/feature.ts"), "export {};\n");
    const result = fixture.plan();
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ mode: "affected-only", vitestArgs: ["related", "--run", "src/feature.ts", "test/packaged-cli.test.ts", "test/test-selection.test.ts"] });
  } finally { fixture.cleanup(); }
});

test.each(["package.json", "pnpm-lock.yaml", ".no-mistakes.yaml", "scripts/selector.mjs", "inventory/specs.json", "specs/v2.json", "test/support/guard.mjs"])("shared change runs the full suite: %s", (path) => {
  const fixture = repository();
  try {
    mkdirSync(dirname(join(fixture.directory, path)), { recursive: true });
    writeFileSync(join(fixture.directory, path), "{}\n");
    const result = fixture.plan();
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ mode: "full-suite", vitestArgs: ["run"] });
  } finally { fixture.cleanup(); }
});

test.each([
  { missingBase: true, error: "Cannot compute changed files" },
  { missingBaseline: true, error: "Required baseline is missing" },
])("selection fails closed: $error", ({ error, ...options }) => {
  const fixture = repository(options);
  try {
    const result = fixture.plan();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(error);
    expect(result.stdout).toBe("");
  } finally { fixture.cleanup(); }
});

test("selective mode selects only affected tests for a leaf source file", () => {
  const fixture = repository();
  try {
    writeFileSync(join(fixture.directory, "src/hunting.ts"), "export {};\n");
    const result = fixture.plan("--selective");
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ mode: "affected-only", baseline: [], vitestArgs: ["related", "--run", "src/hunting.ts"] });
  } finally { fixture.cleanup(); }
});

test.each([
  "package.json",
  "pnpm-lock.yaml",
  "tsconfig.json",
  "tsconfig.tooling.json",
  "vitest.config.ts",
  ".no-mistakes.yaml",
  "axi-credential.schema.json",
  "scripts/specs.ts",
  "specs/v2.json",
  "inventory/specs.json",
  "bin/version.js",
  "test/support/deny-network.ts",
  "test/fixtures/cert.pem",
  "src/generated/v2.d.ts",
  "src/cli.ts",
  "src/catalogue.ts",
  "src/transport.ts",
  "src/transport-core.ts",
  "src/session.ts",
  "src/profiles.ts",
  "src/private-file.ts",
  "src/writes.ts",
  "src/writes-core.ts",
])("selective mode falls back to full suite for shared file: %s", (path) => {
  const fixture = repository();
  try {
    mkdirSync(dirname(join(fixture.directory, path)), { recursive: true });
    writeFileSync(join(fixture.directory, path), "{}\n");
    const result = fixture.plan("--selective");
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ mode: "full-suite", vitestArgs: ["run"] });
  } finally { fixture.cleanup(); }
});

test.each([
  "README.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "LICENSE",
  "CHANGELOG.md",
  "docs/behavior.md",
  "skills/hybrid-axi/SKILL.md",
])("selective mode skips tests for docs-only diff: %s", (path) => {
  const fixture = repository();
  try {
    mkdirSync(dirname(join(fixture.directory, path)), { recursive: true });
    writeFileSync(join(fixture.directory, path), "documentation\n");
    const planned = fixture.plan("--selective");
    expect(planned.status, planned.stderr).toBe(0);
    expect(JSON.parse(planned.stdout)).toMatchObject({ mode: "docs-only", vitestArgs: [] });
    const executed = fixture.run("--selective");
    expect(executed.status, executed.stderr).toBe(0);
    expect(executed.stdout).toContain("docs-only");
    expect(executed.stdout).toContain("skipping tests");
  } finally { fixture.cleanup(); }
});

test("selective mode runs affected tests when docs and leaf source both change", () => {
  const fixture = repository();
  try {
    mkdirSync(join(fixture.directory, "docs"), { recursive: true });
    writeFileSync(join(fixture.directory, "docs/behavior.md"), "doc\n");
    writeFileSync(join(fixture.directory, "src/redact.ts"), "export {};\n");
    const result = fixture.plan("--selective");
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ mode: "affected-only", vitestArgs: ["related", "--run", "docs/behavior.md", "src/redact.ts"] });
  } finally { fixture.cleanup(); }
});

test("selective mode falls back to full suite when leaf and shared files both change", () => {
  const fixture = repository();
  try {
    writeFileSync(join(fixture.directory, "src/redact.ts"), "export {};\n");
    writeFileSync(join(fixture.directory, "src/transport-core.ts"), "export {};\n");
    const result = fixture.plan("--selective");
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ mode: "full-suite", vitestArgs: ["run"] });
  } finally { fixture.cleanup(); }
});

test("selective mode skips tests when there are no changes against origin/main", () => {
  const fixture = repository();
  try {
    const planned = fixture.plan("--selective");
    expect(planned.status, planned.stderr).toBe(0);
    expect(JSON.parse(planned.stdout)).toMatchObject({ mode: "no-changes", vitestArgs: [] });
    const executed = fixture.run("--selective");
    expect(executed.status, executed.stderr).toBe(0);
    expect(executed.stdout).toContain("no-changes");
    expect(executed.stdout).toContain("skipping tests");
  } finally { fixture.cleanup(); }
});

test("selective mode falls back to full suite when a shared file is renamed into docs", () => {
  const fixture = repository();
  try {
    const git = (...args: string[]) => {
      const result = spawnSync("git", args, { cwd: fixture.directory, encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
    };
    mkdirSync(join(fixture.directory, "test/fixtures"), { recursive: true });
    writeFileSync(join(fixture.directory, "test/fixtures/example.md"), "fixture content for rename detection\n");
    git("add", "test/fixtures/example.md");
    git("-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "add fixture");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    appendFileSync(join(fixture.directory, ".git/config"), "\n[diff]\n\trenames = true\n");
    mkdirSync(join(fixture.directory, "docs"), { recursive: true });
    renameSync(join(fixture.directory, "test/fixtures/example.md"), join(fixture.directory, "docs/example.md"));
    git("add", "-A");
    const result = fixture.plan("--selective");
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ mode: "full-suite", vitestArgs: ["run"] });
  } finally { fixture.cleanup(); }
});

test("selective mode fails closed when origin/main is missing", () => {
  const fixture = repository({ missingBase: true });
  try {
    const result = fixture.plan("--selective");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Cannot compute changed files");
    expect(result.stdout).toBe("");
  } finally { fixture.cleanup(); }
});
