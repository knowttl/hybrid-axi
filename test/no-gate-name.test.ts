import { expect, test } from "vitest";
import { scanGateName } from "./support/gate-name.js";

test("instruction files and docs do not name the retired gate and its config file is absent", () => {
  const offenders = scanGateName(new URL("../", import.meta.url));
  expect(offenders, `retired gate named at: ${offenders.join(", ")}`).toEqual([]);
});
