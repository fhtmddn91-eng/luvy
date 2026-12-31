import "server-only";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { hasSupplierLinkPilot, pilotSupplierLink, SUPPLIER_LINK_PILOT_MARKER } from "@/lib/supplierLinkPilot";
import { parseSupplierAvailability, supplierAvailabilityKey, validCheckedAt, validSupplierNo } from "@/lib/adminSupplierAvailability";
import { detailProductName } from "@/lib/productNameCorrection";
import { calculateLovemallPricing, isRestrictedLovemallExceptionName } from "@/lib/lovemallPricing";
import { MISC_ROOT, miscRootProofKey, makeLovemallCategoryGate, validLovemallMembership, validMiscRootProof } from "@/lib/lovemallCategory";

import { calculateLovemallSizes, type SizeProof, type LovemallSizePricing } from "@/lib/lovemallSizePricing";

export const LOVEMALL_VERIFICATION_ACTION = "PRODUCT_LOVEMALL_VERIFICATION";
import { ADMIN_CATALOG_MAX_ROWS as MAX_CATALOG, assertCompleteCatalog } from "@/lib/catalogCapacity";
const PREFIX = "admin:lovemall-publish-verification:v1:";
export const lovemallVerificationKey = (id: string) => PREFIX + id;
type Identity = { id?: string; sourceId?: string | null; sourceUrl?: string; description?: string };
const sourceNotes = (description = "") => [...description.matchAll(/^\s*\[원본\][ \t]+([^\r\n]+)$/gm)].map(m => m[1].trim());
function lovemallHost(raw = "") {
  try { return /^(?:www\.)?0625\.co\.kr$/i.test(new URL(raw).hostname); } catch { return false; }
}

/** Scope is explicit supply-channel evidence, never a product-name guess or own-stock number. */
export function isLovemallScoped(p: Identity | null | undefined): boolean {
  if (!p) return false;
  const d = p.description ?? "";
  return /^lovemall:/i.test(p.sourceId ?? "") || lovemallHost(p.sourceUrl) ||
    sourceNotes(d).some(lovemallHost) || hasSupplierLinkPilot(d) || /^\s*\[러브몰 참고가\]/m.test(d);
}
export function designateLovemall(description: string) {
  return hasSupplierLinkPilot(description) ? description : (description.trimEnd() + "\n" + SUPPLIER_LINK_PILOT_MARKER).trim();
}
export function exactLovemallLink(p: Identity) {
  return pilotSupplierLink({ id: p.id ?? "", description: p.description ?? "", sourceId: p.sourceId ?? null, sourceUrl: p.sourceUrl ?? "" });
}

/** Include individual claims even if another field is conflicting; manual note-only aliases also count. */
export function lovemallSourceClaims(p: Identity): Set<string> {
  const out = new Set<string>();
  const id = p.sourceId?.match(/^lovemall:(\d{1,15})$/)?.[1];
  if (id) out.add(id);
  for (const sourceUrl of [p.sourceUrl ?? "", ...sourceNotes(p.description)]) {
    const no = exactLovemallLink({ sourceUrl, description: SUPPLIER_LINK_PILOT_MARKER })?.productNo;
    if (validSupplierNo(no)) out.add(no);
  }
  return out;
}
export async function lovemallCatalogIdentities(tx: Prisma.TransactionClient) {
  const rows = await tx.product.findMany({
    take: MAX_CATALOG + 1, orderBy: { id: "asc" },
    select: { id: true, name: true, status: true, sourceId: true, sourceUrl: true, description: true, sku: true },
  });
  assertCompleteCatalog(rows);
  return rows;
}
export async function findLovemallSourceConflict(tx: Prisma.TransactionClient, no: string, selfId?: string) {
  if (!validSupplierNo(no)) throw Error("도매처 원본번호 불일치");
  return (await lovemallCatalogIdentities(tx)).find(p => p.id !== selfId && lovemallSourceClaims(p).has(no)) ?? null;
}

type OptionPolicy = "NONE" | "GENERAL_ONLY";
type VerificationFields = {
  productId: string; supplierNo: string; checkedAt: string; actualName: string;
  rawSupply: number; recommendedRetail: number; optionPolicy: OptionPolicy | "SIZE";
  nameReview: string[]; // exact set of same-name candidates verified distinct by operator; never treated as source identity.
};
export type LovemallVerification =
  | (VerificationFields & { v: 1; optionPolicy: OptionPolicy })
  | (VerificationFields & { v: 2; optionPolicy: OptionPolicy; pricePolicy: "RETAIL_CAP"; wholesale: number; net: number; margin: number })
  | (VerificationFields & { v: 3; optionPolicy: "SIZE"; sizeProof: SizeProof; sizePricing: LovemallSizePricing });
