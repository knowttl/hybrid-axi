import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const { scanGateName, toForwardSlashes } = (await import(new URL("./support/gate-name.ts", import.meta.url).href)) as typeof import("./support/gate-name.js");

function withTree(parent: string, files: Record<string, string>, run: (root: URL) => void) {
  const base = mkdtempSync(join(tmpdir(), parent));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(base, name, ".."), { recursive: true });
      writeFileSync(join(base, name), text);
    }
    run(pathToFileURL(`${base}/`));
  } finally { rmSync(base, { recursive: true, force: true }); }
}

test("guard scans a checkout whose path contains a space", () => {
  withTree("gate name ", { "README.md": "line\nthe no-mistakes gate\n" }, (root) => {
    assert.deepEqual(scanGateName(root), ["README.md:2"]);
  });
});

test("guard scans docs Markdown with any extension case or the markdown suffix", () => {
  withTree("gate-ext-", { "docs/a.MD": "no-mistakes\n", "docs/b.markdown": "no-mistakes\n", "docs/design/c.md": "no-mistakes\n", "docs/CHANGELOG.md": "no-mistakes\n" }, (root) => {
    assert.deepEqual(scanGateName(root).sort(), ["docs/a.MD:1", "docs/b.markdown:1"]);
  });
});

test("the offline dependency preparation runs from the repo test script", () => {
  const scripts = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
  assert.match(scripts.pretest ?? "", /isolated\.ts corepack pnpm install --offline --frozen-lockfile --ignore-scripts/);
});

test("guard excludes only real CHANGELOG files and scans guides whose names merely start with that word", () => {
  withTree("gate-log-", { "docs/CHANGELOG-guide.md": "no-mistakes\n", "docs/changelog.MD": "no-mistakes\n", "docs/CHANGELOG.md": "no-mistakes\n", "docs/CHANGELOGS.md": "no-mistakes\n" }, (root) => {
    assert.deepEqual(scanGateName(root).sort(), ["docs/CHANGELOG-guide.md:1", "docs/CHANGELOGS.md:1"]);
  });
});

test("guard reports offender paths with forward slashes whatever the platform separator", () => {
  assert.equal(toForwardSlashes("docs\\guides\\a.MD", "\\"), "docs/guides/a.MD");
  assert.equal(toForwardSlashes("docs/a.md", "/"), "docs/a.md");
});

test("guard flags the gate name after a dot and skips CHANGELOG.<ext> only", () => {
  withTree("gate-dot-", { "docs/a.md": "see .no-mistakes.yaml\n", "docs/CHANGELOG.txt.md": "no-mistakes\n", "docs/CHANGELOG.md": "no-mistakes\n" }, (root) => {
    assert.deepEqual(scanGateName(root).sort(), ["docs/CHANGELOG.txt.md:1", "docs/a.md:1"]);
  });
});
