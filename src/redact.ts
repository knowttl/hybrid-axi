import { randomUUID } from "node:crypto";

export const REDACTED = "***redacted***";
// A hidden vendor value stays this symbol, or this per-process text inside a
// string, until the output sink prints it. Field selection and truncation see
// it, so the notice follows what is printed and no vendor text can imitate it.
export const HIDDEN: unique symbol = Symbol("hidden");
export const HIDDEN_TEXT = `\uE000${randomUUID()}\uE001`;

// Cuts at most `limit` printed characters without splitting a marker. A
// hidden marker counts as the REDACTED text it prints as.
export function cut(text: string, limit: number): string {
  let printed = 0;
  let end = 0;
  for (const [index, part] of text.split(HIDDEN_TEXT).entries()) {
    if (index > 0) {
      if (printed + REDACTED.length > limit) return text.slice(0, end);
      printed += REDACTED.length;
      end += HIDDEN_TEXT.length;
    }
    if (part.length > limit - printed) {
      let stop = limit - printed;
      const start = part.lastIndexOf(REDACTED, stop - 1);
      if (start !== -1 && start + REDACTED.length > stop) stop = start;
      return text.slice(0, end + stop);
    }
    printed += part.length;
    end += part.length;
  }
  return text;
}

// The length of a string as it will be printed.
export const printedLength = (text: string): number => text.split(HIDDEN_TEXT).join(REDACTED).length;

// Raw reads show every field the vendor returns except values whose field
// name marks them as a credential.
const CREDENTIAL_FIELD = /password|passwd|pass.?phrase|secret|token|api.?key|access.?key|private.?key|credential|authorization|cookie|connection.?string|accountkey|sas.?token|webhook.?url|jaas|hmac.?key|signing.?key|bearer|jwt|(?:^|[_-])(?:cert|certificate|pem)$/i;
const CLIENT_ID_FIELD = /^client.?id$/i;
const KEY_MATERIAL = /-----BEGIN [A-Z0-9 ]+-----/;

// `apiKeyRoute` is the key/current route, where the fields `key` and `api_key`
// are the API key itself and `user` is its owner, which is never printed.
// Elsewhere they are ordinary fields. A hidden vendor value becomes HIDDEN, and
// the API key becomes REDACTED because it is no vendor secret. The key route hides
// these fields with showSecrets on too, so there they are REDACTED without a notice.
export function redactCredentialFields(value: unknown, apiKeyRoute = false): unknown {
  const hidden = apiKeyRoute ? REDACTED : HIDDEN;
  if (value === HIDDEN) return hidden;
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return value.map((child) => redactCredentialFields(child, apiKeyRoute));
  if (typeof value === "string") return KEY_MATERIAL.test(value) ? hidden : value;
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    const holdsValue = (child: unknown): boolean => child !== null && typeof child !== "boolean" && typeof child !== "number";
    const paired = entries.some(([key, child]) => CREDENTIAL_FIELD.test(key) && holdsValue(child));
    return Object.fromEntries(entries.filter(([key]) => !apiKeyRoute || !/^user$/i.test(key)).map(([key, child]) => {
      if (apiKeyRoute && /^(?:key|api[_-]?key)$/i.test(key) && holdsValue(child)) return [key, REDACTED];
      if ((CREDENTIAL_FIELD.test(key) || paired && CLIENT_ID_FIELD.test(key)) && holdsValue(child)) return [key, child === REDACTED ? REDACTED : hidden];
      return [key, redactCredentialFields(child, apiKeyRoute)];
    }));
  }
  return value;
}

// The caller's own secret inputs, such as a document password or a
// credential-named field in a raw write body, which an answer can echo.
export function callerSecrets(value: unknown, secret = false): string[] {
  if (typeof value === "string") return secret ? [value] : [];
  if (Array.isArray(value)) return value.flatMap((child) => callerSecrets(child, secret));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([key, child]) => callerSecrets(child, secret || CREDENTIAL_FIELD.test(key)));
  return [];
}

// Shorter keys would also match ordinary base64 text, and shorter caller inputs ordinary words.
const MIN_ENCODED_SECRET = 8;

