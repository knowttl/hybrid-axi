# Configuration

Run `hybrid-axi setup` for a configuration template and its platform path.
Setup prints guidance without writing files or installing agent hooks.
Set `HYBRID_AXI_API_KEY` in the environment, or reference a private UTF-8 file with `"apiKey":{"file":"<absolute-path>"}` in a named profile.
Keys are never accepted in arguments or stored by the tool.
`hybrid-axi auth status` verifies availability and file protections without printing the key or contacting the API.
Auth status reports only the secret source kind (`env` or `file`).
Local home status (`home --offline` or unconfigured home) and auth status omit environment variable names, secret file paths and config paths from success, error and help output.
Their follow-up commands replace an explicit config path with `<path>`; substitute your selected config path before running them.
Configured live home resolves credentials for API reads and preserves explicit config/profile selectors in recovery commands.
See [startup behavior](behavior.md#startup) for home requests and executable identity.
`hybrid-axi profile list` lists configured profiles; `hybrid-axi config path` shows configuration and state locations.
Every command supports `--help`; profile commands also accept `--config <path>` and `--profile <name>`.

Config selection is `--config`, `HYBRID_AXI_CONFIG`, then the platform default.
Profile selection is `--profile`, `HYBRID_AXI_PROFILE`, a complete environment profile, the configured default, then the sole profile.
Explicit file-profile selection ignores environment profile fields; partial environment profiles fail.
Linux/macOS use absolute XDG config/state directories or `~/.config/hybrid-axi/config.json` and `~/.local/state/hybrid-axi`.
Windows uses APPDATA for config and LOCALAPPDATA for state, ignoring XDG.
Prepare config and secret files with current-user ownership and the [private-file protections](design.md#profiles-and-authentication), checked on every read.

The shipped [credential schema](../axi-credential.schema.json) describes one strict profile with an `x-secret` apiKey env/file SecretRef.
Unlike the shared credential standard's optional login storage, this tool excludes stored refs and provides no login or key issuance.

The public OpenAPI snapshots and their source URLs, versions, fetch dates and byte hashes are pinned in [inventory/specs.json](../inventory/specs.json).
Design research fetched public documentation only and made no API operation calls.
See [CONTRIBUTING.md](../CONTRIBUTING.md) for implementation conventions and offline verification requirements.

## Profile write policy

The API key's permissions decide reads and writes, and every profile setting below only restricts them.
A profile without settings, and the environment profile, can send every named write, passthrough write and guarded download the key allows.
`writes.allowWrites: false` refuses every named and passthrough write, including previews of named writes.
A `writes.operations` list, including an empty one, allows only the operation names it holds, and passthrough writes use `api-write`.
`allowWrites: true` without a list allows every write.
`allowDownloads: false` refuses the guarded downloads, which only read but save possible live malware.
`HYBRID_AXI_READ_ONLY=1` or `true` always wins and refuses named writes, passthrough writes and guarded downloads.
The `readOnly` field in `home` and `auth status` reports whether the profile can send no named write.
Preview, `--execute`, the exact `--confirm` value and the private journal stay required for named writes and guarded downloads.
An unknown nonempty value of `HYBRID_AXI_READ_ONLY`, `HYBRID_AXI_SHOW_SECRETS` or `HYBRID_AXI_HOSTED` stops every command, also `config path`, `profile list`, `auth status`, `setup` and `home`.
Only help and the version still answer: `--help`, `<command> --help`, `-v`, `-V` and `--version`.

### Hosted runs

A host that sets `HYBRID_AXI_HOSTED=1` keeps the earlier opt-in rules.
`api get` reaches only the reviewed JSON reads and prints them as their named commands do, whatever `showSecrets` says.
Unless `showSecrets` is `true`, it also hides credential-named fields that a named command prints, such as `webhook_url`.
`api post`, `put`, `patch` and `delete` accept the paths release 0.1.x accepted, also with a trailing slash or a semicolon, and send them as written.
Named writes and guarded downloads then need a file profile with `writes.allowWrites: true` and the operation name in `writes.operations`, environment profiles cannot write, and passthrough writes need a file profile.
A `writes` setting must then name both `allowWrites` and `operations`, as in release 0.1.x, and help prints the text of that release.

### Vendor secrets

Values that Hybrid Analysis returns under a credential-like field, such as `password` or `token`, and private keys or tokens inside text are replaced by `***redacted***`.
When the printed output holds such a value, its help says once how to show it.
A field left out by `--fields` or the row limit does not count.
In a hosted run (`HYBRID_AXI_HOSTED=1`) that does not set `showSecrets` to `true`, at least every value that release 0.1.x hid is hidden and no notice is added.
The rules of that release and the current rules each search the original text, and everything either finds is hidden.
In such a run a write refused with HTTP 401 or 403 leaves the vendor's own message out.
An explicit `false` hides exactly as no setting does, and `true` shows the values, also in a hosted run.
Set `"showSecrets": true` on a file profile, or `HYBRID_AXI_SHOW_SECRETS=true` for the environment profile, to show them in reads, in executed write results and in passthrough write results.
There is no CLI flag for it.
The API key, the `key/current` fields, write previews, errors and the journal stay redacted.
The API key is also hidden in every spelling that one or two of these encoders make: JSON escapes with a slash also written as `\/`, percent-encoding, and base64 or base64url, also inside longer base64 text.
Percent escapes match in any letter case, except that escapes in mixed case are not found under a second encoder.
Base64 applied twice, and three or more encoders in a row, are not searched.
The `key/current` fields are replaced by `***redacted***` without a notice, because showing secrets prints them the same way.
A value under such a field that is only `***redacted***` or the API key adds no notice, because showing secrets would print it the same way.

Your own secret inputs, such as `--document-password` or a credential-named field in a raw write `--body` or `--form`, are not secrets of the tool and follow a narrower rule.
An answer value is replaced by `***redacted***`, without a notice and also with `showSecrets: true`, when it stands under a credential-named field and holds such an input.
Field names are never changed, and the input is not searched for in other text, so with the password `infected` a verdict, path or URL that says `infected` stays readable.
The only text searched is the error message Hybrid Analysis returns for that same write, where the input is replaced as a whole word.
Encoded spellings of an input, such as base64 or JSON escapes, are not searched.
An input shorter than 8 characters stays readable in that message.
A hosted run that does not set `showSecrets` to `true` prints these inputs as release 0.1.x did.

## Environment overrides

The [README environment table](../README.md#configuration) lists every directly read runtime variable.
A profile's `apiKey.env` may name an additional credential variable.
`HYBRID_AXI_ORIGIN` accepts only `https://hybrid-analysis.com`; an origin without a nonblank API key is an incomplete environment profile.
`HYBRID_AXI_WRITE_LOG` must be a nonblank absolute path; its default is `writes.log` under the selected platform state directory.
On Windows, missing or relative APPDATA/LOCALAPPDATA fall back to `~/AppData/Roaming` and `~/AppData/Local`.
On Linux/macOS, relative XDG config/state bases are ignored.
Agent hook directories use separate environment rules described in [agent integration](agent-integration.md).

## Private files

On POSIX, config and secret files must be regular files owned by the current user.
Config must not be group/other writable; secrets require no group/other access, typically `chmod 600`.
On Windows, private files need protected DACLs limited to the current user, SYSTEM and Administrators.
Symlinks and reparse points are refused.
These checks run on every private-file read; see [authentication design](design.md#profiles-and-authentication).
