import { describe, expect, it } from "vitest";
import { ADMIN_CATALOG_MAX_ROWS, assertCompleteCatalog } from "@/lib/catalogCapacity";

describe("bounded complete catalogue verification", () => {
  it("covers the 2,230-row supplier expansion and a 3,000-row working scenario", () => {
    expect(ADMIN_CATALOG_MAX_ROWS).toBe(5000);
    for (const size of [2000, 2230, 3000, 4999, 5000]) {
      expect(() => assertCompleteCatalog(Array.from({ length: size }, () => null))).not.toThrow();
    }
  });
  it("never permits a truncated proof above the bound", () => {
    expect(() => assertCompleteCatalog(Array.from({ length: 5001 }, () => null))).toThrow("범위를 초과");
  });
});
