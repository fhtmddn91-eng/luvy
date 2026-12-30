import { marginAt, suggestedWholesale } from "./hiddenCatalogRules";

export type LovemallPricing = ReturnType<typeof marginAt> & {
  sale: number;
  targetSale: number;
  policy: "TARGET_15" | "RETAIL_CAP";
  retailEqual: boolean;
};

// Only the new verified LoveMall importer and its publication receipt use this.
// The shared 15% formula and existing-catalog price mutation tools stay unchanged.
export function calculateLovemallPricing(paid: number, recommendedRetail: number): LovemallPricing | null {
  if (!Number.isSafeInteger(recommendedRetail) || recommendedRetail <= 0 || recommendedRetail > 100_000_000) return null;
  const target = suggestedWholesale(paid);
  if (!target) return null;
  if (target.sale <= recommendedRetail) {
    return { ...target, targetSale: target.sale, policy: "TARGET_15", retailEqual: target.sale === recommendedRetail };
  }
  const sale = Math.floor(recommendedRetail / 100) * 100;
  if (sale <= 0) return null;
  const capped = marginAt(paid, sale);
  // Never accept zero/loss or invent a source retail uplift. The original
  // rounded VAT/PG/income reserve calculation is the sole profit criterion.
  if (capped.net <= 0) return null;
  return { sale, ...capped, targetSale: target.sale, policy: "RETAIL_CAP", retailEqual: sale === recommendedRetail };
}

// Explicit known LoveMall brand restriction only, not a generic brand guess.
// Other brand/rights/category eligibility must still be verified independently.
export function isRestrictedLovemallExceptionName(name: string) {
  return /\bTENGA\b|텐가/i.test(name.normalize("NFKC"));
}