const validPrice = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= 100_000_000;
export function validLovemallVerification(v: unknown): v is LovemallVerification {
  const r = v as LovemallVerification | null;
  const valid = !!r && typeof r.productId === "string" &&
    /^[A-Za-z0-9_-]{1,200}$/.test(r.productId) && validSupplierNo(r.supplierNo) && validCheckedAt(r.checkedAt) &&
    Date.parse(r.checkedAt) <= Date.now()+60_000 && typeof r.actualName === "string" && r.actualName.trim() === r.actualName &&
    r.actualName.length > 0 && r.actualName.length <= 300 && validPrice(r.rawSupply) && validPrice(r.recommendedRetail) &&
    (r.optionPolicy === "NONE" || r.optionPolicy === "GENERAL_ONLY" || r.optionPolicy === "SIZE") &&
    Array.isArray(r.nameReview) && r.nameReview.length <= MAX_CATALOG &&
    r.nameReview.every(id => typeof id === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(id)) &&
    JSON.stringify(r.nameReview) === JSON.stringify([...new Set(r.nameReview)].sort());
  if (!valid || !r) return false;
  if (r.v === 3) {
    if (r.optionPolicy !== "SIZE" || Object.keys(r).length !== 11 || isRestrictedLovemallExceptionName(r.actualName)) return false;
    const sizes = calculateLovemallSizes(r.rawSupply, r.recommendedRetail, r.sizeProof);
    return !!sizes && JSON.stringify(sizes) === JSON.stringify(r.sizePricing);
  }
  if (r.optionPolicy !== "NONE" && r.optionPolicy !== "GENERAL_ONLY") return false;
  if (r.v === 1) return Object.keys(r).length === 9;
  if (r.v !== 2 || Object.keys(r).length !== 13 || r.pricePolicy !== "RETAIL_CAP" || isRestrictedLovemallExceptionName(r.actualName)) return false;
  const price = calculateLovemallPricing(Math.ceil(r.rawSupply * 11 / 10), r.recommendedRetail);
  return !!price && price.policy === "RETAIL_CAP" && price.sale === r.wholesale && price.net === r.net && price.margin === r.margin;
}
export function parseLovemallVerification(raw: string | undefined | null): LovemallVerification | null {
  if (!raw) return null;
  try { const r: unknown = JSON.parse(raw); return validLovemallVerification(r) ? r : null; } catch { return null; }
}
const uniqueRetail = (description: string) => {
  const numbers = [...description.matchAll(/^\s*권장판매가[ \t]*[:：][ \t]*([\d,]+)원[ \t]*$/gm)].map(m => Number(m[1].replaceAll(",", "")));
  return numbers.length && new Set(numbers).size === 1 && validPrice(numbers[0]) ? numbers[0] : null;
};

