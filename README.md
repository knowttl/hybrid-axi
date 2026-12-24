# hybrid-axi

Investigate Hybrid Analysis with bounded reads and guarded sandbox submissions; quick scans transmit supplied data without write gates.

[![npm version](https://img.shields.io/npm/v/@knowttl/hybrid-axi)](https://www.npmjs.com/package/@knowttl/hybrid-axi) [![License](https://img.shields.io/npm/l/@knowttl/hybrid-axi)](#license) [![Node.js](https://img.shields.io/node/v/@knowttl/hybrid-axi)](package.json) [![npm provenance](https://img.shields.io/badge/npm-provenance-blue)](https://www.npmjs.com/package/@knowttl/hybrid-axi#provenance) [![AXI](https://img.shields.io/badge/AXI-agent%20experience-blue)](https://github.com/knowttl/hybrid-axi)

[Why](#why-this-exists) · [Quickstart](#quickstart) · [Agents](#use-with-your-agent) · [Coverage](#what-it-covers) · [Safety](#safety) · [Configuration](#configuration) · [Output](#output-and-exit-codes) · [Troubleshooting](#troubleshooting) · [Contributing](#contributing) · [Security](#security) · [License](#license)

## Why this exists

Hybrid Analysis is a malware sandbox whose API includes quotas, large artifacts and consuming reads.
Agents using the raw API must guess routes, limit responses and distinguish reads from irreversible effects.
hybrid-axi gives agents and the humans running them bounded TOON output, verified read contracts and useful next steps.
Named commands for sandbox submissions, YARA changes, consuming matches and selected malware downloads preview first and need the exact confirmation, and profile settings can refuse them.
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

An API key alone selects the environment profile, and no config file is needed.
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
| `api` | JSON reads of any API path and passthrough writes without preview | read/write | [Details](docs/commands.md#api-get) |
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

The API key's permissions decide reads and writes, and [profile settings](docs/configuration.md#profile-write-policy) only restrict them.
`writes.allowWrites: false` refuses every write, a `writes.operations` list allows only the operations it names, and `HYBRID_AXI_READ_ONLY=1` always wins.
`allowDownloads: false` refuses guarded downloads, which the write settings do not limit.
Named writes and guarded downloads preview first, then repeat with `--execute --confirm '<exact preview confirmation>'`.
[API passthrough writes](docs/behavior.md#api-passthrough-writes) need no preview and follow the same write setting as operation `api-write`.
Secret values that Hybrid Analysis returns stay redacted unless the file profile sets `showSecrets: true` or `HYBRID_AXI_SHOW_SECRETS=true` is set for the environment profile.
The API key is never shown, and your own secret inputs stay hidden in credential-named fields and in the error message of that write.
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
See [profile write policy](docs/configuration.md#profile-write-policy) for how profile selection affects writes and what `readOnly` reports.

| Environment variable | Purpose | Default |
|---|---|---|
| `HYBRID_AXI_API_KEY` | Default credential SecretRef | Unset |
| `HYBRID_AXI_ORIGIN` | Environment-profile origin; only `https://hybrid-analysis.com` is accepted | That origin |
| `HYBRID_AXI_CONFIG` | Config file selection | Platform config above |
| `HYBRID_AXI_PROFILE` | Named profile selection | Environment profile, configured default, then sole profile |
| `HYBRID_AXI_READ_ONLY` | `1`/`true` refuse named and passthrough API writes and guarded downloads. `0`/`false`/empty leave the decision to the profile and the API key. An invalid value stops every command except `--help` and `--version`. | Unset |
| `HYBRID_AXI_SHOW_SECRETS` | `1`/`true` show vendor secret values to the environment profile, and `0`/`false` hide them. Empty counts as unset. An invalid value stops every command except `--help` and `--version`. | Unset |
| `HYBRID_AXI_HOSTED` | Set by a hosting service to keep the earlier opt-in rules for writes and downloads and the reviewed routes of `api get`. A hosted run without a `showSecrets` setting prints as release 0.1.x did, and an explicit setting is followed. An invalid value stops every command except `--help` and `--version`. | Unset |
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
