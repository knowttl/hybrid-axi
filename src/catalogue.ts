import { keyDecoder, quotaDecoder } from "./key-contracts.js";
import type { OperationBinding } from "./transport-core.js";
import { searchBindings, searchCatalogue } from "./search-catalogue.js";
import type { MutationOperation } from "./writes-core.js";
import { reportBindings, reportCatalogue } from "./report-catalogue.js";
import { downloadBindings, downloadOperations, downloadWarnings } from "./download-catalogue.js";
import { submissionBindings, submissionCatalogue, submissionMutations } from "./submission-catalogue.js";
import { huntingBindings, huntingCatalogue, huntingMutations } from "./hunting-catalogue.js";

export const DESCRIPTION = "Investigate Hybrid Analysis with bounded reads and guarded sandbox submissions; quick scans transmit supplied data without write gates";
export const SETUP_GUIDANCE = "Run hybrid-axi setup for a profile template; use environment/file apiKey SecretRefs";

export const mutationOperations: Readonly<Record<string, MutationOperation>> = Object.freeze({ ...downloadOperations, ...submissionMutations, ...huntingMutations });

// Planned inventory entries never authorize execution. Feature slices bind reviewed operations here.
export const transportBindings: Readonly<Record<string, OperationBinding>> = Object.freeze({
  ...searchBindings,
  ...reportBindings,
  ...downloadBindings,
  ...submissionBindings,
  ...huntingBindings,
  "key.current": Object.freeze({ method: "GET", path: "/api/v2/key/current", effect: "read", decoder: keyDecoder,
    requiredKeyLevel: "restricted" }),
  "key.submission-quota": Object.freeze({ method: "GET", path: "/api/v2/key/submission-quota", effect: "read", decoder: quotaDecoder,
    requiredKeyLevel: "restricted" }),
});
export const catalogue = {
  ...searchCatalogue,
  ...reportCatalogue,
  ...submissionCatalogue,
  ...huntingCatalogue,
  home: {
    effect: "read",
    description: "Show live key level, quota and five recent public reports when configured; --offline shows local profile and policy without HTTP",
    flags: { "--offline": "Local profile and policy only; no HTTP or credential-file reads; default false", "--help": "Show help; default false", "--config": "Config path; default HYBRID_AXI_CONFIG or platform config", "--profile": "Profile name; default HYBRID_AXI_PROFILE or profile precedence" },
    examples: ["hybrid-axi", "hybrid-axi home --help"],
  },
  "auth status": {
    effect: "read",
    description: "Verify local SecretRef availability and file protections without HTTP",
    flags: { "--help": "Show help; default false", "--config": "Config path; default HYBRID_AXI_CONFIG or platform config", "--profile": "Profile name; default profile precedence" },
    examples: ["hybrid-axi auth status", "hybrid-axi auth status --profile example"],
  },
  "profile list": {
    effect: "read",
    description: "List configured profiles without resolving keys or contacting Hybrid Analysis",
    flags: { "--help": "Show help; default false", "--config": "Config path; default HYBRID_AXI_CONFIG or platform config", "--profile": "Profile selector; does not filter the list" },
    examples: ["hybrid-axi profile list", "hybrid-axi profile list --config <path>"],
  },
  "config path": {
    effect: "read",
    description: "Show selected config and platform state paths without reading files",
    flags: { "--help": "Show help; default false", "--config": "Config path; default HYBRID_AXI_CONFIG or platform config", "--profile": "Profile selector; does not affect paths" },
    examples: ["hybrid-axi config path", "hybrid-axi config path --config <path>"],
  },
  setup: {
    effect: "read",
    description: "Show a config template and SecretRef setup guidance without writing files",
    flags: { "--help": "Show help; default false", "--config": "Config path; default HYBRID_AXI_CONFIG or platform config", "--profile": "Profile selector; template uses example" },
    examples: ["hybrid-axi setup", "hybrid-axi setup --config <path>"],
  },
  doctor: {
    effect: "read",
    description: "Verify credentials, key level, quota and one read per system/report/search/feed/hash group; each probe uses API quota; denied operations are permission-denied",
    flags: { "--help": "Show help; default false", "--config": "Config path; default HYBRID_AXI_CONFIG or platform config", "--profile": "Profile name; default profile precedence" },
    examples: ["hybrid-axi doctor", "hybrid-axi doctor --profile example"],
  },
  quota: {
    effect: "read",
    description: "Read key level, submission quota and observed limit headers with two bounded requests and no retries",
    flags: { "--help": "Show help; default false", "--config": "Config path; default HYBRID_AXI_CONFIG or platform config", "--profile": "Profile name; default profile precedence" },
    examples: ["hybrid-axi quota", "hybrid-axi quota --profile example"],
  },
  "setup hooks": {
    effect: "write",
    description: "Explicitly install or repair local-only Claude Code, Codex and OpenCode session integrations; no API calls",
    flags: { "--help": "Show help without installing", "--scope": "user (default) or project" },
    examples: ["hybrid-axi setup hooks", "hybrid-axi setup hooks --scope project"],
  },
} as const;

