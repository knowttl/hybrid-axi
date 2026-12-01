# Safety

## Write gates

Guarded downloads, sandbox submissions, YARA changes and consuming hunting matches use the shared coordinator.
Enable only the needed operation names in a file profile's `writes.operations` and set `writes.allowWrites` to `true`.
The download names are `hash-download-bin`, `report-download-bin`, `report-download-dropped-files` and `report-download-memory`.
The submission names are `submitFile`, `submitUrl`, `submitDroppedFile` and `convertQuickScan`.
The hunting names are `yaraCreate`, `yaraUpdate`, `yaraDelete` and `huntingMatches`.
Environment profiles cannot enable writes, and forced read-only overrides file allowances.
Run the download without `--execute` to preview the exact profile, ID, type, destination and confirmation string without an HTTP request.
Then repeat it with `--execute --confirm '<exact preview confirmation>'` to send once after the private journal reserves the intent.
`--dry-run` explicitly selects preview and cannot accompany `--execute`.
Never replay an ambiguous outcome; inspect the journal and exact destination first.
See [guarded writes and artifact handling](design.md#guarded-writes-and-artifact-handling) for the coordinator's policy, confirmation, journal and recovery contracts.

## API passthrough writes

`api post`, `api put`, `api patch` and `api delete <path>` send one request to any path under `/api/v2`, or `/api/labs` with `--labs`.
They need no write scope, preview, `--confirm` or journal, and never pass through the shared coordinator.
`HYBRID_AXI_READ_ONLY=1` or `true` refuses them before credentials are resolved.
Environment-only profiles cannot send them; select a file profile.
They are never replayed; an ambiguous outcome must be checked before sending again.

## Operation matrix

| Family | Allowlisted operations | Additional requirement |
|---|---|---|
| Sample and malware artifacts | `hash-download-bin`, `report-download-bin`, `report-download-dropped-files`, `report-download-memory` | New explicit destination; may contain executable malware |
| Sandbox submissions | `submitFile`, `submitUrl`, `submitDroppedFile`, `convertQuickScan` | Exact sample/URL/report and supported environment where applicable; community visibility |
| YARA rules | `yaraCreate`, `yaraUpdate`, `yaraDelete` | Exact rule/body; update/delete read current state again before sending |
| Consuming matches | `huntingMatches` | Account-wide across all rules; returned entries irreversibly marked delivered |

Preview also requires the operation's configured write scope.
YARA update/delete previews read current rule state; download and consuming-match previews make no HTTP request.
There is no environment allow-write gate.
`HYBRID_AXI_READ_ONLY=1` or `true` forces read-only for named and passthrough writes; unknown nonempty values fail closed.
A complete environment profile always remains read-only.

## Read exceptions and artifacts

Quick-scan file and URL reads transmit the supplied sample or URL even under read-only policy.
They are never automatically replayed.
Normal report artifacts are reads; `bin`, `dropped-files` and `memory` require the write gates above.
Downloads may contain executable malware.
Save only; do not extract or execute.
Upstream gzip/ZIP delivery does not guarantee password protection; bytes are saved unchanged.
Output files must be new and private; binary contents never enter stdout or the journal.

## Permissions and recovery

Local allowlists constrain the CLI; they do not grant Hybrid Analysis API permissions.
See the [operation ledger](design.md#complete-operation-ledger) for reviewed API classifications and the [doctor guide](behavior.md#doctor-and-quota) for probe limits.
A private journal records redacted intent before sending a named write and records the outcome afterward.
Journal failure blocks named writes.
Reconcile ambiguous named writes using the audit ID, journal and known result IDs or destination.
For ambiguous passthrough writes, check the target or known result IDs before sending again.
Never replay an unresolved write.
Credentials use environment/private-file SecretRefs; see [configuration](configuration.md).
