import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildConfigFromFindings, readConfig, writeConfig } from "./config.js";
import type { PiiFinding } from "./types.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pgcloak-test-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("config build + write + read round trip", () => {
  it("preserves every finding through a write/read cycle", async () => {
    const findings: PiiFinding[] = [
      { table: "users", column: "email", suggestedTransformer: "fake_email", confidence: 0.9, reason: "name match" },
      { table: "users", column: "ssn", suggestedTransformer: "redact", confidence: 0.9, reason: "name match" },
    ];

    const config = buildConfigFromFindings([], findings);
    const path = join(dir, "anonymize.yaml");
    await writeConfig(config, path);

    const reloaded = await readConfig(path);

    expect(reloaded.version).toBe(1);
    expect(reloaded.seedSecret).toBe(config.seedSecret);
    expect(reloaded.tables.users.columns.email.transformer).toBe("fake_email");
    expect(reloaded.tables.users.columns.ssn.transformer).toBe("redact");
  });

  it("generates a fresh random seedSecret each time", () => {
    const configA = buildConfigFromFindings([], []);
    const configB = buildConfigFromFindings([], []);
    expect(configA.seedSecret).not.toBe(configB.seedSecret);
  });

  it("rejects a config with an unsupported version", async () => {
    const path = join(dir, "bad.yaml");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path, "version: 2\nseedSecret: x\ntables: {}\n", "utf8");

    await expect(readConfig(path)).rejects.toThrow(/Unsupported config version/);
  });
});
