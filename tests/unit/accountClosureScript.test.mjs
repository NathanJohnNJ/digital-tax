import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { test } from "node:test";

const script = resolve("scripts/digital-tax-account-close.sh");

test("account closure script has valid shell syntax", () => {
  execFileSync("sh", ["-n", script]);
});

test("account closure script requires a database connection", () => {
  const result = spawnSync("sh", [script, "--auth-id", "auth0|test", "DELETE"], {
    encoding: "utf8",
    env: { ...process.env, DB_CONNECTION_STRING: "" },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /DB_CONNECTION_STRING is required/);
});

test("account closure script requires the exact confirmation", () => {
  const result = spawnSync("sh", [script, "--email", "test@example.com", "delete"], {
    encoding: "utf8",
    env: { ...process.env, DB_CONNECTION_STRING: "postgresql://not-used" },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /literal DELETE confirmation/);
});
