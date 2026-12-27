"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";

export type CategoryPreview = {
  productId: string;
  oldPrimary: string;
  oldMemberships: string[];
  newPrimary: string;
  newMemberships: string[];
};
export type CategoryBatchRow = { productId: string; expectedOldPrimary: string; newPrimary: string };
export type CategoryBatchResult = { error: string } | { previews: CategoryPreview[] } | { savedCount: number };
export type CategoryResult = { error: string } | { preview: CategoryPreview } | { saved: true };
import type { Prisma } from "@prisma/client";
type Tx = Prisma.TransactionClient;

const BATCH_MAX = 30;
const same = (a: string[], b: string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);
const sorted = (rows: string[]) => [...new Set(rows)].sort();
const valid = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= 200 && v.trim() === v;

async function readPlan(tx: Tx, productId: string, newPrimary: string, bulkOnly = false): Promise<CategoryPreview> {
  const p = await tx.product.findUnique({
    where: { id: productId }, select: {
      categorySlug: true, status: true, basePrice: true, publishRequestedAt: true,
      categories: { select: { categorySlug: true } },
    },
  });
  if (!p) throw new Error("PRODUCT_NOT_FOUND");
  if (bulkOnly && (p.status !== "HIDDEN" || p.basePrice !== 0 || p.publishRequestedAt !== null))
    throw new Error("BULK_NOT_ELIGIBLE");
  const target = await tx.category.findUnique({
    where: { slug: newPrimary }, select: { active: true, parent: { select: { active: true } } },
  });
  if (!target?.active || target.parent?.active === false) throw new Error("CATEGORY_NOT_AVAILABLE");
  const oldMemberships = sorted(p.categories.map(c => c.categorySlug));
  const newMemberships = sorted([newPrimary, ...oldMemberships.filter(s => s !== p.categorySlug)]);
  return { productId, oldPrimary: p.categorySlug, oldMemberships, newPrimary, newMemberships };
}

function exposedError(err: unknown): CategoryResult {
  const code = err instanceof Error ? err.message : "";
  if (code === "PRODUCT_NOT_FOUND") return { error: "상품을 찾을 수 없습니다." };
  if (code === "BULK_NOT_ELIGIBLE") return { error: "일괄 변경은 숨김·권장 판매가 0원·판매 전환 요청 없음 상품만 가능합니다. 해당 상품은 개별 확인해주세요." };
  if (code === "CATEGORY_NOT_AVAILABLE") return { error: "활성 카테고리를 다시 선택해주세요." };
  if (code === "CATEGORY_CHANGED" || (err as { code?: string } | null)?.code === "P2034")
    return { error: "다른 변경 사항이 있습니다. 화면을 새로고침하고 다시 미리보기를 진행해주세요." };
  return { error: "카테고리 변경에 실패했습니다. 저장되지 않았습니다." };
}

export async function previewProductCategory(productId: string, newPrimary: string): Promise<CategoryResult> {
  await requireAdmin();
  if (!valid(productId) || !valid(newPrimary)) return { error: "상품과 카테고리를 확인해주세요." };
  try {
    const preview = await db.$transaction(tx => readPlan(tx, productId, newPrimary), { isolationLevel: "Serializable" });
    if (preview.oldPrimary === preview.newPrimary && same(preview.oldMemberships, preview.newMemberships))
      return { error: "변경할 내용이 없습니다." };
    return { preview };
  } catch (err) { return exposedError(err); }
}

function validPreview(preview: CategoryPreview): boolean {
  return !!preview && valid(preview.productId) && valid(preview.newPrimary) &&
      typeof preview.oldPrimary === "string" && preview.oldPrimary.length <= 200 &&
      Array.isArray(preview.oldMemberships) && Array.isArray(preview.newMemberships) &&
      preview.oldMemberships.length <= 500 && preview.newMemberships.length <= 500 &&
      preview.oldMemberships.every(valid) && preview.newMemberships.every(valid);
}

