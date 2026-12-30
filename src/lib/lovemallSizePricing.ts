import { calculateLovemallPricing, type LovemallPricing } from "./lovemallPricing";

export type SizeProof = {
  axis: string;
  singleAxisConfirmed: true;
  packageCompositionConfirmed: true;
  options: { label: string; additionalSupply: number; selectedRawSupply: number; available: true }[];
};
export type SizeVariant = SizeProof["options"][number] & { paidCost: number; price: LovemallPricing; unitPrice: number };
export type LovemallSizePricing = { baseWholesale: number; representative: SizeVariant; variants: SizeVariant[] };

const keys = (v: unknown, expected: string[]): boolean =>
  !!v && typeof v === "object" && !Array.isArray(v) && JSON.stringify(Object.keys(v).sort()) === JSON.stringify([...expected].sort());
const money = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 90_000_000;
const normalized = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const cleanLabel = (s: unknown): s is string => typeof s === "string" && s === s.trim() &&
  s.length > 0 && s.length <= 40 && !/[\p{Cc}\p{Cf}\/|,+;<>]/u.test(s) && !/^(선택|사이즈 선택|옵션 선택|select|choose|없음|[-–—]+)$/i.test(normalized(s));

// Explicit single native size axis only. Each native selected base+addition price
// is independently witnessed; an API addition alone is not enough.
export function calculateLovemallSizes(rawSupply: number, retail: number, evidence: unknown): LovemallSizePricing | null {
  if (!money(rawSupply) || rawSupply <= 0 || !keys(evidence, ["axis","singleAxisConfirmed","packageCompositionConfirmed","options"])) return null;
  const proof = evidence as SizeProof;
  if (typeof proof.axis !== "string" || !["사이즈","size","치수"].includes(normalized(proof.axis)) ||
      proof.singleAxisConfirmed !== true || proof.packageCompositionConfirmed !== true ||
      !Array.isArray(proof.options) || proof.options.length < 1 || proof.options.length > 20) return null;
  const seen = new Set<string>(), variants: SizeVariant[] = [];
  for (const o of proof.options) {
    if (!keys(o, ["label","additionalSupply","selectedRawSupply","available"]) || !cleanLabel(o.label) ||
        seen.has(normalized(o.label)) || !money(o.additionalSupply) || !money(o.selectedRawSupply) ||
        o.selectedRawSupply !== rawSupply + o.additionalSupply || o.available !== true) return null;
    seen.add(normalized(o.label));
    const paidCost = Math.ceil(o.selectedRawSupply*11/10);
    const price = calculateLovemallPricing(paidCost, retail);
    if (!price || price.net <= 0) return null;
    // Store price as an absolute override; 0 means use the base tier.
    variants.push({label:o.label,additionalSupply:o.additionalSupply,selectedRawSupply:o.selectedRawSupply,available:true,paidCost,price,unitPrice:0});
  }
  const baseWholesale = Math.min(...variants.map(v=>v.price.sale));
  for (const v of variants) v.unitPrice = v.price.sale === baseWholesale ? 0 : v.price.sale;
  const representative = variants.filter(v=>v.price.sale===baseWholesale).sort((a,b)=>a.price.net-b.price.net)[0];
  return {baseWholesale,representative,variants};
}
