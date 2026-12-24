import { encode } from "@toon-format/toon";
import { AxiError, runAxiCli } from "axi-sdk-js";
import { DESCRIPTION, help, hostedHelp, suggestion } from "./catalogue.js";
import { credentialStore, type CredentialContext } from "./profiles.js";
import { commandInput, localCommand, localStatusOutput } from "./local-commands.js";
import { createTransport } from "./transport.js";
import { createSession } from "./session.js";
import { TransportError } from "./transport-core.js";
import { parseSearch, searchCommand } from "./search.js";
import { isOwnKeyRoute, parseReport, reportCommand } from "./reports.js";
import { createWriteCoordinator } from "./writes.js";
import { saveArtifact } from "./report-file.js";
import { parseSubmission, quickScanCommand } from "./submissions.js";
import { huntingRead, huntingView, parseHunting } from "./hunting.js";
import { setupHooks } from "./setup.js";
import { callerSecrets, redactCredentialFields, SECRETS_HIDDEN } from "./redact.js";

export async function main(argv = process.argv.slice(2), options: {
  credentials?: CredentialContext;
  stdout?: { write: (chunk: string) => unknown };
  createTransport?: typeof createTransport;
  createWriteCoordinator?: typeof createWriteCoordinator;
} = {}): Promise<void> {
  const store = credentialStore(options.credentials);
  let selectors: { config?: string; profile?: string } = {};
  let localStatus = false;
  // A hosted run prints the help text of release 0.1.x. An invalid HYBRID_AXI_HOSTED still lets help answer.
  const hosted = (): boolean => { try { return store.hosted(); } catch { return false; } };
  const helpText = <T>(value: T): T => hosted() ? hostedHelp(value) as T : value;
  await runAxiCli({
    description: DESCRIPTION,
    argv: ["scaffold"],
    topLevelHelp: "",
    home: async () => helpText(help()),
    stdout: { write: (chunk) => (options.stdout ?? process.stdout).write(store.redactor.text(chunk)) },
    formatError: (error) => ({
      output: `${encode(store.redactor.value(localStatus
        ? localStatusOutput(error instanceof Error ? error : new Error(), selectors.config, selectors.profile)
        : error instanceof TransportError
        ? { ...error.toJSON(), help: error.help.map((line) => line
          .replace("Run hybrid-axi auth status", suggestion("auth status", selectors.config, selectors.profile))
          .replace("Run hybrid-axi quota", suggestion("quota", selectors.config, selectors.profile))) }
        : error instanceof AxiError
        ? { error: error.message, code: error.code, help: error.suggestions }
        : { error: "Local command could not complete", code: "CONFIG_INVALID" }))}\n`,
      exitCode: error instanceof AxiError && error.code === "VALIDATION_ERROR" ? 2 : 1,
    }),
    commands: {
      scaffold: async () => {
        // Output hides vendor secret values unless the profile shows them, and says once how to show them.
        // The notice follows the printed output, so it is decided here and not where a value was marked.
        const present = (mode: "hide" | "show" | "legacy", value: unknown): Record<string, unknown> => {
          // Release 0.1.x searched the finished output once more.
          if (mode === "legacy") {
            store.redactor.legacy = true;
            return store.redactor.payload(store.redactor.print(value)) as Record<string, unknown>;
          }
          store.redactor.hidden = false;
          const result = (mode === "show" ? store.redactor.shown(value) : store.redactor.print(value)) as Record<string, unknown>;
          if (mode !== "hide" || !store.redactor.hidden) return result;
          return { ...result, help: [...Array.isArray(result.help) ? result.help as unknown[] : [], SECRETS_HIDDEN] };
        };
        // The own-key route hides its fields first, so both settings start from the same answer.
        const revealFor = (mode: "hide" | "show" | "legacy", path: string | undefined) => (value: unknown): unknown => {
          const answer = mode !== "legacy" && path !== undefined && isOwnKeyRoute(path) ? redactCredentialFields(value, true) : value;
          return mode === "show" ? store.redactor.shown(answer) : store.redactor.mark(answer);
        };
        const reader = (path?: string) => {
          const loaded = store.load(selectors.config);
          const profile = store.select(loaded.config, selectors.profile, selectors.config);
          const credential = store.credentials(profile);
          const mode = store.secretMode(profile);
          const transport = (options.createTransport ?? createTransport)({ ...credential, redact: (value) => store.redactor.payload(value),
            reveal: revealFor(mode, path) });
          return { transport, secrets: { show: mode === "show" }, output: (value: unknown) => present(mode, value) };
        };
        if (!argv.includes("--help")) {
          // home and auth status report a local failure in their status shape, as release 0.1.x did.
          try { store.checkSwitches(); }
          catch (error) {
            let at = 0;
            for (let flag; (flag = /^--(?:config|profile)(=)?/.exec(argv[at] ?? "")) && (flag[1] || flag[0] === argv[at]);) at += flag[1] ? 1 : 2;
            const [command, sub] = argv.slice(at);
            localStatus = command === undefined || command.startsWith("-") || command === "home" || command === "auth" && sub === "status";
            throw error;
          }
        }
        if (argv[0] === "setup" && argv[1] === "hooks") return setupHooks(argv);
        const hunting = parseHunting(argv);
        if (hunting) {
          selectors = { config: hunting.flags["--config"], profile: hunting.flags["--profile"] };
          if (hunting.help) return helpText(hunting.help);
          if (hunting.entry.effect === "write") {
            const coordinator = (options.createWriteCoordinator ?? createWriteCoordinator)(selectors, options.credentials);
            const result = await coordinator.run(hunting.entry.operation, hunting.body, {
              execute: Boolean(hunting.flags["--execute"]), dryRun: Boolean(hunting.flags["--dry-run"]),
              confirm: hunting.flags["--confirm"], intentId: hunting.flags["--intent-id"],
            });
            if (coordinator.mode !== "legacy") store.redactor.addCaller(callerSecrets(hunting.body));
            if (result.kind !== "success") return present(coordinator.mode, { experimental: true, ...result });
            const view = huntingView(result.response, hunting.flags, hunting.entry.operation === "huntingMatches");
            return present(coordinator.mode, { experimental: true, ...result, response: view.value,
              ...(Array.isArray(view.value) ? { count: view.value.length, ...(view.value.length ? {} : { message: "0 undelivered matches returned" }) } : {}),
              help: [...result.help, ...(view.guidance.help ?? [])] });
          }
          store.readOnly();
          const { transport, output } = reader();
          return output(await huntingRead(hunting, transport));
        }
        const submission = parseSubmission(argv);
        if (submission) {
          selectors = { config: submission.flags["--config"], profile: submission.flags["--profile"] };
          if (submission.help) return helpText(submission.help);
          if (submission.entry.effect === "write") {
            const coordinator = (options.createWriteCoordinator ?? createWriteCoordinator)(selectors, options.credentials);
            const result = await coordinator.run(submission.entry.operation, submission.body, {
              execute: Boolean(submission.flags["--execute"]), dryRun: Boolean(submission.flags["--dry-run"]),
              confirm: submission.flags["--confirm"], intentId: submission.flags["--intent-id"],
            });
            if (coordinator.mode !== "legacy") store.redactor.addCaller(callerSecrets(submission.body));
            return present(coordinator.mode, result);
          }
          store.readOnly();
          const { transport, output } = reader();
          const result = await quickScanCommand(submission, transport);
          if (submission.command === "quick-scan wait" && result.complete === false) process.exitCode = 1;
          return output(result);
        }
        const report = parseReport(argv, hosted());
        if (report) {
          selectors = { config: report.flags["--config"], profile: report.flags["--profile"] };
          if (report.help) return helpText(report.help);
          if (report.passthrough) {
            if (store.readOnly()) throw new TransportError({ code: "WRITES_DISABLED", message: "HYBRID_AXI_READ_ONLY refuses API writes", operation: report.command });
            const loaded = store.load(selectors.config);
            const profile = store.select(loaded.config, selectors.profile, selectors.config);
            const refusal = store.writeRefusal(profile, report.command, "api");
            if (refusal) {
              throw new TransportError({ code: refusal.code, message: refusal.message, operation: report.command },
                profile.source === "env-profile" ? [suggestion("profile list", selectors.config)] : refusal.help);
            }
            const credential = store.credentials(profile);
            const mode = store.secretMode(profile);
            const sent = report.passthrough.body;
            if (mode !== "legacy") store.redactor.addCaller(callerSecrets(typeof sent === "string" ? JSON.parse(sent) : sent));
            const transport = (options.createTransport ?? createTransport)({ ...credential, redact: (value) => store.redactor.payload(value),
              vendorText: (text) => store.redactor.callerText(text), plainRefusals: mode === "legacy", reveal: revealFor(mode, report.passthrough.path) });
            const response = await transport.passthrough(report.passthrough);
            return present(mode, { method: report.passthrough.method, path: report.passthrough.path, status: response.status, result: response.body });
          }
          if (report.guarded) {
            const writes = (options.createWriteCoordinator ?? createWriteCoordinator)(selectors, options.credentials);
            const result = await writes.run(report.operation!, { id: report.positional[0], output: report.output }, {
              execute: report.flags["--execute"] === "true", dryRun: report.flags["--dry-run"] === "true", confirm: report.flags["--confirm"],
            });
            if (result.kind !== "success") return result;
            try {
              return { id: report.positional[0], type: report.flags["--type"] ?? "bin", auditId: result.auditId,
                ...saveArtifact(report.output!, result.response as Uint8Array, report.operation!) };
            } catch (error) {
              if (error instanceof TransportError) throw new TransportError({ ...error.error, auditId: result.auditId }, result.help);
              throw error;
            }
          }
          store.readOnly();
          const { transport, secrets, output } = reader(report.operation === "key.current" ? "/api/v2/key/current" : report.rawRead?.path);
          const result = await reportCommand(report, transport, secrets);
          if (["report batch", "report wait"].includes(report.command) && result.complete === false) process.exitCode = 1;
          return output(result);
        }
        const search = parseSearch(argv);
        if (search) {
          selectors = { config: search.flags["--config"], profile: search.flags["--profile"] };
          if (search.help) return helpText(search.help);
          store.readOnly();
          const { transport, output } = reader();
          return output(await searchCommand(search, transport));
        }
        const { command, flags } = commandInput(argv);
        localStatus = command === "home" || command === "auth status";
        if (command === "setup hooks") return setupHooks(argv);
        selectors = { config: flags["--config"], profile: flags["--profile"] };
        if (command === "home" && !flags["--help"]) {
          const identity = localCommand(argv, store);
          if (flags["--offline"] || identity.setup !== "configured") return localStatusOutput(identity, selectors.config, selectors.profile);
          const loaded = store.load(selectors.config);
          const profile = store.select(loaded.config, selectors.profile, selectors.config);
          const credential = store.credentials(profile);
          localStatus = false;
          const transport = (options.createTransport ?? createTransport)({ ...credential, redact: (value) => store.redactor.payload(value) });
          return { ...identity, ...await createSession(transport).home(selectors) };
        }
        if (!flags["--help"] && (command === "doctor" || command === "quota")) {
          store.readOnly();
          const loaded = store.load(selectors.config);
          const profile = store.select(loaded.config, selectors.profile, selectors.config);
          const credential = store.credentials(profile);
          const transport = (options.createTransport ?? createTransport)({ ...credential, redact: (value) => store.redactor.payload(value) });
          return { profile: profile.name, ...await createSession(transport)[command]() };
        }
        const result = helpText(localCommand(argv, store));
        return store.redactor.value(localStatus ? localStatusOutput(result, selectors.config, selectors.profile) : result) as Record<string, unknown>;
      },
    },
  });
}