// One pass per private-key block: a BEGIN without a later END ends the search,
// because no later BEGIN can find an END either.
function privateKeySpans(text: string): Place[] {
  if (!text.includes("-----BEGIN ")) return [];
  const begin = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g;
  const close = /-----END (?:[A-Z]+ )*PRIVATE KEY-----/g;
  const places: Place[] = [];
  for (let match = begin.exec(text); match !== null; match = begin.exec(text)) {
    close.lastIndex = begin.lastIndex;
    if (!close.test(text)) break;
    places.push([match.index, close.lastIndex]);
    begin.lastIndex = close.lastIndex;
  }
  return places;
}

export function redactPrivateKeys(text: string, marker = REDACTED): string {
  return replaceSpans(text, privateKeySpans(text).map(([from, to]) => [from, to, marker]));
}

const isWord = (code: number): boolean => code >= 48 && code <= 57 || code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 95;
const isRun = (code: number): boolean => isWord(code) || code === 45;

// Finds what /\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g matched, in linear time: the
// run ends and the last word character are computed once, so no start rescans.
function jwtSpans(text: string): Place[] {
  if (!text.includes("eyJ")) return [];
  const n = text.length;
  const run = new Int32Array(n + 1);
  const lastWord = new Int32Array(n + 1);
  run[n] = n;
  for (let index = n - 1; index >= 0; index--) {
    run[index] = !isRun(text.charCodeAt(index)) ? index : index + 1 < n && isRun(text.charCodeAt(index + 1)) ? run[index + 1]! : index + 1;
  }
  let last = -1;
  for (let index = 0; index < n; index++) {
    if (isWord(text.charCodeAt(index))) last = index;
    lastWord[index] = last;
  }
  const start = /\beyJ/g;
  const spans: Place[] = [];
  for (let match = start.exec(text); match !== null; match = start.exec(text)) {
    const first = match.index + 3;
    const firstEnd = run[first]!;
    if (firstEnd === first || text[firstEnd] !== ".") continue;
    const second = firstEnd + 1;
    const secondEnd = run[second]!;
    if (secondEnd === second || text[secondEnd] !== ".") continue;
    const third = secondEnd + 1;
    const thirdEnd = run[third]!;
    if (thirdEnd === third || lastWord[thirdEnd - 1]! < third) continue;
    const stop = lastWord[thirdEnd - 1]! + 1;
    spans.push([match.index, stop]);
    start.lastIndex = stop;
  }
  return spans;
}

export function redactJwts(text: string, marker = REDACTED): string {
  return replaceSpans(text, jwtSpans(text).map(([from, to]) => [from, to, marker]));
}

// The value after a name, such as the one in AccountKey=<value>.
const valueSpans = (pattern: RegExp) => (text: string): Place[] =>
  [...text.matchAll(pattern)].map(({ 0: match, 1: prefix, index }) => [index + prefix!.length, index + match.length]);

const PATTERNS = [privateKeySpans, valueSpans(/(\bAccountKey=)[^;\s]+/gi), valueSpans(/([?&]sig=)[^&\s]+/gi)] as const;
// Release 0.1.x searched in this order, and a hosted run that does not show secrets keeps it.
const LEGACY_PATTERNS = [privateKeySpans, jwtSpans, ...PATTERNS.slice(1)] as const;

// Stands for hidden text in the rules that search next. It has the length of that text, so every place they find is a place in the original.
const MASK = "\uF8FE";
const ALL_MASKED = new RegExp(`^${MASK}+$`);
function mask(text: string, places: readonly (Place | Span)[]): string {
  let result = "", end = 0;
  for (const [from, to] of [...places].sort((a, b) => a[0] - b[0])) {
    if (to <= end) continue;
    result += text.slice(end, Math.max(end, from)) + MASK.repeat(to - Math.max(end, from));
    end = to;
  }
  return result + text.slice(end);
}

// A form to find in text. Its percent escapes match with their hex digits in
// any case, every other character exactly. The search looks for the longest
// part without such digits, so the text itself is never rewritten to match.
type Form = { text: string; anyCase: Set<number>; anchor: string; offset: number };

function compileForm(text: string): Form {
  const anyCase = new Set<number>();
  for (const { index } of text.matchAll(/%[0-9a-f]{2}/gi)) {
    for (const at of [index + 1, index + 2]) if (/[a-f]/i.test(text[at]!)) anyCase.add(at);
  }
  let offset = 0, length = 0;
  for (let start = 0, at = 0; at <= text.length; at++) {
    if (at < text.length && !anyCase.has(at)) continue;
    if (at - start > length) { offset = start; length = at - start; }
    start = at + 1;
  }
  return { text, anyCase, anchor: text.slice(offset, offset + length), offset };
}

