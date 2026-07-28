import { describe, expect, it } from "vitest";
import { applyFindingDecisions } from "./interactive.js";
import type { PiiFinding } from "./types.js";

function finding(column: string, suggestedTransformer: PiiFinding["suggestedTransformer"] = "fake_email"): PiiFinding {
  return { table: "users", column, suggestedTransformer, confidence: 0.9, reason: "test" };
}

describe("applyFindingDecisions", () => {
  it("keeps an accepted finding unchanged", () => {
    const items = [finding("email")];
    const result = applyFindingDecisions(items, [{ action: "accept" }]);
    expect(result).toEqual(items);
  });

  it("drops a skipped finding", () => {
    const items = [finding("email"), finding("phone", "fake_phone")];
    const result = applyFindingDecisions(items, [{ action: "skip" }, { action: "accept" }]);
    expect(result).toHaveLength(1);
    expect(result[0].column).toBe("phone");
  });

  it("overrides the transformer and reason for a changed finding", () => {
    const items = [finding("notes", "fake_email")];
    const result = applyFindingDecisions(items, [{ action: "change", transformer: "redact" }]);
    expect(result[0].suggestedTransformer).toBe("redact");
    expect(result[0].reason).toBe("manually selected during interactive init");
    expect(result[0].column).toBe("notes"); // rest of the finding is preserved
  });

  it("treats a missing decision as skip rather than defaulting to accept", () => {
    const items = [finding("email"), finding("ssn", "redact")];
    const result = applyFindingDecisions(items, [{ action: "accept" }]); // no decision for the 2nd item
    expect(result).toHaveLength(1);
    expect(result[0].column).toBe("email");
  });

  it("returns an empty array when every finding is skipped", () => {
    const items = [finding("email"), finding("phone")];
    const result = applyFindingDecisions(items, [{ action: "skip" }, { action: "skip" }]);
    expect(result).toEqual([]);
  });
});