export type LovemallProduct = {
  id: string; status: string; publishRequestedAt: Date | null; name: string; brand: string; sku: string | null; description: string;
  sourceId: string | null; sourceUrl: string; basePrice: number;
  priceTiers: { minQty: number; unitPrice: number }[];
  options: { name: string; unitPrice: number; stock: number; trackStock: boolean; sortOrder: number; active: boolean }[];
};
type CatalogIdentity = Awaited<ReturnType<typeof lovemallCatalogIdentities>>[number];
export function evaluateLovemallPublication(
  p: LovemallProduct, catalog: CatalogIdentity[], record: LovemallVerification | null, availabilityRaw?: string | null,
) {
  const reasons: string[] = [];
  const link = exactLovemallLink(p);
  const supplierNo = link?.productNo ?? null;
  const actualName = detailProductName(p.description);
  const rawSupply = link?.listedSupply ?? null;
  const recommendedRetail = uniqueRetail(p.description);
  const sizePricing = record?.v === 3 && rawSupply && recommendedRetail ? calculateLovemallSizes(rawSupply, recommendedRetail, record.sizeProof) : null;
  const sizeRecorded = !!sizePricing && record?.v === 3 && validLovemallVerification(record) &&
    record.productId === p.id && record.supplierNo === supplierNo && record.actualName === actualName &&
    record.rawSupply === rawSupply && record.recommendedRetail === recommendedRetail;
  const price = record?.v === 3 ? (sizePricing?.representative.price ?? null) : link?.estimatedPaid && recommendedRetail ? calculateLovemallPricing(link.estimatedPaid, recommendedRetail) : null;
  const expectedWholesale = sizePricing?.baseWholesale ?? price?.sale ?? null;
  const capRecorded = price?.policy === "RETAIL_CAP" && record?.v === 2 && validLovemallVerification(record) &&
    record.productId === p.id && record.supplierNo === supplierNo && record.actualName === actualName &&
    record.rawSupply === rawSupply && record.recommendedRetail === recommendedRetail &&
    record.wholesale === price.sale && record.net === price.net && record.margin === price.margin;

  // Names alone are not identity. Show candidate records and require the operator to recheck
  // their original supplier numbers; a newly added same-name candidate invalidates that acknowledgement.
  const normalizeName = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  const nameMatches = catalog.filter(row => row.id !== p.id && normalizeName(row.name) === normalizeName(p.name))
    .map(row => ({ id: row.id, name: row.name, sku: row.sku, status: row.status, supplierNo: exactLovemallLink(row)?.productNo ?? null }));
  const sameNameIds = nameMatches.map(row => row.id).sort();

  if (!supplierNo || !validSupplierNo(supplierNo)) reasons.push("도매처 원본번호·관리자 전용 원본 링크 확인 필요");
  else if (catalog.some(row => row.id !== p.id && lovemallSourceClaims(row).has(supplierNo))) reasons.push("도매처 원본번호 중복 확인 필요");
  if (!p.sku?.trim() || catalog.some(row => row.id !== p.id && row.sku?.trim().toUpperCase() === p.sku?.trim().toUpperCase())) reasons.push("고유 LUVY 품번 확인 필요");
  if (p.brand !== "기타 브랜드") reasons.push("러브몰 브랜드 기준 기타 브랜드 확인 필요");
  if (!actualName || actualName !== p.name) reasons.push("원본 실제 상품명 확인 필요");
  if (!rawSupply || !recommendedRetail || !expectedWholesale || expectedWholesale > recommendedRetail ||
      p.basePrice !== recommendedRetail || p.priceTiers.length !== 1 ||
      p.priceTiers[0]?.minQty !== 1 || p.priceTiers[0]?.unitPrice !== expectedWholesale)
    reasons.push("원본 공급가·권장가 및 VAT 포함 도매가 계산 검수 필요");

  // A reduced-margin exception is granted only by the new verified hidden importer,
  // never from a legacy v1/absent receipt, ad-hoc manual price, or time expiry.
  if (price?.policy === "RETAIL_CAP" && !capRecorded && !sizeRecorded)
    reasons.push("신규 숨김 등록의 권장가 상한 저마진 예외 검수 기록 필요");
  if (record?.v === 2 && (!capRecorded || isRestrictedLovemallExceptionName(p.name)))
    reasons.push("권장가 상한 예외 기록·제한 브랜드 확인 필요");

  if (record?.v === 3 && !sizeRecorded)
    reasons.push("검증된 신규 사이즈 옵션 원본·가격·구성 기록 확인 필요");

  const stock = parseSupplierAvailability(availabilityRaw);
  if (availabilityRaw && (!stock || stock.productId !== p.id || stock.supplierNo !== supplierNo ||
    Date.parse(stock.checkedAt) > Date.now()+60_000)) reasons.push("도매처 품절 확인 기록 재검수 필요");
  else if (stock?.state === "SOLD_OUT") reasons.push("도매처 품절 확인됨 — 판매가능 확인 후 품절 표시 해제 필요");

  if (!record || record.productId !== p.id || record.supplierNo !== supplierNo || record.actualName !== actualName ||
      record.rawSupply !== rawSupply || record.recommendedRetail !== recommendedRetail) {
    reasons.push("도매처 현재 판매가능·가격·옵션 실물 확인 기록 필요");
  } else if (record.optionPolicy === "SIZE") {
    const opts = [...p.options].sort((a,b)=>a.sortOrder-b.sortOrder);
    if (!sizeRecorded || !sizePricing || opts.length !== sizePricing.variants.length || opts.some((o,i)=>{
      const v=sizePricing.variants[i];
      return o.name!==v.label || o.unitPrice!==v.unitPrice || o.stock!==0 || o.trackStock || !o.active || o.sortOrder!==i;
    })) reasons.push("검증된 사이즈 옵션 이름·수량·도매가·자체재고·순서와 실제 옵션 불일치");
  } else if (record.optionPolicy === "NONE") {
    if (p.options.length !== 0) reasons.push("확인된 무옵션 상품과 실제 옵션 불일치");
  } else {
    const o = p.options[0];
    if (p.options.length !== 1 || o?.name !== "일반포장" || o.unitPrice !== 0 || o.stock !== 0 || o.trackStock || o.sortOrder !== 0 || !o.active)
      reasons.push("확인된 일반포장 1개·추가금 0원과 실제 옵션 불일치");
  }
  if (record && JSON.stringify(record.nameReview) !== JSON.stringify(sameNameIds))
    reasons.push("동일 상품명 후보의 실제 원본번호 대조 확인 필요");
  // Own stock 0 is not supplier sold-out, and lack of options is not evidence of a verified optionless source.
  return { ready: reasons.length === 0, reasons, supplierNo, actualName, rawSupply, recommendedRetail, expectedWholesale, price, exceptionRecorded: !!capRecorded || !!sizeRecorded && price?.policy === "RETAIL_CAP", sizePricing, sizeRecorded, record, nameMatches };
}

