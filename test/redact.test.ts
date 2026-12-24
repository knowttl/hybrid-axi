import { expect, test } from "vitest";
import { redactCredentialFields, redactJwts, redactPrivateKeys, SecretRedactor } from "../src/redact.js";

test("redacts raw, JSON escaped and URL encoded secrets throughout metadata", () => {
  const secret = 'synthetic/"key\\with?delimiters';
  const redactor = new SecretRedactor();
  redactor.add(secret);
  const values = [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret),
    encodeURIComponent(secret).replace(/%[A-F0-9]{2}/g, (match) => match.toLowerCase())];
  expect(redactor.value({ preview: values, help: values, headers: values, filename: secret, path: secret, audit: { [secret]: secret } }))
    .toEqual({ preview: values.map(() => "***redacted***"), help: values.map(() => "***redacted***"), headers: values.map(() => "***redacted***"), filename: "***redacted***", path: "***redacted***", audit: { "***redacted***": "***redacted***" } });
});

test("a hosted run without showSecrets omits every api_key and user field, as release 0.1.x did", () => {
  const redactor = new SecretRedactor();
  redactor.legacy = true;
  expect(redactor.payload({ api_key: "synthetic-upstream-key", user: { email: "synthetic@example.invalid", name: "Synthetic User" },
    auth_level_name: "restricted", unknown: { apiKey: "synthetic-nested-key", user: { id: "private" }, preserved: true } }))
    .toEqual({ auth_level_name: "restricted", unknown: { preserved: true } });
});

test("outside a hosted run a foreign api_key is a hidden vendor secret and user fields stay", () => {
  const redactor = new SecretRedactor();
  expect(redactor.payload({ api_key: "synthetic-upstream-key", process_list: [{ user: "synthetic-analyst", name: "synthetic.exe" }] }))
    .toEqual({ api_key: "***redacted***", process_list: [{ user: "synthetic-analyst", name: "synthetic.exe" }] });
  expect(redactor.hidden).toBe(true);
  expect(redactor.shown({ api_key: "synthetic-upstream-key", user: "synthetic-analyst" })).toEqual({ api_key: "synthetic-upstream-key", user: "synthetic-analyst" });
});

test("the key/current route drops user and redacts its key fields", () => {
  expect(redactCredentialFields({ key: "synthetic-new-key", api_key: "synthetic-new-key", user: { email: "synthetic@example.invalid" }, auth_level_name: "default" }, true))
    .toEqual({ key: "***redacted***", api_key: "***redacted***", auth_level_name: "default" });
});

test("unknown Labs fields retain useful data while scrubbing sensitive names and value patterns", () => {
  const redactor = new SecretRedactor();
  expect(redactor.payload({ newField: { token: "synthetic-token", authorization: "synthetic-header", password: "synthetic-password", verdict: "unknown" },
    note: "AccountKey=synthetic-account; https://example.invalid?sig=synthetic-signature", pem: "-----BEGIN PRIVATE KEY-----synthetic-----END PRIVATE KEY-----" }))
    .toEqual({ newField: { token: "***redacted***", authorization: "***redacted***", password: "***redacted***", verdict: "unknown" },
      note: "AccountKey=***redacted***; https://example.invalid?sig=***redacted***", pem: "***redacted***" });
});

// The patterns src/redact.ts used before the linear passes, kept here as the reference.
const previousPrivateKeys = (text: string) => text.replace(/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z]+ )*PRIVATE KEY-----/g, "***redacted***");
const previousJwts = (text: string) => text.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "***redacted***");
const pieces = ["eyJ", "EYJ", "a", "Z9", "-", "_", ".", "..", " ", "\n", "=", "\"", "-----BEGIN PRIVATE KEY-----", "-----BEGIN RSA PRIVATE KEY-----",
  "-----END PRIVATE KEY-----", "-----END RSA PRIVATE KEY-----", "-----BEGIN CERTIFICATE-----"];

test("the linear private-key and token passes redact exactly what the previous patterns redacted", () => {
  let seed = 20261223;
  const random = (limit: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % limit; };
  for (let round = 0; round < 20000; round++) {
    let text = "";
    for (let index = 1 + random(24); index > 0; index--) text += pieces[random(pieces.length)];
    expect(redactPrivateKeys(text), JSON.stringify(text)).toBe(previousPrivateKeys(text));
    expect(redactJwts(text), JSON.stringify(text)).toBe(previousJwts(text));
  }
});

