import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => {
  const url = process.env.GENERAL_PACK_TEST_URL;
  return { url, ok: url === "postgresql://general_pack@127.0.0.1:55496/postgres?schema=public" };
});
const auth = vi.hoisted(() => ({ allowed: true }));
vi.mock("@/lib/auth", () => ({
  requireAdmin: async () => {
    if (!auth.allowed) throw Error("DENIED");
    return { id: "qa-general-pack-admin", role: "ADMIN", email: "qa@example.invalid", companyName: "QA" };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/db", async () => {
  const { PrismaClient } = await import("@prisma/client");
  return { db: config.ok ? new PrismaClient({ datasourceUrl: config.url }) : null };
});
import { db } from "@/lib/db";
import { previewVerifiedGeneralPacking, applyVerifiedGeneralPacking } from "./admin-verified-general-packing";

const ids = Array.from({ length: 80 }, (_, i) => ({ id: "qa-general-" + String(i).padStart(3, "0"), sourceNo: String(900000000 + i) }));
const sourceUrl = (n: string) => "https://0625.co.kr/product/detail.html?product_no=" + n;
const makeProduct = (id: string, sourceNo: string, i: number) => ({
  id, name: "QA " + i, brand: "기타 브랜드", categorySlug: "qa-general", sku: "QA-GENERAL-" + i,
  basePrice: 27000, stock: 0, trackStock: false, status: "HIDDEN", publishRequestedAt: null as Date | null,
  sourceId: "lovemall:" + sourceNo, sourceUrl: sourceUrl(sourceNo),
  description: "[상품 정보]\n상품명: QA " + i + "\n공급가: 9,500원\n[원본] " + sourceUrl(sourceNo) +
    "\n[러브몰 참고가] 9,500원 (매입가)\n[도매처 링크 관리 TEST]",
});
const normal = { name: "일반포장", unitPrice: 0, stock: 0, trackStock: false, sortOrder: 0, active: true };
const auditAction = "VERIFIED_GENERAL_PACKING_ONLY_V1";
const snap = () => db.product.findMany({
  orderBy: { id: "asc" },
  include: {
    priceTiers: { orderBy: { id: "asc" } }, options: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
    categories: { orderBy: { categorySlug: "asc" } }, assets: { orderBy: { id: "asc" } },
  },
});
const audit = () => db.auditLog.findMany({ orderBy: { id: "asc" }, where: { action: auditAction } });
const preview = async (rows = ids) => {
  const result = await previewVerifiedGeneralPacking(rows);
  if (!result.rows) throw Error(result.error);
  return result;
};
const noOptionOutside = "qa-general-outside-no-option";

describe.skipIf(!config.ok)("actual isolated PostgreSQL verified general packing", () => {
  beforeAll(async () => {
    expect(await db.product.count()).toBe(0);
    expect(await db.auditLog.count()).toBe(0);
    await db.category.create({ data: { slug: "qa-general", name: "QA synthetic" } });
    await db.product.createMany({
      data: ids.map((r, i) => {
        const p = makeProduct(r.id, r.sourceNo, i);
        if (i === 0) p.status = "ACTIVE";
        if (i === 1) p.publishRequestedAt = new Date("2026-01-01");
        if (i === 5) p.sourceUrl = sourceUrl("999999999"); // conflicting source evidence, held
        if (i === 6) return { ...p, sku: null };
        if (i === 9) p.basePrice = 0;
        return p;
      }),
    });
    await db.priceTier.createMany({ data: ids.filter((_, i) => i !== 9).map(r => ({ productId: r.id, minQty: 1, unitPrice: 13400 })) });
    await db.productCategory.createMany({ data: ids.map(r => ({ productId: r.id, categorySlug: "qa-general" })) });
    await db.productAsset.createMany({ data: ids.map(r => ({ productId: r.id, kind: "MAIN", url: "/qa.png", bytes: 5, originalSha256: "qa-sha" })) });
    await db.productOption.createMany({
      data: [
        { productId: ids[2].id, name: "QA 기존 옵션", unitPrice: 15000 },
        { productId: ids[3].id, ...normal },
        { productId: ids[4].id, ...normal },
        { productId: ids[4].id, name: "매장용포장", sortOrder: 1 },
        { productId: ids[7].id, ...normal, unitPrice: 123 },
        { productId: ids[10].id, ...normal, active: false },
        { productId: ids[11].id, ...normal, sortOrder: 3 },
      ],
    });
    // Independent catalog source repeat including older manual row without sourceId or marker.
    await db.product.create({
      data: { ...makeProduct("qa-general-source-duplicate", ids[8].sourceNo, 81), sourceId: null, description: "[원본] " + sourceUrl(ids[8].sourceNo) },
    });
    // Case-insensitive duplicate SKU not in input list.
    await db.product.create({
      data: { ...makeProduct("qa-general-sku-duplicate", "900000081", 82), sku: "qa-general-12" },
    });
    // Verified truly-optionless outside the packing whitelist: must not get a new option.
    await db.product.create({ data: makeProduct(noOptionOutside, "900000082", 83) });
  }, 30000);

  afterAll(async () => await db?.$disconnect());

  it("retains admin-only boundary and rejects malformed, duplicate tuple and over 80 inputs", async () => {
    auth.allowed = false;
    await expect(previewVerifiedGeneralPacking(ids)).rejects.toThrow("DENIED");
    await expect(applyVerifiedGeneralPacking(ids, "a".repeat(64))).rejects.toThrow("DENIED");
    auth.allowed = true;
    const before = await snap();
    const single = ids[13];
    for (const input of [
      [], null, [null], [single, single], [{ ...single, id: ids[14].id }, single],
      [{ ...single, sourceNo: "abc" }], [{ ...single, invalid: true }], [...ids, { id: "extra", sourceNo: "999" }],
    ]) {
      expect(await previewVerifiedGeneralPacking(input as typeof ids)).toHaveProperty("error");
      expect(await applyVerifiedGeneralPacking(input as typeof ids, "a".repeat(64))).toHaveProperty("error");
    }
    expect(await snap()).toEqual(before);
    expect(await audit()).toEqual([]);
  });

  it("read-only preview holds active/pending/duplicate/invalid price/mismatched source/existing options; exact single general only is no-op", async () => {
    const before = await snap();
    const p = await preview();
    expect([p.count, p.unchanged, p.held]).toEqual([67, 1, 12]);
    expect(p.rows.slice(0, 13).map(r => r.state)).toEqual([
      "숨김·판매 요청 없음 조건 불충족", "숨김·판매 요청 없음 조건 불충족",
      "기존 옵션 별도 검토", "이미 동일", "기존 옵션 별도 검토",
      "도매처 상품번호 불일치", "품번/가격 검수 필요", "기존 옵션 별도 검토",
      "도매처 상품번호 중복 확인 필요", "품번/가격 검수 필요",
      "기존 옵션 별도 검토", "기존 옵션 별도 검토", "품번 중복 확인 필요",
    ]);
    expect(p.rows.every(r => r.before.length === 0 || r.eligible === false)).toBe(true);
    const mismatch = await preview([{ ...ids[13], sourceNo: "123" }]);
    expect(mismatch.count).toBe(0);
    expect(mismatch.rows[0].state).toBe("도매처 상품번호 불일치");
    const unknown = await preview([{ id: "qa-missing", sourceNo: "123" }]);
    expect(unknown.rows[0].state).toBe("상품 없음");
    expect(await snap()).toEqual(before);
    expect(await audit()).toEqual([]);
  });

  it("stale product or option state aborts whole batch", async () => {
    const p = await preview();
    await db.product.update({ where: { id: ids[13].id }, data: { name: "QA concurrent" } });
    let before = await snap();
    expect(await applyVerifiedGeneralPacking(ids, p.token)).toMatchObject({ error: expect.stringContaining("다시 조회") });
    expect(await snap()).toEqual(before);
    const fresh = await preview();
    const option = await db.productOption.create({ data: { productId: ids[14].id, name: "Concurrent option" } });
    before = await snap();
    expect(await applyVerifiedGeneralPacking(ids, fresh.token)).toHaveProperty("error");
    expect(await snap()).toEqual(before);
    await db.productOption.delete({ where: { id: option.id } });
    expect(await audit()).toEqual([]);
  });

  it("a new duplicate outside the input whitelist stales the old preview and is held on re-preview", async () => {
    const old = await preview();
    const dupe = await db.product.create({
      data: { ...makeProduct("qa-general-new-duplicate", ids[15].sourceNo, 84), sourceId: null, description: "[원본] " + sourceUrl(ids[15].sourceNo) },
    });
    const before = await snap();
    expect(await applyVerifiedGeneralPacking(ids, old.token)).toHaveProperty("error");
    expect(await snap()).toEqual(before);
    const fresh = await preview();
    expect(fresh.rows[15].state).toBe("도매처 상품번호 중복 확인 필요");
    expect(fresh.count).toBe(66);
    await db.product.delete({ where: { id: dupe.id } });
    expect(await audit()).toEqual([]);
  });

  it("audit insert failure rolls back every newly attempted option", async () => {
    const p = await preview();
    const before = await snap();
    await db.$executeRawUnsafe("CREATE FUNCTION qa_fail_general_pack() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'qa'; END; $$");
    await db.$executeRawUnsafe('CREATE TRIGGER qa_fail_general_pack BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION qa_fail_general_pack()');
    try {
      expect(await applyVerifiedGeneralPacking(ids, p.token)).toMatchObject({ error: expect.stringContaining("롤백") });
      expect(await snap()).toEqual(before);
      expect(await audit()).toEqual([]);
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER qa_fail_general_pack ON "AuditLog"');
      await db.$executeRawUnsafe("DROP FUNCTION qa_fail_general_pack()");
    }
  });

  it("real 80-row batch adds exactly one zero-extra option to 67 eligible, preserves every other row/field, retains HIDDEN and audits exactly", async () => {
    const p = await preview(), before = await snap();
    expect(await applyVerifiedGeneralPacking(ids, p.token)).toEqual({ saved: 67, held: 12, unchanged: 1, options: 67 });
    const after = await snap();
    const eligible = new Set(p.rows.filter(r => r.eligible).map(r => r.id));
    for (const [i, old] of before.entries()) {
      const actual = after[i];
      const { options: oldOptions, ...oldOther } = old;
      const { options: actualOptions, ...actualOther } = actual;
      expect(actualOther).toEqual(oldOther); // price tiers, assets, category, source, stock, sale state unchanged.
      if (eligible.has(old.id)) {
        expect(oldOptions).toEqual([]);
        expect(actual.status).toBe("HIDDEN");
        expect(actualOptions).toHaveLength(1);
        expect(actualOptions[0]).toMatchObject({ productId: old.id, ...normal });
      } else {
        expect(actualOptions).toEqual(oldOptions);
      }
    }
    expect(after.find(r => r.id === noOptionOutside)?.options).toEqual([]);
    const audits = await audit();
    expect(audits).toHaveLength(67);
    for (const row of audits) {
      expect(eligible.has(row.targetId)).toBe(true);
      expect(JSON.parse(row.meta)).toMatchObject({ before: [], after: [normal], previewHash: p.token, status: "HIDDEN" });
    }
    expect(await applyVerifiedGeneralPacking(ids, p.token)).toHaveProperty("error");
    const next = await preview();
    expect([next.count, next.unchanged, next.held]).toEqual([0, 68, 12]);
    expect(await applyVerifiedGeneralPacking(ids, next.token)).toEqual({ saved: 0, held: 12, unchanged: 68, options: 0 });
    expect(await snap()).toEqual(after);
    expect(await audit()).toEqual(audits);
  });
});