// Whether the form stands at this place in the text.
function formAt(text: string, at: number, form: Form): boolean {
  if (at < 0 || at + form.text.length > text.length) return false;
  for (let index = 0; index < form.text.length; index++) {
    const found = text[at + index]!, wanted = form.text[index]!;
    if (found !== wanted && !(form.anyCase.has(index) && found.toLowerCase() === wanted.toLowerCase())) return false;
  }
  return true;
}

function indexOfForm(text: string, form: Form, from: number): number {
  for (let at = text.indexOf(form.anchor, from + form.offset); at !== -1; at = text.indexOf(form.anchor, at + 1)) {
    if (formAt(text, at - form.offset, form)) return at - form.offset;
  }
  return -1;
}

// Every match of every form, as spans to hide.
function formSpans(text: string, forms: readonly Form[]): Span[] {
  const spans: Span[] = [];
  for (const form of forms) {
    for (let at = indexOfForm(text, form, 0); at !== -1; at = indexOfForm(text, form, at + 1)) spans.push([at, at + form.text.length, REDACTED]);
  }
  return spans;
}

type Place = [number, number];
// A span to hide and its marker. Spans that overlap are hidden together, so a key that starts or
// contains another one, or a JWT around a key, never leaves a part behind. Spans that only touch keep
// one marker each. A group that holds the API key prints REDACTED, because showing secrets would too,
// unless a wider vendor value stands around the key.
type Span = [from: number, to: number, marker: string, wider?: true];

function replaceSpans(text: string, spans: Span[]): string {
  if (!spans.length) return text;
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let result = "", cursor = 0, [start, end, marker, wide] = spans[0]!;
  for (const [from, to, mark, wider] of spans) {
    if (from < end) {
      end = Math.max(end, to);
      if (wider || mark === REDACTED && !wide) marker = mark;
      wide ||= wider;
      continue;
    }
    result += text.slice(cursor, start) + marker;
    cursor = end;
    [start, end, marker, wide] = [from, to, mark, wider];
  }
  return result + text.slice(cursor, start) + marker + text.slice(end);
}

// JSON escapes, with a slash also written as \\/, alone and together.
function escapedForms(text: string): string[] {
  const json = JSON.stringify(text).slice(1, -1);
  return [json, text.replaceAll("/", "\\/"), json.replaceAll("/", "\\/")];
}

// In both letter cases, because a second encoder makes different text from each. A last escape matches in any case.
function percentForms(text: string): string[] {
  if (!text.isWellFormed()) return [];
  const upper = encodeURIComponent(text);
  return [...new Set([upper, upper.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase())])];
}

// base64 and base64url, exact and as the stable core of each of the three byte alignments inside longer base64 text.
function base64Forms(text: string): string[] {
  if (text.length < MIN_ENCODED_SECRET) return [];
  const bytes = Buffer.from(text);
  // The exact forms also cover the last character, which the cores leave out.
  const forms = [bytes.toString("base64").replace(/=+$/, "")];
  for (const offset of [0, 1, 2]) {
    forms.push(Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64")
      .slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + bytes.length) * 8) / 6)));
  }
  return forms.flatMap((form) => [form, form.replaceAll("+", "-").replaceAll("/", "_")]);
}

const ENCODERS = [escapedForms, percentForms, base64Forms] as const;

// One registry follows a credential through output, diagnostics and journal metadata.
export class SecretRedactor {
  private readonly secrets = new Set<string>();
  private readonly callers = new Set<string>();
  private longestFirst: Form[] | undefined;
  // The spellings release 0.1.x registered. A spelling added here can stop one of that release's
  // patterns from matching, so newer ones belong only in `secrets`.
  private readonly legacySecrets = new Set<string>();
  // Set when a vendor value was replaced, so a read can say how to show it.
  hidden = false;
  // A hosted run that does not show secrets drops every user and api_key field and hides at least what release 0.1.x hid.
  legacy = false;

