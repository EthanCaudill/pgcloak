import { describe, expect, it } from "vitest";
import { computeExpectedTotals, formatDuration, formatProgressLine } from "./progress.js";
import type { TableInfo } from "./types.js";

function table(name: string, estimatedRowCount: number): TableInfo {
  return { schema: "public", name, columns: [], estimatedRowCount };
}

describe("computeExpectedTotals", () => {
  it("uses estimatedRowCount for a full-copy run (no subset)", () => {
    const totals = computeExpectedTotals([table("users", 500), table("orders", 1200)]);
    expect(totals.get("users")).toBe(500);
    expect(totals.get("orders")).toBe(1200);
  });

  it("omits a table whose estimate is 0 (un-ANALYZEd) during a full-copy run", () => {
    const totals = computeExpectedTotals([table("users", 0)]);
    expect(totals.has("users")).toBe(false);
  });

  it("uses the requested sample size for a subset root table, ignoring its estimatedRowCount", () => {
    const totals = computeExpectedTotals([table("users", 50000)], { users: 500 });
    expect(totals.get("users")).toBe(500);
  });

  it("has no known total for a non-root table during a subset run, even with a positive estimate", () => {
    const totals = computeExpectedTotals([table("users", 500), table("orders", 1200)], { users: 500 });
    expect(totals.has("orders")).toBe(false);
    expect(totals.get("users")).toBe(500);
  });
});

describe("formatDuration", () => {
  it("formats sub-second durations as <1s", () => {
    expect(formatDuration(400)).toBe("<1s");
  });

  it("formats seconds", () => {
    expect(formatDuration(45000)).toBe("45s");
  });

  it("formats minutes and seconds", () => {
    expect(formatDuration(125000)).toBe("2m5s");
  });
});

describe("formatProgressLine", () => {
  it("falls back to a plain row count when there's no known total", () => {
    expect(formatProgressLine({ table: "orders", rowsWritten: 42 })).toBe("orders: 42 rows");
    expect(formatProgressLine({ table: "orders", rowsWritten: 42, expectedTotal: 0 })).toBe("orders: 42 rows");
  });

  it("shows a percentage when a total is known", () => {
    expect(formatProgressLine({ table: "users", rowsWritten: 250, expectedTotal: 1000 })).toBe(
      "users: 250 / ~1000 rows (25%)"
    );
  });

  it("caps the percentage at 100% even if rowsWritten exceeds a stale estimate", () => {
    expect(formatProgressLine({ table: "users", rowsWritten: 1200, expectedTotal: 1000 })).toBe(
      "users: 1200 / ~1000 rows (100%)"
    );
  });

  it("includes an ETA once enough time has elapsed and there are rows remaining", () => {
    const result = formatProgressLine({ table: "users", rowsWritten: 500, expectedTotal: 1000, elapsedMs: 5000 });
    // 500 rows in 5000ms -> 0.1 rows/ms -> 500 rows remaining takes 5000ms -> "5s"
    expect(result).toBe("users: 500 / ~1000 rows (50%, ~5s remaining)");
  });

  it("omits the ETA when too little time has elapsed to estimate a rate", () => {
    const result = formatProgressLine({ table: "users", rowsWritten: 5, expectedTotal: 1000, elapsedMs: 100 });
    expect(result).toBe("users: 5 / ~1000 rows (1%)");
  });

  it("omits the ETA once the table is already fully written", () => {
    const result = formatProgressLine({ table: "users", rowsWritten: 1000, expectedTotal: 1000, elapsedMs: 5000 });
    expect(result).toBe("users: 1000 / ~1000 rows (100%)");
  });
});
