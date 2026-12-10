import { describe, expect, it } from "vitest";
import { isQuarterlyReportingRange } from "@/lib/quarterlyReportingPeriod";

describe("quarterly reporting range boundary", () => {
  it.each([
    ["2025-26", "2025-04-06", "2025-07-05"],
    ["2025-26", "2025-04-01", "2025-06-30"],
    ["2025-26", "2025-04-06", "2025-06-30"],
    ["2025-26", "2025-08-15", "2026-03-31"],
    ["2023-24", "2023-07-06", "2023-10-05"],
  ])("allows plausible %s range %s to %s for HMRC validation", (year, from, to) => {
    expect(isQuarterlyReportingRange(year, from, to)).toBe(true);
  });
  it.each([
    ["2025-26", "2025-03-31", "2025-06-30"],
    ["2025-26", "2025-04-01", "2026-04-06"],
    ["2025-26", "2025-06-30", "2025-04-01"],
    ["2024-26", "2025-04-01", "2025-06-30"],
    ["2023-24", "2023-04-06", "2024-04-06"],
    ["2025-26", "2025-02-30", "2025-06-30"],
  ])("rejects invalid %s range %s to %s", (year, from, to) => {
    expect(isQuarterlyReportingRange(year, from, to)).toBe(false);
  });
});
