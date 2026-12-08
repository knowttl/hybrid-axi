import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const gateName = /(?<![.\w/-])no-mistakes(?![\w-])/i;
const rootFiles = ["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "README.md"];

export function toForwardSlashes(path: string, separator: string = sep): string {
  return path.split(separator).join("/");
}

export function scanGateName(rootUrl: URL): string[] {
  const root = fileURLToPath(rootUrl);
  const markdownUnder = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return relative(root, path) === join("docs", "design") ? [] : markdownUnder(path);
    return /\.(md|markdown)$/i.test(entry.name) && !/^CHANGELOG(\.[^.]*)?$/i.test(entry.name) ? [path] : [];
  });
  const files = [...rootFiles.map((name) => join(root, name)).filter(existsSync), ...(existsSync(join(root, "docs")) ? markdownUnder(join(root, "docs")) : [])];
  const offenders = files.flatMap((file) => readFileSync(file, "utf8").split(/\r?\n/)
    .flatMap((line, index) => (gateName.test(line) ? [`${toForwardSlashes(relative(root, file))}:${index + 1}`] : [])));
  if (existsSync(join(root, ".no-mistakes.yaml"))) offenders.push(".no-mistakes.yaml exists");
  return offenders;
}