  // Every spelling of the key that one or two encoders make, such as a percent-encoded
  // base64 form or base64 of a JSON-escaped key in a JWT payload. Base64 applied twice is left out.
  add(secret: string | undefined): void {
    if (!secret) return;
    for (const form of [secret, JSON.stringify(secret).slice(1, -1), ...percentForms(secret)]) this.legacySecrets.add(form);
    this.secrets.add(secret);
    for (const first of ENCODERS) {
      for (const once of first(secret)) {
        this.secrets.add(once);
        for (const second of ENCODERS) {
          if (first !== base64Forms || second !== base64Forms) for (const twice of second(once)) this.secrets.add(twice);
        }
      }
    }
    this.longestFirst = undefined;
  }

  // The caller's own inputs are no key: a value is hidden only when it
  // stands under a credential-named field, object keys are never touched, and running text
  // only in the vendor's error message of the same write, through callerText.
  addCaller(values: readonly string[]): void {
    for (const value of values) if (value) this.callers.add(value);
  }

  // REDACTED for a credential-named field that holds the caller's own input, without a notice.
  private caller(key: string | undefined, value: string): string | undefined {
    if (key !== undefined && CREDENTIAL_FIELD.test(key) && [...this.callers].some((secret) => value.includes(secret))) return REDACTED;
    return undefined;
  }

  // Hides the caller's inputs as whole words, for the vendor's error message of the same write.
  // All spans are found first, and a placeholder already in the text is one of them, so an input
  // such as "redacted" cannot damage it.
  callerText(text: string): string {
    const spans: Span[] = [];
    for (const secret of [REDACTED, ...this.callers]) {
      if (secret.length < MIN_ENCODED_SECRET) continue;
      for (let at = text.indexOf(secret); at !== -1; at = text.indexOf(secret, at + 1)) {
        const end = at + secret.length;
        if (secret === REDACTED || !(at > 0 && isWord(text.charCodeAt(at - 1)) || end < text.length && isWord(text.charCodeAt(end)))) spans.push([at, end, REDACTED]);
      }
    }
    return replaceSpans(text, spans);
  }

  text(value: string): string {
    return replaceSpans(value, this.keySpans(value));
  }