test("private-key and token redaction stays linear on long hostile input", () => {
  const inputs = ["eyJa.".repeat(40000), "-eyJ".repeat(40000), "eyJa.b.".concat("-".repeat(80000)), "-----BEGIN PRIVATE KEY-----".repeat(20000)];
  const redactor = new SecretRedactor();
  for (const input of inputs) {
    const started = performance.now();
    redactor.payload(input);
    expect(performance.now() - started, input.slice(0, 40)).toBeLessThan(1000);
  }
});

test("text redaction with many registered secrets reuses one sorted list", () => {
  const redactor = new SecretRedactor();
  const values = Array.from({ length: 4000 }, (_, index) => `synthetic-speed-secret-${index}-value`);
  for (const value of values) redactor.add(value);
  redactor.text("x");
  // The unit is one replacement pass over more strings than were registered, so machine load cancels out.
  // Sorting the list on every call costs about ten such passes.
  const list = values.flatMap((value) => Array.from({ length: 10 }, (_, index) => `${value}${"z".repeat(index)}`));
  const unit = performance.now();
  for (let call = 0; call < 1000; call++) { let text = "x"; for (const secret of list) if (text.includes(secret)) text = text.split(secret).join("***redacted***"); }
  const pass = performance.now() - unit;
  const started = performance.now();
  for (let call = 0; call < 1000; call++) redactor.text("x");
  expect(performance.now() - started).toBeLessThan(3 * pass);
  expect(redactor.text("synthetic-speed-secret-3999-value")).toBe("***redacted***");
}, 60_000);

test("the API key is hidden after any percent prefix, plain, base64 and with escapes in any case", () => {
  const key = "abc?def>ghi";
  const redactor = new SecretRedactor();
  redactor.add(key);
  const upper = encodeURIComponent(key);
  const base64 = Buffer.from(key).toString("base64").replace(/=+$/, "");
  const forms = [key, upper, upper.toLowerCase(), "abc%3Fdef%3eghi", "abc%3fdef%3Eghi", base64, base64.replaceAll("+", "-").replaceAll("/", "_")];
  for (const prefix of ["", "%", "%2", "%2f", "%%", "100%a"]) {
    for (const form of forms) expect(redactor.text(`${prefix}${form} tail`), `${prefix}${form}`).toBe(`${prefix}***redacted*** tail`);
  }
});

test("a JWT that carries the API key is hidden whole", () => {
  const key = "synthetic-jwt-carried-key";
  const redactor = new SecretRedactor();
  redactor.add(key);
  const part = (value: string) => Buffer.from(value).toString("base64url");
  const jwt = `eyJ${part('{"alg":"none"}').slice(3)}.${part(`{"sub":"${key}"}`)}.${part("synthetic-signature")}`;
  expect(redactor.text(`before ${jwt} after`)).toBe("before ***redacted*** after");
  const plain = `eyJ${part('{"alg":"none"}').slice(3)}.${part('{"sub":"other"}')}.${part("synthetic-signature")}`;
  expect(redactor.text(plain)).toBe(plain);
});

test("a key with a slash is hidden when JSON writes it as \\/, alone and with other escapes", () => {
  const key = 'synthetic/key"with/slash';
  const redactor = new SecretRedactor();
  redactor.add(key);
  for (const spelling of ["synthetic\\/key\"with\\/slash", "synthetic\\/key\\\"with\\/slash"]) {
    expect(redactor.text(`{"note":"${spelling}"}`), spelling).toBe('{"note":"***redacted***"}');
  }
});

