import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { productListWhere } from "@/lib/adminProductList";
import { ADMIN_CATALOG_MAX_ROWS } from "@/lib/catalogCapacity";
import { parseSupplierAvailability, supplierAvailabilityKey, supplierRestockReceipt } from "@/lib/adminSupplierAvailability";
import { BLOCKING_TRANSLATE_STATUSES } from "@/lib/productPublishGate";
import { MISC_ROOT, miscRootProofKey, makeLovemallCategoryGate, validMiscRootProof, validLovemallMembership } from "@/lib/lovemallCategory";
import {
  evaluateLovemallPublication, exactLovemallLink, isLovemallScoped, lovemallCatalogIdentities, lovemallSourceClaims,
  lovemallVerificationKey, parseLovemallVerification,
} from "@/lib/lovemallPublishGuard";

// Saved static verification has no time-only expiry. Actual supplier availability
// is recorded separately, and every substantive publication guard still runs.
type Category = { slug: string; parentSlug: string | null; active: boolean };
type Product = Prisma.ProductGetPayload<{ include: {
  priceTiers: true; options: true; categories: true;
  assets: { select: { kind: true; url: true; translateStatus: true } };
} }>;
type Review = { ready: boolean; reasons: string[]; checkedAt?: string; fingerprint?: string };

export async function hiddenReviewSnapshot(tx: Prisma.TransactionClient, query: string, categories: Category[], now: number, onlyIds?: string[]) {
  // Do not truncate the duplicate universe. Above the established limit, all
  // hidden products remain held until a complete comparison is possible.
  const catalogCount = await tx.product.count();
  if (catalogCount > ADMIN_CATALOG_MAX_ROWS) return {
    verifiedIds: [] as string[], restockedIds: [] as string[], reviews: new Map<string, Review>(), capacityBlocked: true,
  };
  const [catalog, products] = await Promise.all([
    lovemallCatalogIdentities(tx),
    tx.product.findMany({
      where: { AND: [productListWhere(query, "HIDDEN"), ...(onlyIds ? [{ id: { in: onlyIds } }] : [])] },
      include: { priceTiers: { orderBy: { id: "asc" } }, options: { orderBy: { id: "asc" } }, categories: { orderBy: { categorySlug: "asc" } },
        assets: { select: { kind: true, url: true, translateStatus: true }, orderBy: { id: "asc" } } },
    }),
  ]);
  const keys = products.flatMap(p => [lovemallVerificationKey(p.id), supplierAvailabilityKey(p.id),
    ...(p.categorySlug===MISC_ROOT?[miscRootProofKey(p.id)]:[])]);
  const settings = keys.length ? await tx.setting.findMany({ where: { key: { in: keys } } }) : [];
  const byKey = new Map(settings.map(s => [s.key, s.value]));
  const catBySlug = new Map(categories.map(c => [c.slug, c]));
  const categoryGate = makeLovemallCategoryGate(categories);
  // Pre-index exactly the three catalog comparisons used by the existing gate.
  // For each product, passing their union includes every possible conflicting
  // source, SKU and same-name row (including active and non-supplier records).
  type Identity = (typeof catalog)[number];
  const byName = new Map<string, Identity[]>(), bySku = new Map<string, Identity[]>(), bySource = new Map<string, Identity[]>();
  const normalizedName = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  const add = (map: Map<string, Identity[]>, key: string, row: Identity) => {
    if (map.has(key)) map.get(key)!.push(row); else map.set(key, [row]);
  };
  for (const row of catalog) {
    add(byName, normalizedName(row.name), row);
    if (row.sku?.trim()) add(bySku, row.sku.trim().toUpperCase(), row);
    for (const no of lovemallSourceClaims(row)) add(bySource, no, row);
  }
  const reviews = new Map<string, Review>();
  const verifiedIds: string[] = [], restockedIds: string[] = [];
  for (const p of products as Product[]) {
    const reasons: string[] = [];
    if (!isLovemallScoped(p)) {
      reviews.set(p.id, { ready: false, reasons: ["별도 검수 기록 확인 필요"] });
      continue;
    }
    const raw = byKey.get(lovemallVerificationKey(p.id));
    const receipt = parseLovemallVerification(raw);
    // The existing gate evaluates source identity, duplicates (whole catalog),
    // prices, SKU, brand, options, availability, and exact reviewed name matches.
    const peers = [...new Map([
      ...(byName.get(normalizedName(p.name)) ?? []),
      ...(bySku.get(p.sku?.trim().toUpperCase() ?? "") ?? []),
      ...(bySource.get(exactLovemallLink(p)?.productNo ?? "") ?? []),
    ].map(row => [row.id, row])).values()];
    const availability = byKey.get(supplierAvailabilityKey(p.id));
    const proof = evaluateLovemallPublication(p, peers, receipt, availability);
    if (availability !== undefined && !parseSupplierAvailability(availability)) reasons.push("도매처 품절 확인 기록 재검수 필요");
    reasons.push(...proof.reasons);
    if (raw !== undefined && !receipt) reasons.push("기존 도매처 검수 기록 검토 필요");
    if (receipt && Date.parse(receipt.checkedAt) > now + 60_000) reasons.push("도매처 검수시각 재확인 필요");
    if (p.publishRequestedAt) reasons.push("기존 판매 요청 재확인 필요");
    const rootProof=p.categorySlug===MISC_ROOT?byKey.get(miscRootProofKey(p.id)):undefined;
    const allowMiscRoot=!!receipt&&receipt.productId===p.id&&validMiscRootProof(rootProof,receipt,p.sourceId);
    if (!validLovemallMembership(p.categorySlug,p.categories,categoryGate,allowMiscRoot)) reasons.push("활성 세부 카테고리 확인 필요");
    if (!p.image.trim() || !p.assets.some(a => a.kind === "MAIN" && a.url.trim()) ||
        !p.assets.some(a => a.kind === "DETAIL" && a.url.trim())) reasons.push("대표·상세 이미지 확인 필요");
    if (p.assets.some(a => a.translateStatus && BLOCKING_TRANSLATE_STATUSES.includes(a.translateStatus)))
      reasons.push("이미지 번역 검수 필요");
    if (p.trackStock || p.stock !== 0) reasons.push("위탁 자체 재고 기준 확인 필요");
    const ready = reasons.length === 0;
    const relevantCategories = p.categories.map(c => [catBySlug.get(c.categorySlug), catBySlug.get(catBySlug.get(c.categorySlug)?.parentSlug ?? "")]);
    // Fingerprint never leaves the server except inside a signed, opaque per-row hash.
    const fingerprint = ready ? createHash("sha256").update(JSON.stringify([p, raw, availability, relevantCategories,...(p.categorySlug===MISC_ROOT?[rootProof]:[])])).digest("hex") : undefined;
    reviews.set(p.id, { ready, reasons: [...new Set(reasons)], ...(receipt ? { checkedAt: receipt.checkedAt } : {}), fingerprint });
    if (ready) {
      verifiedIds.push(p.id);
      // A physical restock alone cannot satisfy verification, pricing, category,
      // duplicate, option, image or other existing publication requirements.
      if (supplierRestockReceipt(p, availability, now)) restockedIds.push(p.id);
    }
  }
  return { verifiedIds, restockedIds, reviews, capacityBlocked: false };
}