  // vendorJwt, when given, is the marker for every JWT without the key, so the text is searched for tokens once.
  private keySpans(value: string, vendorJwt?: string): Span[] {
    const forms = this.longestFirst ??= [...this.secrets].sort((a, b) => b.length - a.length).map(compileForm);
    if (!forms.length && vendorJwt === undefined) return [];
    const spans = formSpans(value, forms);
    const jwts = jwtSpans(value);
    if (!jwts.length) return spans;
    // A JWT that a key span touches is hidden whole with it, so no part of either is printed.
    // The key spans are merged in order, and one sweep over them and the ordered JWTs finds every overlap.
    const keys: [number, number][] = [];
    for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
      const last = keys.at(-1);
      if (last && start < last[1]) last[1] = Math.max(last[1], end);
      else keys.push([start, end]);
    }
    let index = 0;
    for (const [from, to] of jwts) {
      while (index < keys.length && keys[index]![1] <= from) index++;
      if (index < keys.length && keys[index]![0] < to) spans.push([from, to, REDACTED]);
      else if (vendorJwt !== undefined) spans.push([from, to, vendorJwt]);
    }
    return spans;
  }

  // Every rule searches the original text, so no rule can take away text another one needs. The patterns also
  // run in turn on masked text, because a hidden key can hold the character that would end a vendor value.
  private vendorSpans(value: string): Span[] {
    const spans = this.keySpans(value, HIDDEN_TEXT);
    let masked = mask(value, spans);
    const add = (places: readonly Place[]): void => {
      for (const [from, to] of places) {
        const found = masked.slice(from, to);
        // A value that is already only a placeholder, such as the API key, is printed the same with showSecrets on.
        if (found !== REDACTED && found !== HIDDEN_TEXT && !ALL_MASKED.test(found)) spans.push([from, to, HIDDEN_TEXT, true]);
      }
    };
    for (const find of PATTERNS) {
      const places = find(masked);
      add(places);
      masked = mask(masked, places);
    }
    for (const find of PATTERNS) add(find(value));
    if (this.legacy) for (const [from, to] of this.legacyPlaces(value)) spans.push([from, to, HIDDEN_TEXT]);
    return spans;
  }

  // Finds what release 0.1.x hid: its registered spellings with the longest first, then its patterns, each in what the earlier ones left.
  private legacyPlaces(value: string): Place[] {
    const places: Place[] = [];
    let masked = value;
    for (const form of [...this.legacySecrets].sort((a, b) => b.length - a.length)) {
      const found: Place[] = [];
      for (let at = masked.indexOf(form); at !== -1; at = masked.indexOf(form, at + form.length)) found.push([at, at + form.length]);
      for (const place of found) places.push(place);
      if (found.length) masked = mask(masked, found);
    }
    for (const find of LEGACY_PATTERNS) {
      const found = find(masked);
      for (const place of found) places.push(place);
      masked = mask(masked, found);
    }
    return places;
  }

  value(value: unknown): unknown {
    if (typeof value === "string") return this.text(value);
    if (Array.isArray(value)) return value.map((child) => this.value(child));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [this.text(key), this.value(child)]));
    return value;
  }

  // Marks vendor secrets without printing them: the output sink calls print.
  mark(value: unknown): unknown {
    // Artifact bytes are opaque and are saved unchanged, never printed as metadata.
    if (value instanceof Uint8Array || value === HIDDEN) return value;
    if (typeof value === "string") return this.markText(value);
    if (Array.isArray(value)) return value.map((child) => this.mark(child));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !this.legacy || !LEGACY_DROPPED_FIELD.test(key))
      // Field names follow every rule in a hosted run, because hiding a key can move text past an error's length cut into view.
      .map(([key, child]) => [this.legacy ? this.markText(key) : this.text(key), this.markField(key, child)]));
    return value;
  }

  private markText(value: string, key?: string): string {
    const caller = this.caller(key, value);
    if (caller !== undefined) return caller;
    return replaceSpans(value, this.vendorSpans(value));
  }

  // A vendor secret field is hidden with the notice, unless showing secrets would print it the same.
  private markField(key: string, child: unknown): unknown {
    if (typeof child === "string" && (VENDOR_SECRET_FIELD.test(key) || API_KEY_FIELD.test(key))) {
      const shown = this.caller(key, child) ?? this.text(child);
      // Only a value that is exactly the placeholder prints the same with showSecrets on.
      return shown === REDACTED ? REDACTED : HIDDEN;
    }
    if (VENDOR_SECRET_FIELD.test(key) || API_KEY_FIELD.test(key)) return HIDDEN;
    return typeof child === "string" ? this.markText(child, key) : this.mark(child);
  }

  // Prints marked values as REDACTED and records that the printed output hides one.
  print(value: unknown): unknown {
    if (value === HIDDEN) {
      this.hidden = true;
      return REDACTED;
    }
    if (value instanceof Uint8Array) return value;
    if (typeof value === "string") return this.printText(value);
    if (Array.isArray(value)) return value.map((child) => this.print(child));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value)
      .map(([key, child]) => [this.printText(key), typeof child === "string" ? this.printText(child, key) : this.print(child)]));
    return value;
  }

  private printText(value: string, key?: string): string {
    const caller = this.caller(key, value);
    if (caller !== undefined) return caller;
    if (!value.includes(HIDDEN_TEXT)) return this.text(value);
    this.hidden = true;
    return this.text(value.split(HIDDEN_TEXT).join(REDACTED));
  }

  payload(value: unknown): unknown {
    return this.print(this.mark(value));
  }

  // Output with showSecrets on still hides the API key. The key/current route hides its own fields.
  shown(value: unknown): unknown {
    if (value instanceof Uint8Array) return value;
    if (value === HIDDEN) return REDACTED;
    if (typeof value === "string") return this.shownText(value);
    if (Array.isArray(value)) return value.map((child) => this.shown(child));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value)
      .map(([key, child]) => [this.text(key), typeof child === "string" ? this.shownText(child, key) : this.shown(child)]));
    return value;
  }

  private shownText(value: string, key?: string): string {
    return this.caller(key, value) ?? this.text(value.split(HIDDEN_TEXT).join(REDACTED));
  }
}

const LEGACY_DROPPED_FIELD = /^(?:api[_-]?key|user)$/i;
const API_KEY_FIELD = /^api[_-]?key$/i;
const VENDOR_SECRET_FIELD = /^(?:password|document[_-]?password|secret|access[_-]?key|secret[_-]?key|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|authorization|cookie|set-cookie|private[_-]?key|accountkey|sas[_-]?token)$/i;

export const SECRETS_HIDDEN = "Hybrid Analysis returned secret values that are replaced by ***redacted***. Set showSecrets: true in the file profile, or HYBRID_AXI_SHOW_SECRETS=true for an environment profile, to show them";