test("a JWT whose payload holds the key with JSON escapes is hidden whole, also in base64 text", () => {
  const key = 'synthetic/jwt"escaped/key';
  const redactor = new SecretRedactor();
  redactor.add(key);
  const part = (value: string) => Buffer.from(value).toString("base64url");
  for (const payload of [JSON.stringify({ sub: key }), JSON.stringify({ sub: key }).replaceAll("/", "\\/")]) {
    const jwt = `eyJ${part('{"alg":"none"}').slice(3)}.${part(payload)}.${part("synthetic-signature")}`;
    expect(redactor.text(`before ${jwt} after`), payload).toBe("before ***redacted*** after");
    const base64 = Buffer.from(`x${payload}`).toString("base64");
    expect(redactor.text(base64), payload).not.toContain(base64.slice(8, -8));
  }
});

test("JWT spans and key spans are hidden together, so a key around a JWT leaves nothing", () => {
  const redactor = new SecretRedactor();
  redactor.add("12345678");
  redactor.add("syn-eyJ-12345678");
  expect(redactor.text("a syn-eyJ-12345678.bbb.ccc b")).toBe("a ***redacted*** b");
  expect(redactor.text("a eyJ-12345678.bbb.ccc syn-eyJ-12345678 b")).toBe("a ***redacted*** ***redacted*** b");
});

test("one pass marks a JWT without the key as hidden and a JWT with the key as the key", async () => {
  const { HIDDEN_TEXT } = await import("../src/redact.js");
  const redactor = new SecretRedactor();
  redactor.add("synthetic-own-key-1234");
  const part = (value: string) => Buffer.from(value).toString("base64url");
  const own = `eyJ${part('{"alg":"none"}').slice(3)}.${part('{"sub":"synthetic-own-key-1234"}')}.c2ln`;
  const vendor = `eyJ${part('{"alg":"none"}').slice(3)}.${part('{"sub":"vendor"}')}.c2ln`;
  expect(redactor.mark(`${own} ${vendor}`)).toBe(`***redacted*** ${HIDDEN_TEXT}`);
});

test("a JWT that only overlaps a key span is hidden whole with it", () => {
  const redactor = new SecretRedactor();
  redactor.add("pre-eyJhbGci");
  expect(redactor.text("a pre-eyJhbGci.payload123.sig456 b")).toBe("a ***redacted*** b");
  const tail = new SecretRedactor();
  tail.add("sig456-tail-key");
  expect(tail.text("a eyJhbGci.payload123.sig456-tail-key b")).toBe("a ***redacted*** b");
});

test("many JWTs that carry the key take linear time", () => {
  const redactor = new SecretRedactor();
  redactor.add("synthetic-jwt-key-1234");
  const text = Array.from({ length: 32_000 }, () => "eyJhbGci.synthetic-jwt-key-1234.c2ln").join(" ");
  const best = (run: () => unknown) => {
    let fastest = Infinity;
    for (let round = 0; round < 5; round++) {
      const started = performance.now();
      run();
      fastest = Math.min(fastest, performance.now() - started);
    }
    return fastest;
  };
  // The unit is the linear token pass over the same text, so machine load cancels out.
  // One sweep takes about two such passes, and checking every key span against every token took about fifty.
  const unit = best(() => redactJwts(text));
  expect(redactor.text(text)).not.toContain("eyJ");
  expect(best(() => redactor.text(text))).toBeLessThan(10 * unit);
}, 60_000);

