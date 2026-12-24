# Safety

## Write gates

Guarded downloads, sandbox submissions, YARA changes and consuming hunting matches use the shared coordinator.
The API key's permissions decide, and a profile can restrict writes with `writes.allowWrites: false` or a `writes.operations` list of the names below.
The download names are `hash-download-bin`, `report-download-bin`, `report-download-dropped-files` and `report-download-memory`.
The submission names are `submitFile`, `submitUrl`, `submitDroppedFile` and `convertQuickScan`.
The hunting names are `yaraCreate`, `yaraUpdate`, `yaraDelete` and `huntingMatches`.
Guarded downloads follow `allowDownloads` instead, and forced read-only refuses all of them.
Run the download without `--execute` to preview the exact profile, ID, type, destination and confirmation string without an HTTP request.
Then repeat it with `--execute --confirm '<exact preview confirmation>'` to send once after the private journal reserves the intent.
`--dry-run` explicitly selects preview and cannot accompany `--execute`.
Never replay an ambiguous outcome; inspect the journal and exact destination first.
See [guarded writes and artifact handling](design.md#guarded-writes-and-artifact-handling) for the coordinator's policy, confirmation, journal and recovery contracts.

## API passthrough writes

[API passthrough writes](behavior.md#api-passthrough-writes) require no preview, confirmation, approval hook or journal.
See [profile write policy](configuration.md#profile-write-policy) for the `api-write` restriction and forced read-only settings.

## Operation matrix

| Family | Allowlisted operations | Additional requirement |
|---|---|---|
| Sample and malware artifacts | `hash-download-bin`, `report-download-bin`, `report-download-dropped-files`, `report-download-memory` | New explicit destination; may contain executable malware |
| Sandbox submissions | `submitFile`, `submitUrl`, `submitDroppedFile`, `convertQuickScan` | Exact sample/URL/report and supported environment where applicable; community visibility |
| YARA rules | `yaraCreate`, `yaraUpdate`, `yaraDelete` | Exact rule/body; update/delete read current state again before sending |
| Consuming matches | `huntingMatches` | Account-wide across all rules; returned entries irreversibly marked delivered |

Preview is refused too when the profile's setting refuses the operation.
YARA update/delete previews read current rule state; download and consuming-match previews make no HTTP request.
There is no environment allow-write gate.

## Read exceptions and artifacts

Quick-scan file and URL reads transmit the supplied sample or URL even under read-only policy.
They are never automatically replayed.
Normal report artifacts are reads, and `bin`, `dropped-files` and `memory` are guarded downloads with the preview and confirmation above.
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