const productQuery = {
  include: { priceTiers: { orderBy: { id: "asc" as const } }, options: { orderBy: { id: "asc" as const } }, categories: {orderBy:{categorySlug:"asc" as const}} },
};
export async function readLovemallReview(tx: Prisma.TransactionClient, id: string, proposal?: LovemallVerification) {
  const product = await tx.product.findUnique({ where: { id }, ...productQuery });
  if (!product || !isLovemallScoped(product)) return null;
  const [catalog, settings] = await Promise.all([
    lovemallCatalogIdentities(tx),
    tx.setting.findMany({ where: { key: { in: [lovemallVerificationKey(id), supplierAvailabilityKey(id), ...(product.categorySlug===MISC_ROOT?[miscRootProofKey(id)]:[])] } } }),
  ]);
  const raw = settings.find(s => s.key === lovemallVerificationKey(id))?.value;
  const availabilityRaw = settings.find(s => s.key === supplierAvailabilityKey(id))?.value;
  const previous = parseLovemallVerification(raw);
  const review = evaluateLovemallPublication(product, catalog, proposal ?? previous, availabilityRaw);
  // The new size receipt never bypasses the active leaf and membership criteria
  // used by the verified importer and bulk review when requested singly.
  if ((proposal ?? previous)?.v === 3 || product.categorySlug === MISC_ROOT || product.categories.some(c=>c.categorySlug===MISC_ROOT)) {
    const categories = await tx.category.findMany();
    const memberships = product.categories;
    const categoryGate=makeLovemallCategoryGate(categories);
    const receipt=proposal??previous;
    const rootProof=settings.find(s=>s.key===miscRootProofKey(id))?.value;
    const allowMiscRoot=!!receipt&&receipt.productId===id&&validMiscRootProof(rootProof,receipt,product.sourceId);
    if (!validLovemallMembership(product.categorySlug,memberships,categoryGate,allowMiscRoot)) {
      review.ready=false; review.reasons.push("활성 세부 카테고리 및 신규 사이즈 분류 확인 필요");
    }
  }
  if (raw !== undefined && !previous) {
    review.ready = false; review.reasons.push("기존 도매처 검수 기록 검토 필요");
  }
  return { product, raw, previous, review };
}

/** Separate, atomic transition; never auto-publishes old ACTIVE or non-Lovemall products. */
export async function requestLovemallPublication(id: string): Promise<{ state: "active" | "pending"; why: string }> {
  try {
    return await db.$transaction(async tx => {
      const current = await readLovemallReview(tx, id);
      if (!current) return { state: "pending", why: "도매처 검수 대상/원본 정보가 변경되었습니다." };
      const { product, review } = current;
      if (product.status === "ACTIVE") return { state: "active", why: "" }; // no retroactive changes.
      if (product.status !== "HIDDEN") return { state: "pending", why: "숨김 상품만 검수 전환할 수 있습니다." };
      if (!review.ready) {
        // Do not queue a supplier decision for background image translation to activate later.
        if (product.publishRequestedAt) await tx.product.updateMany({ where: { id, status: "HIDDEN", publishRequestedAt: product.publishRequestedAt }, data: { publishRequestedAt: null } });
        return { state: "pending", why: review.reasons.join(" · ") };
      }
      const changed = await tx.product.updateMany({
        where: { id, status: "HIDDEN", publishRequestedAt: product.publishRequestedAt },
        data: { status: "ACTIVE", publishRequestedAt: null },
      });
      if (changed.count !== 1) throw Error("STALE");
      return { state: "active", why: "" };
    }, { isolationLevel: "Serializable", timeout: 30000 });
  } catch { return { state: "pending", why: "도매처 검수 상태가 변경되었거나 확인 실패 — 다시 확인 후 판매하세요." }; }
}
