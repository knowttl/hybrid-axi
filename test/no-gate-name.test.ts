import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, test } from "vitest";

const root = new URL("../", import.meta.url).pathname;
const gateName = /(?<![.\w/-])no-mistakes(?![\w-])/i;
const rootFiles = ["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "README.md"];

function markdownUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return relative(root, path) === join("docs", "design") ? [] : markdownUnder(path);
    return entry.name.endsWith(".md") && !/^CHANGELOG/i.test(entry.name) ? [path] : [];
  });
}

test("instruction files and docs do not name the retired gate and its config file is absent", () => {
  const files = [...rootFiles.map((name) => join(root, name)).filter(existsSync), ...(existsSync(join(root, "docs")) ? markdownUnder(join(root, "docs")) : [])];
  const offenders = files.flatMap((file) => readFileSync(file, "utf8").split(/\r?\n/)
    .flatMap((line, index) => (gateName.test(line) ? [`${relative(root, file)}:${index + 1}`] : [])));
  if (existsSync(join(root, ".no-mistakes.yaml"))) offenders.push(".no-mistakes.yaml exists");
  expect(offenders, `retired gate named at: ${offenders.join(", ")}`).toEqual([]);
});
