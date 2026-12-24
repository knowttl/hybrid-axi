import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { catalogue } from "../src/catalogue.js";
import { commandEffect, commandEffectsDocument, RAW_METHODS } from "../src/command-effects.js";

test("publishes the current command-effects.json", () => {
  expect(readFileSync(new URL("../command-effects.json", import.meta.url), "utf8")).toBe(commandEffectsDocument());
});

test.each(Object.entries(catalogue).filter(([, entry]) => entry.effect !== "read").map(([name]) => name))
("never labels %s a read when its catalogue effect is not read", (command) => {
  expect(commandEffect(command)).not.toBe("read");
});

test("labels quick scans read and records that they send data by the owner's decision", () => {
  const document = JSON.parse(commandEffectsDocument()) as { commands: { command: string; effect: string; sendsCallerData?: boolean; note?: string }[] };
  for (const command of ["quick-scan file", "quick-scan url"]) {
    expect(document.commands.find((entry) => entry.command === command)).toMatchObject({ effect: "read", sendsCallerData: true, note: expect.stringContaining("owner decided") });
  }
});

test.each([["report file", "write"], ["hunting matches", "write"], ["api get", "read"], ["setup hooks", "local"], ["home", "read"]])("labels %s as %s", (command, effect) => {
  expect(commandEffect(command)).toBe(effect);
});

test("labels exactly the methods the api commands send, and the document defaults unknown to write", () => {
  const methods = Object.keys(catalogue).filter((name) => name.startsWith("api ")).map((name) => name.slice(4).toUpperCase()).sort();
  expect(Object.keys(RAW_METHODS).sort()).toEqual(methods);
  for (const method of methods) expect(RAW_METHODS[method]).toBe(commandEffect(`api ${method.toLowerCase()}`));
  expect(JSON.parse(commandEffectsDocument())).toMatchObject({ unknown: "write", rawMethods: RAW_METHODS });
});
