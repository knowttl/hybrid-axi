# hybrid-axi

Investigate Hybrid Analysis with bounded reads and guarded sandbox submissions; quick scans transmit supplied data without write gates.

[![npm version](https://img.shields.io/npm/v/@knowttl/hybrid-axi)](https://www.npmjs.com/package/@knowttl/hybrid-axi) [![License](https://img.shields.io/npm/l/@knowttl/hybrid-axi)](#license) [![Node.js](https://img.shields.io/node/v/@knowttl/hybrid-axi)](package.json) [![npm provenance](https://img.shields.io/badge/npm-provenance-blue)](https://www.npmjs.com/package/@knowttl/hybrid-axi#provenance) [![AXI](https://img.shields.io/badge/AXI-agent%20experience-blue)](https://github.com/knowttl/hybrid-axi)

[Why](#why-this-exists) · [Quickstart](#quickstart) · [Agents](#use-with-your-agent) · [Coverage](#what-it-covers) · [Safety](#safety) · [Configuration](#configuration) · [Output](#output-and-exit-codes) · [Troubleshooting](#troubleshooting) · [Contributing](#contributing) · [Security](#security) · [License](#license)

## Why this exists

Hybrid Analysis is a malware sandbox whose API includes quotas, large artifacts and consuming reads.
Agents using the raw API must guess routes, limit responses and distinguish reads from irreversible effects.
hybrid-axi gives agents and the humans running them bounded TOON output, verified read contracts and useful next steps.
Named commands for sandbox submissions, YARA changes, consuming matches and selected malware downloads require explicit write policy and exact confirmation.
Quick-scan file and URL commands transmit supplied data without those write gates, including under read-only policy.

## Quickstart

Requires Node.js 22.12 or later; install globally and open the home view:

```sh
npm install --global @knowttl/hybrid-axi
hybrid-axi
```

Or run without installing: `npx -y @knowttl/hybrid-axi`.
Synthetic home excerpt before configuration:

```text
profile: none
readOnly: true
```

Set `HYBRID_AXI_API_KEY` through your shell's secret mechanism, then run:

```sh
hybrid-axi setup
hybrid-axi auth status
hybrid-axi doctor
hybrid-axi system environments
```

An API key alone selects a read-only environment profile; no config file is needed.
Configured home shows bounded live account and public feed context; see [startup behavior](docs/behavior.md#startup) for request limits and failure handling.
Run `hybrid-axi home --offline` for local status without HTTP or credential-file reads.
`setup` only prints a template; `doctor` uses API quota for up to seven reads.
See [configuration](docs/configuration.md) for named profiles and file-backed credentials.

## Use with your agent

Install ambient local profile context first, or use the on-demand skill:

```sh
hybrid-axi setup hooks
npx skills add knowttl/hybrid-axi --skill hybrid-axi
```

Hooks support Claude Code, Codex and OpenCode; restart the agent session after setup.
Hooks inject local profile context without HTTP or credential-file reads; the [skill](skills/hybrid-axi/SKILL.md) supplies command and safety guidance on demand.
Neither grants API permissions or enables writes.
Either integration is sufficient; both are optional.
Start investigations with the [compact agent guide](skills/hybrid-axi/SKILL.md#investigation-quick-guide), including read commands, one-call forms, output bounds and recovery.
To remove hooks, delete only the managed SessionStart entries and OpenCode plugin listed in [agent integration](docs/agent-integration.md#removal).

## What it covers

<!-- command-registry:start -->
| Group | Purpose | Read/write | Reference |
|---|---|---|---|
| `api` | Reviewed JSON reads and ungated passthrough writes | read/write | [Details](docs/commands.md#api-get) |
| `auth` | Verify local credential availability | read | [Details](docs/commands.md#auth-status) |
| `config` | Locate config and state | read | [Details](docs/commands.md#config-path) |
| `doctor` | Probe credentials, quota and read access | read | [Details](docs/commands.md#doctor) |
| `feed` | Recent reports, quick scans and removals | read | [Details](docs/commands.md#feed-detonation) |
| `hash` | Hash overviews, lookups and guarded samples | read/write | [Details](docs/commands.md#hash-show) |
| `home` | Live account and recent public feed context; explicit offline status | read | [Details](docs/commands.md#home) |
| `hunting` | Experimental YARA rules and consuming matches | read/write | [Details](docs/commands.md#hunting-yara-list) |
| `profile` | Discover local profiles | read | [Details](docs/commands.md#profile-list) |
| `quick-scan` | Scan supplied files/URLs and convert results | read/write | [Details](docs/commands.md#quick-scan-scanners) |
| `quota` | Key level and observed limits | read | [Details](docs/commands.md#quota) |
| `report` | Reports, memory metadata and artifacts | read/write | [Details](docs/commands.md#report-show) |
| `search` | Named filters and experimental Labs queries | read | [Details](docs/commands.md#search-terms) |
| `setup` | Local templates and opt-in agent hooks | read/write (local) | [Details](docs/commands.md#setup) |
| `submit` | Guarded sandbox submissions | write | [Details](docs/commands.md#submit-file) |
| `system` | Environments, configuration and statistics | read | [Details](docs/commands.md#system-environments) |
<!-- command-registry:end -->

The [generated command reference](docs/commands.md) lists every leaf, flag, default and example.
[Behavior notes](docs/behavior.md) explain response shapes, bounds and recovery.

## Safety

Named write commands are read-only by default; they require a file profile with `writes.allowWrites: true` and an exact `writes.operations` allowlist.
Preview first, then repeat with `--execute --confirm '<exact preview confirmation>'`.
`api post`, `api put`, `api patch` and `api delete <path>` send to any path under `/api/v2`, or `/api/labs` with `--labs`, as freely as reads: no write scope, preview, confirmation or journal.
Environment-only profiles cannot send passthrough writes; select a file profile.
`HYBRID_AXI_READ_ONLY=true` refuses every API write, including the passthrough; environment profiles cannot enable writes.
There are no `HYBRID_AXI_ALLOW_*` environment gates.
Quick-scan file and URL commands are read exceptions that transmit supplied data even under read-only policy.
Sandbox submissions can make the sample and report visible to the community.
Hunting matches irreversibly marks returned account-wide matches delivered.
Downloads may contain live malware with unverified password protection; save only, never extract or execute.
Credentials use environment or private-file SecretRefs, never arguments or stored keys.
The private journal reserves named write intents before sending.
Reconcile ambiguous named writes using the audit ID and journal.
For ambiguous passthrough writes, check the target or known result IDs before sending again.
See the [write gate matrix](docs/safety.md), [API permission evidence](docs/design.md#complete-operation-ledger) and [credential protections](docs/configuration.md).

## Configuration

| Platform | Default config | Default state directory |
|---|---|---|
| Linux/macOS | `~/.config/hybrid-axi/config.json` | `~/.local/state/hybrid-axi` |
| Windows | `%APPDATA%\hybrid-axi\config.json` | `%LOCALAPPDATA%\hybrid-axi` |

`--config` and `--profile` override environment selection.
Profiles select credentials and named write policy.
The `readOnly` field in `home` and `auth status` describes named write policy.
With a file profile, passthrough writes remain open when `HYBRID_AXI_READ_ONLY` is unset, empty, `0` or `false`, even if `readOnly` is `true`.
Complete environment profiles are always read-only.

| Environment variable | Purpose | Default |
|---|---|---|
| `HYBRID_AXI_API_KEY` | Default credential SecretRef | Unset |
| `HYBRID_AXI_ORIGIN` | Environment-profile origin; only `https://hybrid-analysis.com` is accepted | That origin |
| `HYBRID_AXI_CONFIG` | Config file selection | Platform config above |
| `HYBRID_AXI_PROFILE` | Named profile selection | Environment profile, configured default, then sole profile |
| `HYBRID_AXI_READ_ONLY` | `1`/`true` refuse named and passthrough API writes. `0`/`false`/empty retain named write policy and allow passthrough writes with file profiles. Invalid values fail closed. | Unset |
| `HYBRID_AXI_WRITE_LOG` | Nonblank absolute journal path | `writes.log` in state directory |
| `XDG_CONFIG_HOME`, `XDG_STATE_HOME` | Absolute config/state bases on Linux/macOS | `~/.config`, `~/.local/state` |
| `APPDATA`, `LOCALAPPDATA` | Absolute config/state bases on Windows | `~/AppData/Roaming`, `~/AppData/Local` |
| `CLAUDE_CONFIG_DIR` | User Claude hook base | `~/.claude` |
| `CODEX_HOME` | User Codex hook and feature-config base | `~/.codex` |
| `PATH` / `Path`, `PATHEXT` | Hook executable discovery; Windows extension search | Empty path; Windows `.COM;.EXE;.BAT;.CMD` |
| `NODE_TLS_REJECT_UNAUTHORIZED` | Value `0` is rejected for API transport | Unset |

OpenCode user hooks also use `XDG_CONFIG_HOME`, falling back to `~/.config`.
See [configuration](docs/configuration.md) for precedence, platform fallbacks and the [credential schema](axi-credential.schema.json).

## Output and exit codes

TOON goes to stdout, including structured errors.
Bare `--version`, `-v` and `-V` print only the package version.
Supported reads use `--fields` for selection or `--full` for all decoded fields and untruncated text after redaction.
These flags are mutually exclusive; `--full` does not raise collection `--limit` defaults (100).
Truncation reports counts and a follow-up command; use each command's `--help` for its controls.

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Runtime failure, partial batch or incomplete wait; see [behavior](docs/behavior.md#reports-feeds-and-reviewed-raw-reads) |
| 2 | Invalid input |

## Troubleshooting

| Symptom | Next step |
|---|---|
| Doctor reports `permission-denied` | Check the key's permissions; a successful unrelated probe proves no other access. |
| Labs overview returns 425 | Analysis is pending; retry the exact overview command from the hint. |
| Container report returns 410 | Use `hybrid-axi report children <id>`. |
| Git Bash rewrites an API path | Use `api get report/<id>/summary` without a leading slash or set `MSYS_NO_PATHCONV=1`. |
| Download denied for a restricted key | Review the account-vetting guidance in the error; retrying cannot grant permission. |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development, offline verification and releases, and [design](docs/design.md) for architecture and API decisions.

## Security

See [SECURITY.md](SECURITY.md) for handling and reporting security issues.

## License

Licensed under the [MIT License](LICENSE).
