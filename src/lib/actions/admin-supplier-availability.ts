"use server";

import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { pilotSupplierLink, SUPPLIER_LINK_PILOT_MARKER } from "@/lib/supplierLinkPilot";
import {
  type SupplierAvailabilityState,
  supplierAvailabilityKey, parseSupplierAvailability, nextSupplierAvailabilityReceipt, validProductId, validSupplierNo, validCheckedAt, validAvailabilityState,
} from "@/lib/adminSupplierAvailability";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";

type Input = { id: string; sourceNo: string };
import { ADMIN_CATALOG_MAX_ROWS as MAX_CATALOG, assertCompleteCatalog } from "@/lib/catalogCapacity";
const MAX_BATCH = 80, ACTION = "PRODUCT_SUPPLIER_AVAILABILITY" as const;
const validInput = (value: unknown): value is Input[] => {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_BATCH) return false;
  if (!value.every(r => r && typeof r === "object" && !Array.isArray(r) && Object.keys(r).length === 2 &&
    validProductId(r.id) && validSupplierNo(r.sourceNo))) return false;
  return new Set(value.map(r => r.id)).size === value.length && new Set(value.map(r => r.sourceNo)).size === value.length;
};
const validEvidence = (state: unknown, checkedAt: unknown) =>
  validAvailabilityState(state) && validCheckedAt(checkedAt) && Date.parse(checkedAt) <= Date.now() + 60_000;

// Include claims from existing sourceId, sourceUrl and notes even when another stored field is inconsistent.
type Identity = { id: string; sourceId: string | null; sourceUrl: string; description: string };
function sourceClaims(p: Identity): Set<string> {
  const claims = new Set<string>();
  const fromId = p.sourceId?.match(/^lovemall:(\d{1,15})$/)?.[1];
  if (fromId) claims.add(fromId);
  for (const sourceUrl of [p.sourceUrl, ...[...p.description.matchAll(/^\s*\[원본\][ \t]+([^\r\n]+)$/gm)].map(m => m[1])]) {
    const no = pilotSupplierLink({ ...p, sourceUrl, sourceId: null, description: SUPPLIER_LINK_PILOT_MARKER })?.productNo;
    if (no) claims.add(no);
  }
  return claims;
}

async function read(tx: Prisma.TransactionClient, inputs: Input[], state: SupplierAvailabilityState, checkedAt: string) {
  const identities = await tx.product.findMany({
    take: MAX_CATALOG + 1, orderBy: { id: "asc" },
    select: { id: true, sourceId: true, sourceUrl: true, description: true },
  });
  assertCompleteCatalog(identities);
  const owners = new Map<string, string[]>();
  for (const p of identities) for (const no of sourceClaims(p)) {
    const ids = owners.get(no) ?? []; ids.push(p.id); owners.set(no, ids);
  }
  const products = await tx.product.findMany({
    where: { id: { in: inputs.map(r => r.id) } },
    include: {
      priceTiers: { orderBy: { id: "asc" } }, options: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
      categories: { orderBy: { categorySlug: "asc" } }, assets: { orderBy: { id: "asc" } },
    }, orderBy: { id: "asc" },
  });
  const settings = await tx.setting.findMany({
    where: { key: { in: inputs.map(r => supplierAvailabilityKey(r.id)) } }, orderBy: { key: "asc" },
  });
  const byId = new Map(products.map(p => [p.id, p]));
  const byKey = new Map(settings.map(s => [s.key, s.value]));
  const rows = inputs.map(r => {
    const p = byId.get(r.id);
    const raw = byKey.get(supplierAvailabilityKey(r.id));
    const before = parseSupplierAvailability(raw);
    const next = nextSupplierAvailabilityReceipt({ productId: r.id, supplierNo: r.sourceNo, checkedAt }, state, before);
    const restocked = next.v === 2 && next.restockedAt === checkedAt && before?.state === "SOLD_OUT";
    let result = state === "SOLD_OUT" ? "품절 확인 기록 저장" :
      restocked ? "재입고 확인 기록 저장" : "판매가능 확인 기록 저장";
    let eligible = true;
    if (!p) { result = "상품 없음"; eligible = false; }
    else if (pilotSupplierLink(p)?.productNo !== r.sourceNo || !owners.get(r.sourceNo)?.includes(p.id)) {
      result = "도매처 상품번호 불일치"; eligible = false;
    } else if (owners.get(r.sourceNo)?.length !== 1) {
      result = "도매처 상품번호 중복 확인 필요"; eligible = false;
    } else if (raw !== undefined && (!before || before.productId !== r.id)) {
      result = "기존 확인 기록 검토 필요"; eligible = false;
    } else if (before && before.supplierNo !== r.sourceNo) {
      result = "기존 확인 기록의 원본번호 불일치"; eligible = false;
    } else if (before && before.checkedAt > checkedAt) {
      result = "기존 확인보다 오래된 기록"; eligible = false;
    } else if (before && before.checkedAt === checkedAt) {
      eligible = false;
      result = before.supplierNo === r.sourceNo && before.state === state ? "이미 동일" : "동일 확인시각 상충";
    }
    return { ...r, name: p?.name ?? "", productStatus: p?.status ?? "", before, next, result, eligible, restocked: eligible && restocked };
  });
  const token = createHash("sha256").update(JSON.stringify({
    rule: ACTION, state, checkedAt, inputs, products, settings, rows, ownerProof: inputs.map(i => owners.get(i.sourceNo) ?? []),
  })).digest("hex");
  const count = rows.filter(r => r.eligible).length;
  const unchanged = rows.filter(r => r.result === "이미 동일").length;
  return { products, settings, rows, token, count, unchanged, held: rows.length - count - unchanged };
}

