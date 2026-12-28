"use server";

import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { hasSupplierLinkPilot, pilotSupplierLink, SUPPLIER_LINK_PILOT_MARKER } from "@/lib/supplierLinkPilot";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";

type Input = { id: string; sourceNo: string };
import { ADMIN_CATALOG_MAX_ROWS as MAX_CATALOG, assertCompleteCatalog } from "@/lib/catalogCapacity";
const MAX_BATCH = 80, PACK = "일반포장";
const RULE = "VERIFIED_GENERAL_PACKING_ONLY_V1";
const newOption = { name: PACK, unitPrice: 0, stock: 0, trackStock: false, sortOrder: 0, active: true } as const;
const validInput = (value: unknown): value is Input[] => {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_BATCH) return false;
  if (!value.every(r => r && typeof r === "object" && !Array.isArray(r) && Object.keys(r).length === 2 &&
    typeof r.id === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(r.id) &&
    typeof r.sourceNo === "string" && /^\d{1,15}$/.test(r.sourceNo))) return false;
  return new Set(value.map(r => r.id)).size === value.length && new Set(value.map(r => r.sourceNo)).size === value.length;
};
const exactGeneral = (o: { name: string; unitPrice: number; stock: number; trackStock: boolean; sortOrder: number; active: boolean }) =>
  o.name === PACK && o.unitPrice === 0 && o.stock === 0 && !o.trackStock && o.sortOrder === 0 && o.active;

// 공급처 번호 중복 확인: 표시 마커 없는 기존 상품과 상충하는 번호 근거도 포함한다.
// 검증된 한 상품의 실제 매핑 자체는 원래 pilotSupplierLink 규칙을 통과해야 한다.
type Identity = { id: string; sourceId: string | null; sourceUrl: string; description: string; sku: string | null };
function sourceClaims(row: Identity): Set<string> {
  const result = new Set<string>();
  const idClaim = row.sourceId?.match(/^lovemall:(\d{1,15})$/)?.[1];
  if (idClaim) result.add(idClaim);
  const links = [row.sourceUrl, ...[...row.description.matchAll(/^\s*\[원본\][ \t]+([^\r\n]+)$/gm)].map(m => m[1])];
  for (const sourceUrl of links) {
    const claim = pilotSupplierLink({ ...row, sourceUrl, sourceId: null, description: SUPPLIER_LINK_PILOT_MARKER })?.productNo;
    if (claim) result.add(claim);
  }
  if (!hasSupplierLinkPilot(row.description)) {
    const claim = pilotSupplierLink({ ...row, description: row.description+"\n"+SUPPLIER_LINK_PILOT_MARKER })?.productNo;
    if (claim) result.add(claim);
  }
  return result;
}

async function read(tx: Prisma.TransactionClient, inputs: Input[]) {
  // All rows are read only for source/sku uniqueness; the private approved list lives in admin input, not public source code.
  const identities = await tx.product.findMany({
    take: MAX_CATALOG + 1, orderBy: { id: "asc" },
    select: { id: true, sourceId: true, sourceUrl: true, description: true, sku: true },
  });
  assertCompleteCatalog(identities);
  const sourceOwners = new Map<string, string[]>(), skuOwners = new Map<string, string[]>();
  const add = (map: Map<string,string[]>, key: string, id: string) => { const list = map.get(key) ?? []; list.push(id); map.set(key, list); };
  for (const p of identities) {
    for (const no of sourceClaims(p)) add(sourceOwners, no, p.id);
    const sku = p.sku?.trim().toUpperCase();
    if (sku) add(skuOwners, sku, p.id);
  }

  const all = await tx.product.findMany({
    where: { id: { in: inputs.map(r => r.id) } },
    include: {
      options: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
      priceTiers: { orderBy: { id: "asc" } },
      categories: { orderBy: { categorySlug: "asc" } },
      assets: { orderBy: { id: "asc" } },
    },
    orderBy: { id: "asc" },
  });
  const byId = new Map(all.map(p => [p.id, p]));
  const rows = inputs.map(r => {
    const p = byId.get(r.id);
    if (!p) return { ...r, name: "", sku: null, status: "", state: "상품 없음", before: [], eligible: false };
    const link = pilotSupplierLink(p);
    const sourceIds = sourceOwners.get(r.sourceNo) ?? [];
    const skuIds = skuOwners.get(p.sku?.trim().toUpperCase() ?? "") ?? [];
    const before = p.options.map(o => ({
      id: o.id, name: o.name, unitPrice: o.unitPrice, stock: o.stock,
      trackStock: o.trackStock, sortOrder: o.sortOrder, active: o.active,
    }));
    let state = "검증된 일반포장 추가";
    if (p.status !== "HIDDEN" || p.publishRequestedAt) state = "숨김·판매 요청 없음 조건 불충족";
    else if (link?.productNo !== r.sourceNo || !sourceIds.includes(p.id)) state = "도매처 상품번호 불일치";
    else if (sourceIds.length !== 1) state = "도매처 상품번호 중복 확인 필요";
    else if (!p.sku?.trim() || p.basePrice <= 0 || !p.priceTiers.some(t => t.minQty === 1 && t.unitPrice > 0)) state = "품번/가격 검수 필요";
    else if (skuIds.length !== 1) state = "품번 중복 확인 필요";
    else if (before.length === 1 && exactGeneral(before[0])) state = "이미 동일";
    else if (before.length) state = "기존 옵션 별도 검토";
    return { ...r, name: p.name, sku: p.sku, status: p.status, before, state, eligible: state === "검증된 일반포장 추가" };
  });
  // Include only relevant duplicate ownership proof and full requested-row state in the preview fingerprint.
  const ownership = inputs.map(r => ({
    sourceNo: r.sourceNo, sourceIds: sourceOwners.get(r.sourceNo) ?? [],
    skuIds: skuOwners.get(byId.get(r.id)?.sku?.trim().toUpperCase() ?? "") ?? [],
  }));
  const token = createHash("sha256").update(JSON.stringify({ rule: RULE, inputs, all, rows, ownership })).digest("hex");
  const count = rows.filter(r => r.eligible).length;
  const unchanged = rows.filter(r => r.state === "이미 동일").length;
  return { all, rows, token, count, unchanged, held: rows.length - count - unchanged };
}

