import { describe, expect, it } from "vitest";
import { transformValue } from "./index.js";

const secret = "test-secret";

describe("transformValue determinism", () => {
  it("produces the same output for the same input every time", () => {
    const a1 = transformValue("fake_email", "alice@example.com", secret);
    const a2 = transformValue("fake_email", "alice@example.com", secret);
    expect(a1).toBe(a2);
  });

  it("produces different output for different input", () => {
    const a = transformValue("fake_email", "alice@example.com", secret);
    const b = transformValue("fake_email", "bob@example.com", secret);
    expect(a).not.toBe(b);
  });

  it("produces different output under a different secret", () => {
    const a = transformValue("fake_email", "alice@example.com", "secret-a");
    const b = transformValue("fake_email", "alice@example.com", "secret-b");
    expect(a).not.toBe(b);
  });

  it("is stable across every transformer type, not just email", () => {
    for (const transformer of [
      "fake_full_name",
      "fake_first_name",
      "fake_last_name",
      "fake_phone",
      "fake_address",
      "fake_ip",
      "preserve_format",
    ] as const) {
      const first = transformValue(transformer, "some-value-123", secret);
      const second = transformValue(transformer, "some-value-123", secret);
      expect(second).toBe(first);
    }
  });
});

describe("transformValue passthrough behavior", () => {
  it("leaves null and undefined untouched regardless of transformer", () => {
    expect(transformValue("fake_email", null, secret)).toBeNull();
    expect(transformValue("fake_email", undefined, secret)).toBeUndefined();
    expect(transformValue("redact", null, secret)).toBeNull();
  });

  it("redact always returns the fixed placeholder", () => {
    expect(transformValue("redact", "4532015112830366", secret)).toBe("[REDACTED]");
  });

  it("null_out always returns null", () => {
    expect(transformValue("null_out", "anything", secret)).toBeNull();
  });

  it("none returns the original value unchanged", () => {
    expect(transformValue("none", "unchanged", secret)).toBe("unchanged");
  });
});

describe("transformValue column-length safety", () => {
  it("fake_phone stays within a typical varchar(20) phone column", () => {
    // Regression test: faker's default locale phone format can include
    // extensions/country codes long enough to overflow a real schema's
    // varchar(20)-ish column. This caught that bug during live testing.
    for (let i = 0; i < 50; i++) {
      const phone = transformValue("fake_phone", `input-${i}`, secret) as string;
      expect(phone.length).toBeLessThanOrEqual(20);
      expect(phone).toMatch(/^\d{3}-\d{3}-\d{4}$/);
    }
  });
});

describe("preserve_format", () => {
  it("keeps the same length and character-class shape as the input", () => {
    const result = transformValue("preserve_format", "AB-1234", secret) as string;
    expect(result).toHaveLength("AB-1234".length);
    expect(result[2]).toBe("-");
    expect(result.slice(0, 2)).toMatch(/^[A-Z]{2}$/);
    expect(result.slice(3)).toMatch(/^\d{4}$/);
  });
});

describe("partial_mask", () => {
  it("masks every character except the last 4, preserving length", () => {
    const result = transformValue("partial_mask", "4532015112830366", secret) as string;
    expect(result).toBe("************0366");
    expect(result).toHaveLength(16);
  });

  it("masks the whole value when it's at or under 4 characters, revealing nothing", () => {
    expect(transformValue("partial_mask", "123", secret)).toBe("***");
    expect(transformValue("partial_mask", "1234", secret)).toBe("****");
  });

  it("is deterministic without needing the secret at all -- same input, same output under any secret", () => {
    const a = transformValue("partial_mask", "4532015112830366", "secret-a");
    const b = transformValue("partial_mask", "4532015112830366", "secret-b");
    expect(a).toBe(b);
    expect(a).toBe("************0366");
  });

  it("still passes through null/undefined like every other transformer", () => {
    expect(transformValue("partial_mask", null, secret)).toBeNull();
    expect(transformValue("partial_mask", undefined, secret)).toBeUndefined();
  });
});