export async function previewSupplierAvailability(inputs: Input[], state: SupplierAvailabilityState, checkedAt: string) {
  await requireAdmin();
  if (!validInput(inputs) || !validEvidence(state, checkedAt))
    return { error: "상품 ID·도매처 번호 중복 없는 1~80개 및 실제 확인시각을 입력하세요." };
  try {
    const { rows, token, count, unchanged, held } = await db.$transaction(tx => read(tx, inputs, state, checkedAt), { isolationLevel: "Serializable", timeout: 30000 });
    return { rows, token, count, unchanged, held };
  } catch { return { error: "품절 확인 기록 미리보기 실패. 저장되지 않았습니다." }; }
}

export async function applySupplierAvailability(inputs: Input[], state: SupplierAvailabilityState, checkedAt: string, token: string) {
  const admin = await requireAdmin();
  if (!validInput(inputs) || !validEvidence(state, checkedAt) || typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))
    return { error: "유효한 최신 미리보기 먼저 진행해주세요." };
  try {
    const result = await db.$transaction(async tx => {
      const before = await read(tx, inputs, state, checkedAt);
      if (before.token !== token) throw Error("STALE");
      const planned = before.rows.filter(r => r.eligible);
      const saved = new Map(planned.map(r => [supplierAvailabilityKey(r.id), JSON.stringify(r.next)]));
      for (const [key, value] of saved) {
        await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
      }
      if (planned.length) {
        const audited = await tx.auditLog.createMany({
          data: planned.map(r => ({
            actorId: admin.id, actorName: (admin.companyName || admin.email).slice(0, 120), actorRole: admin.role,
            action: ACTION, target: "product", targetId: r.id,
            summary: (r.name + (state === "SOLD_OUT" ? " 도매처 품절 확인 표시" : r.restocked ? " 도매처 재입고 확인" : " 도매처 판매가능 확인")).slice(0, 300),
            meta: JSON.stringify({ before: r.before, after: r.next, previewHash: token }),
          })),
        });
        if (audited.count !== planned.length) throw Error("AUDIT");
      }
      const after = await read(tx, inputs, state, checkedAt);
      if (JSON.stringify(before.products) !== JSON.stringify(after.products)) throw Error("PRODUCT_CHANGED");
      const settings = new Map(before.settings.map(s => [s.key, s.value]));
      for (const [key, value] of saved) settings.set(key, value);
      if (after.settings.length !== settings.size || after.settings.some(s => settings.get(s.key) !== s.value)) throw Error("VERIFY");
      // A repeat observation is not a new restock notification.
      const restocked = planned.filter(r => r.restocked).map(r => ({ id: r.id, sourceNo: r.sourceNo, name: r.name, checkedAt }));
      return { saved: planned.length, unchanged: before.unchanged, held: before.held, ...(restocked.length ? { restocked } : {}) };
    }, { isolationLevel: "Serializable", timeout: 60000 });
    if (result.saved) try { revalidatePath("/admin/products"); } catch {}
    return result;
  } catch (e) {
    return { error: (e as Error)?.message === "STALE" ? "미리보기 이후 데이터가 달라졌습니다. 다시 조회하세요." :
      "품절 확인 기록 저장 실패·전체 묶음 롤백되었습니다. 다시 조회하세요." };
  }
}