export async function previewVerifiedGeneralPacking(inputs: Input[]) {
  await requireAdmin();
  if (!validInput(inputs)) return { error: "검증 목록의 중복 없는 상품 ID와 도매처 상품번호를 1~80개 입력하세요." };
  try {
    const { rows, token, count, unchanged, held } = await db.$transaction(tx => read(tx, inputs), { isolationLevel: "Serializable", timeout: 30000 });
    return { rows, token, count, unchanged, held };
  } catch {
    return { error: "일반포장 미리보기 실패. 기존 상품을 수정하지 않았습니다." };
  }
}

export async function applyVerifiedGeneralPacking(inputs: Input[], token: string) {
  const admin = await requireAdmin();
  if (!validInput(inputs) || typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return { error: "유효한 최신 미리보기 먼저 진행해주세요." };
  try {
    const result = await db.$transaction(async tx => {
      const before = await read(tx, inputs);
      if (before.token !== token) throw Error("STALE");
      const planned = before.rows.filter(r => r.eligible);
      const saved = new Set(planned.map(r => r.id));
      if (planned.length) {
        const inserted = await tx.productOption.createMany({
          data: planned.map(r => ({ productId: r.id, ...newOption })),
        });
        if (inserted.count !== planned.length) throw Error("COUNT");
        const audited = await tx.auditLog.createMany({
          data: planned.map(r => ({
            actorId: admin.id, actorName: (admin.companyName || admin.email).slice(0, 120), actorRole: admin.role,
            action: RULE, target: "product", targetId: r.id,
            summary: (r.name + " 검증된 일반포장 옵션 1개 추가").slice(0, 300),
            meta: JSON.stringify({ sourceNo: r.sourceNo, before: r.before, after: [newOption], previewHash: token, status: "HIDDEN" }),
          })),
        });
        if (audited.count !== planned.length) throw Error("AUDIT_COUNT");
      }
      const after = await read(tx, inputs);
      const strip = (r: typeof before.all[number]) => { const { options: _, ...other } = r; return other; };
      if (JSON.stringify(before.all.map(strip)) !== JSON.stringify(after.all.map(strip))) throw Error("OTHER_FIELDS_CHANGED");
      const afterById = new Map(after.all.map(r => [r.id, r]));
      for (const p of before.all) {
        const cur = afterById.get(p.id);
        if (!cur) throw Error("MISSING");
        if (saved.has(p.id)) {
          if (p.status !== "HIDDEN" || cur.status !== "HIDDEN" || cur.publishRequestedAt || cur.options.length !== 1 || !exactGeneral(cur.options[0])) throw Error("VERIFY");
        } else if (JSON.stringify(cur.options) !== JSON.stringify(p.options)) {
          throw Error("UNRELATED_OPTIONS_CHANGED");
        }
      }
      return { saved: planned.length, held: before.held, unchanged: before.unchanged, options: planned.length };
    }, { isolationLevel: "Serializable", timeout: 60000 });
    if (result.saved) try { revalidatePath("/", "layout"); } catch {}
    return result;
  } catch (e) {
    return { error: (e as Error)?.message === "STALE" ? "미리보기 이후 데이터가 달라졌습니다. 다시 조회하세요." :
      "일반포장 저장 실패·전체 묶음 롤백되었습니다. 다시 조회하세요." };
  }
}