async function applyOne(tx: Tx, preview: CategoryPreview, admin: Awaited<ReturnType<typeof requireAdmin>>, bulkOnly = false) {
  const current = await readPlan(tx, preview.productId, preview.newPrimary, bulkOnly);
  if (current.oldPrimary !== preview.oldPrimary ||
      !same(current.oldMemberships, preview.oldMemberships) ||
      !same(current.newMemberships, preview.newMemberships))
    throw new Error("CATEGORY_CHANGED");
  if (current.oldPrimary === current.newPrimary &&
      same(current.oldMemberships, current.newMemberships))
    throw new Error("CATEGORY_CHANGED");

  const updated = await tx.product.updateMany({
    where: { id: current.productId, categorySlug: current.oldPrimary,
      ...(bulkOnly ? { status: "HIDDEN", basePrice: 0, publishRequestedAt: null } : {}) },
    data: { categorySlug: current.newPrimary },
  });
  if (updated.count !== 1) throw new Error("CATEGORY_CHANGED");

  const removed = current.oldMemberships.filter(s => !current.newMemberships.includes(s));
  const added = current.newMemberships.filter(s => !current.oldMemberships.includes(s));
  if (removed.length) await tx.productCategory.deleteMany({
    where: { productId: current.productId, categorySlug: { in: removed } },
  });
  if (added.length) await tx.productCategory.createMany({
    data: added.map(categorySlug => ({ productId: current.productId, categorySlug })),
  });
  await tx.auditLog.create({
    data: {
      actorId: admin.id, actorName: (admin.companyName || admin.email).slice(0, 120),
      actorRole: admin.role, action: "PRODUCT_CATEGORY_ONLY", target: "product",
      targetId: current.productId, summary: `대표 카테고리 변경: ${current.oldPrimary} → ${current.newPrimary}`.slice(0, 300),
      meta: JSON.stringify(current),
    },
  });
}

class BatchRowError extends Error {
  constructor(readonly productId: string, readonly original: unknown) { super("BATCH_ROW_ERROR"); }
}
function batchError(err: unknown): CategoryBatchResult {
  if (err instanceof BatchRowError)
    return { error: `상품 ${err.productId}: ${(exposedError(err.original) as {error:string}).error} 이번 묶음 전체가 저장되지 않았습니다.` };
  return { error: (exposedError(err) as {error:string}).error };
}

function refreshCategory() {
  // A cache error after a commit must not be reported as a failed DB save.
  try { revalidatePath("/", "layout"); } catch { /* refresh remains possible manually */ }
}

export async function applyProductCategory(preview: CategoryPreview): Promise<CategoryResult> {
  const admin = await requireAdmin();
  if (!validPreview(preview)) return { error: "미리보기를 다시 진행해주세요." };
  try {
    await db.$transaction(tx => applyOne(tx, preview, admin), { isolationLevel: "Serializable" });
  } catch (err) { return exposedError(err); }
  refreshCategory();
  return { saved: true };
}

function validRows(rows: CategoryBatchRow[]) {
  return Array.isArray(rows) && rows.length > 0 && rows.length <= BATCH_MAX &&
    rows.every(row => row && valid(row.productId) && valid(row.newPrimary) &&
      typeof row.expectedOldPrimary === "string" && row.expectedOldPrimary.length <= 200) &&
    new Set(rows.map(row => row.productId)).size === rows.length;
}

export async function previewProductCategories(rows: CategoryBatchRow[]): Promise<CategoryBatchResult> {
  await requireAdmin();
  if (!validRows(rows)) return { error: "1~30개 상품의 고유 ID, 기존 대표, 새 대표를 확인해주세요. 중복 ID는 허용되지 않습니다." };
  try {
    const previews = await db.$transaction(async tx => {
      const result: CategoryPreview[] = [];
      for (const row of rows) {
        try {
          const p = await readPlan(tx, row.productId, row.newPrimary, true);
          if (p.oldPrimary !== row.expectedOldPrimary ||
              (p.oldPrimary === p.newPrimary && same(p.oldMemberships,p.newMemberships)))
            throw new Error("CATEGORY_CHANGED");
          result.push(p);
        } catch (err) { throw new BatchRowError(row.productId, err); }
      }
      return result;
    }, { isolationLevel: "Serializable", timeout: 20_000 });
    return { previews };
  } catch (err) { return batchError(err); }
}

export async function applyProductCategories(previews: CategoryPreview[]): Promise<CategoryBatchResult> {
  const admin = await requireAdmin();
  if (!Array.isArray(previews) || previews.length < 1 || previews.length > BATCH_MAX ||
      !previews.every(validPreview) ||
      new Set(previews.map(p => p.productId)).size !== previews.length)
    return { error: "1~30개 미리보기 목록을 다시 확인해주세요. 중복 ID는 허용되지 않습니다." };
  try {
    // A single transaction covers the entire reviewed batch, including every audit.
    // Process in fixed ID order to reduce concurrent lock conflicts.
    await db.$transaction(async tx => {
      for (const p of [...previews].sort((a,b)=>a.productId.localeCompare(b.productId))) {
        try { await applyOne(tx,p,admin,true); } catch (err) { throw new BatchRowError(p.productId,err); }
      }
    }, { isolationLevel: "Serializable", timeout: 20_000 });
  } catch (err) { return batchError(err); }
  refreshCategory();
  return { savedCount: previews.length };
}
