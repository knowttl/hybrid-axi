import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const guard = fileURLToPath(new URL("../test/support/deny-network.ts", import.meta.url));
const steps: [string, ...string[]][] = [
  ["node_modules/typescript/bin/tsc", "-p", "tsconfig.json"],
  ["node_modules/typescript/bin/tsc", "-p", "tsconfig.tooling.json"],
  ["node_modules/vitest/vitest.mjs", "run"],
  ["test/gate-name.node-test.ts"],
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