export function suggestion(command: string, config?: string, profile?: string): string {
  const quote = (value: string) => `'${value.replaceAll("'", process.platform === "win32" ? "''" : "'\"'\"'")}'`;
  return `Run hybrid-axi ${command}${config === undefined ? "" : ` --config ${quote(config)}`}${profile === undefined ? "" : ` --profile ${quote(profile)}`}`;
}

// A hosted run keeps the rules of release 0.1.x, so its help keeps that release's text.
const hostedDescriptions: Record<string, string> = {
  setup: "Show a read-only config template and SecretRef setup guidance without writing files",
  "submit file": "Preview a sandbox file submission; sending requires write policy, --execute and exact --confirm",
  "submit url": "Preview a sandbox URL submission; sending requires write policy, --execute and exact --confirm",
  "quick-scan submit": "Preview conversion of a quick scan into a sandbox analysis; requires write policy, --execute and exact --confirm",
  "report file": `Save one artifact unchanged to a new private file, bounded at 250 MiB; bin, dropped-files and memory require write scope, --execute and exact --confirm. Memory and legacy report formats use the deprecated generic route. ${downloadWarnings.join(" ")}`,
  "api get": "Reviewed JSON GET only: same decoders, redaction, fields and bounds as named reads; rejects binary, mixed-effect, consuming, refresh and unbound routes",
  ...Object.fromEntries(["post", "put", "patch", "delete"].map((verb) => [`api ${verb}`,
    `Send one ${verb.toUpperCase()} to any path under /api/v2, or /api/labs with --labs, as freely as a read: no profile allowlist, preview, --confirm or journal; refused only by the explicit read-only setting or an environment-only profile; never replayed`])),
};

const hostedExamples: Record<string, readonly string[]> = {
  "api get": ["hybrid-axi api get report/<id>/summary", "hybrid-axi api get 'report/<id>/memory-dump/extracted-strings?filename=<name>'", "hybrid-axi api get sample/<sha256>/overview --labs"],
};

// Top-level help and one command's help, with the hosted descriptions and examples.
export function hostedHelp(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const shown = value as Record<string, unknown>;
  if (typeof shown.command === "string" && typeof shown.description === "string") {
    return { ...shown, description: hostedDescriptions[shown.command] ?? shown.description, examples: hostedExamples[shown.command] ?? shown.examples };
  }
  if (shown.description === DESCRIPTION && shown.commands && typeof shown.commands === "object") {
    return { ...shown, commands: Object.fromEntries(Object.entries(shown.commands).map(([name, text]) => [name, hostedDescriptions[name] ?? text])) };
  }
  return value;
}

export function help() {
  return {
    description: DESCRIPTION,
    commands: Object.fromEntries(Object.entries(catalogue).map(([name, command]) => [name, command.description])),
    flags: catalogue.home.flags,
    version: "-v, -V, --version: print the bare version",
    examples: catalogue.home.examples,
  };
}