// An independent list of the encoders the key may pass through, applied once or twice. Base64 twice is left out.
const escapes = (text: string) => {
  const json = JSON.stringify(text).slice(1, -1);
  return [json, text.split("/").join("\\/"), json.split("/").join("\\/")];
};
const percent = (text: string) => [encodeURIComponent(text)];
const base64 = (text: string) => {
  const exact = Buffer.from(text, "utf8").toString("base64").replace(/=+$/, "");
  return [exact, exact.replace(/\+/g, "-").replace(/\//g, "_")];
};
const bothCases = (text: string) => percent(text).flatMap((form) => [form, form.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase())]);
const encoders = { escapes, percent: bothCases, base64 };

test("random keys are hidden in every spelling that one or two encoders make", () => {
  const failures: string[] = [];
  for (let round = 0; round < 40; round++) {
    const key = `syn${Array.from({ length: 8 + random(12) }, () => pick([..."aZ9/\"\\+=%~&?é-_"])).join("")}`;
    const redactor = new SecretRedactor();
    redactor.add(key);
    for (const [firstName, first] of Object.entries(encoders)) {
      for (const once of first(key)) {
        const spellings = [once];
        for (const [secondName, second] of Object.entries(encoders)) {
          if (firstName !== "base64" || secondName !== "base64") spellings.push(...second(once));
        }
        for (const spelling of spellings) {
          const output = redactor.text(`x ${spelling} y`);
          if (output !== "x ***redacted*** y") failures.push(`${JSON.stringify([key, firstName, spelling])} ${output}`);
        }
      }
    }
  }
  expect(failures.slice(0, 5)).toEqual([]);
}, 60_000);

// Two keys where one starts, ends or contains the other, checked against a simple reference.
let seed = 20261224;
const random = (limit: number): number => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed % limit;
};
const pick = <T>(items: readonly T[]): T => items[random(items.length)]!;
function referenceForms(secret: string): string[] {
  const escaped = JSON.stringify(secret).slice(1, -1);
  const plain = [...new Set([secret, escaped, secret.replaceAll("/", "\\/"), escaped.replaceAll("/", "\\/")])];
  const forms = [...plain, encodeURIComponent(secret)];
  if (secret.length >= 8) {
    for (const spelling of plain) {
      const bytes = Buffer.from(spelling);
      const add = (text: string) => forms.push(text, text.replaceAll("+", "-").replaceAll("/", "_"));
      add(bytes.toString("base64").replace(/=+$/, ""));
      for (const offset of [0, 1, 2]) {
        add(Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64")
          .slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + bytes.length) * 8) / 6)));
      }
    }
  }
  return forms;
}
// Matches that overlap print one marker, and matches that only touch keep one each. Escape digits match in any case.
function reference(secrets: readonly string[], text: string): string {
  const forms = secrets.flatMap(referenceForms).filter(Boolean);
  const at = (position: number, form: string) => [...form].every((wanted, index) => {
    const found = text[position + index];
    const escape = /[a-f]/i.test(wanted) && (form[index - 1] === "%" || form[index - 2] === "%")
      && /^%[0-9a-f]{2}$/i.test(form.slice(form[index - 1] === "%" ? index - 1 : index - 2, (form[index - 1] === "%" ? index - 1 : index - 2) + 3));
    return found === wanted || (escape && found?.toLowerCase() === wanted.toLowerCase());
  });
  const groups: [number, number][] = [];
  for (let position = 0; position < text.length; position++) {
    for (const form of forms) {
      if (position + form.length > text.length || !at(position, form)) continue;
      const last = groups.at(-1);
      if (last && position < last[1]) last[1] = Math.max(last[1], position + form.length);
      else groups.push([position, position + form.length]);
    }
  }
  let output = "", cursor = 0;
  for (const [from, to] of groups) { output += `${text.slice(cursor, from)}***redacted***`; cursor = to; }
  return output + text.slice(cursor);
}
const anyCase = (text: string) => text.replace(/%[0-9A-F]{2}/g, (escape) => [...escape].map((char) => (random(2) ? char.toLowerCase() : char)).join(""));

test("two keys where one starts, ends or contains the other leave no part of either", () => {
  const word = (length: number) => Array.from({ length }, () => pick([..."ab/?!S3+= %~"])).join("");
  const failures: string[] = [];
  for (let round = 0; round < 100; round++) {
    const long = `syn${word(6 + random(10))}`;
    const start = random(long.length - 4);
    const lead = word(3);
    const short = pick([long.slice(0, 4 + random(long.length - 4)), long.slice(start, start + 4 + random(6)), `${lead}${long.slice(0, 4)}`]);
    const redactor = new SecretRedactor();
    redactor.add(long);
    redactor.add(short);
    for (const body of [long, `${lead}${long}`]) {
      for (const form of referenceForms(body).slice(0, referenceForms(long).length)) {
        for (const prefix of ["", "%", "%2", "%2f", "%%", "100%a"]) {
          const text = `${prefix}${anyCase(form)} tail`;
          const output = redactor.text(text);
          const expected = reference([long, short], text);
          if (output !== expected) failures.push(`${JSON.stringify([long, short, text])} ${output} ${expected}`);
        }
      }
    }
  }
  expect(failures.slice(0, 5)).toEqual([]);
}, 60_000);
