import { catalogue } from "./catalogue.js";

export type CommandEffect = "read" | "write" | "local";

// Commands that make no Hybrid Analysis request.
const LOCAL = new Set(["setup", "setup hooks", "auth status", "profile list", "config path"]);

// Read labels that still send caller data to the vendor.
const SENDS_DATA: Readonly<Record<string, string>> = {
  "quick-scan file": "Uploads the supplied file to Hybrid Analysis. Labelled read because the owner decided quick scans stay available to read-only roles.",
  "quick-scan url": "Sends the supplied URL to Hybrid Analysis. Labelled read because the owner decided quick scans stay available to read-only roles.",
};

// One label per command. A mixed read/write command is a write, so a label
// never lets a read-only role reach a write.
export function commandEffect(command: string): CommandEffect {
  if (LOCAL.has(command)) return "local";
  const effect = (catalogue as Readonly<Record<string, { effect: string }>>)[command]?.effect;
  return effect === "read" ? "read" : "write";
}

// api get sends only GET, and api post, put, patch and delete send their own method.
// No other method is accepted, and an unknown one would be a write.
export const RAW_METHODS: Readonly<Record<string, CommandEffect>> = Object.freeze({ GET: "read", POST: "write", PUT: "write", PATCH: "write", DELETE: "write" });

export function commandEffectsDocument(): string {
  return `${JSON.stringify({
    generatedBy: "scripts/generate-docs.ts",
    tool: "hybrid-axi",
    effects: { read: "Reads Hybrid Analysis data only", write: "Can change Hybrid Analysis state or download artifacts", local: "Makes no Hybrid Analysis request" },
    unknown: "write",
    rawMethods: RAW_METHODS,
    commands: Object.keys(catalogue).sort((a, b) => a.localeCompare(b, "en")).map((command) => ({
      command, effect: commandEffect(command),
      ...(command === "report file" ? { note: "Report formats are reads that save a local file. bin, dropped-files and memory are guarded downloads. Labelled write because one label covers every type." } : {}),
      ...(Object.hasOwn(SENDS_DATA, command) ? { sendsCallerData: true, note: SENDS_DATA[command] } : {}),
    })),
  }, null, 2)}\n`;
}
