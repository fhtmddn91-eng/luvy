import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  formatSupplierCheckedAt, parseSupplierAvailability, supplierAvailabilityKey, supplierSoldOutReceipt,
  supplierRestockReceipt, nextSupplierAvailabilityReceipt,
  type SupplierAvailabilityReceipt,
} from "@/lib/adminSupplierAvailability";

const config = vi.hoisted(() => {
  const url = process.env.SUPPLIER_BADGE_TEST_URL;
  return { url, ok: url === "postgresql://badge_qa@127.0.0.1:55497/postgres?schema=public" };
});
const auth = vi.hoisted(() => ({ allowed: true }));
vi.mock("@/lib/auth", () => ({
  requireAdmin: async () => {
    if (!auth.allowed) throw Error("DENIED");
    return { id: "qa-badge-admin", role: "ADMIN", email: "qa@example.invalid", companyName: "QA" };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/db", async () => {
  const { PrismaClient } = await import("@prisma/client");
  return { db: config.ok ? new PrismaClient({ datasourceUrl: config.url }) : null };
});
import { db } from "@/lib/db";
import { previewSupplierAvailability, applySupplierAvailability } from "./admin-supplier-availability";

const DATE = "2026-12-27T09:29:00.000Z", OLD = "2026-12-27T09:28:00.000Z", NEW = "2026-12-27T09:30:00.000Z";
const ids = Array.from({ length: 9 }, (_, i) => ({ id: "qa-badge-" + i, sourceNo: String(990000000 + i) }));
const uri = (n: string) => "https://0625.co.kr/product/detail.html?product_no=" + n;
const product = (r: { id: string; sourceNo: string }, sku: string) => ({
  id: r.id, name: "QA "+sku, brand: "QA", sku, categorySlug: "qa-badge", status: "HIDDEN", stock: 0, trackStock: false,
  basePrice: 25000, sourceId: "lovemall:"+r.sourceNo, sourceUrl: uri(r.sourceNo),
  description: "상품명: QA\n[원본] "+uri(r.sourceNo)+"\n[도매처 링크 관리 TEST]",
});
const receipt = (r: { id: string; sourceNo: string }, checkedAt = DATE, state: "SOLD_OUT" | "CLEAR" = "SOLD_OUT"): SupplierAvailabilityReceipt =>
  ({ v: 1, productId: r.id, supplierNo: r.sourceNo, checkedAt, state });
const actionName = "PRODUCT_SUPPLIER_AVAILABILITY";
const snapshotProducts = () => db.product.findMany({
  orderBy: { id: "asc" }, include: {
    priceTiers: { orderBy: { id: "asc" } }, options: { orderBy: { id: "asc" } },
    categories: { orderBy: { categorySlug: "asc" } }, assets: { orderBy: { id: "asc" } },
  },
});
const snapshotSettings = () => db.setting.findMany({ orderBy: { key: "asc" } });
const logs = () => db.auditLog.findMany({ where: { action: actionName }, orderBy: { id: "asc" } });
const preview = async (input = ids.slice(0, 8), state: "SOLD_OUT" | "CLEAR" = "SOLD_OUT", checkedAt = DATE) => {
  const p = await previewSupplierAvailability(input, state, checkedAt);
  if (!p.rows) throw Error(p.error);
  return p;
};

describe("supplier receipt helper", () => {
  it("only exact matching sold-out receipt displays; not own stock/HIDDEN, absent/clear/malformed/future/old mapping", () => {
    const p = product(ids[0], "QA0"), value = JSON.stringify(receipt(ids[0]));
    expect(supplierSoldOutReceipt(p, value)).toEqual(receipt(ids[0]));
    expect(supplierSoldOutReceipt(p, undefined)).toBeNull();
    expect(supplierSoldOutReceipt(p, "not json")).toBeNull();
    expect(supplierSoldOutReceipt(p, JSON.stringify(receipt(ids[0], DATE, "CLEAR")))).toBeNull();
    expect(supplierSoldOutReceipt({ ...p, sourceId: "lovemall:123", sourceUrl: uri("123"), description: "[도매처 링크 관리 TEST]" }, value)).toBeNull();
    expect(supplierSoldOutReceipt({ ...p, description: "" }, value)).toBeNull();
    expect(supplierSoldOutReceipt(p, JSON.stringify(receipt(ids[1])))).toBeNull();
    expect(supplierSoldOutReceipt(p, JSON.stringify(receipt(ids[0], new Date(Date.now()+600_000).toISOString())))).toBeNull();
  });
  it("restock only follows exact prior sold-out, retained on later checks, future/inconsistent/legacy clear never masquerades", () => {
    const p = product(ids[0], "QA0");
    const before = receipt(ids[0], OLD);
    const next = nextSupplierAvailabilityReceipt({productId:p.id,supplierNo:ids[0].sourceNo,checkedAt:DATE},"CLEAR",before);
    expect(next).toEqual({v:2,productId:p.id,supplierNo:ids[0].sourceNo,checkedAt:DATE,state:"CLEAR",priorSoldOutAt:OLD,restockedAt:DATE});
    expect(supplierRestockReceipt(p,JSON.stringify(next))).toEqual(next);
    expect(supplierSoldOutReceipt(p,JSON.stringify(next))).toBeNull();
    const later = nextSupplierAvailabilityReceipt({productId:p.id,supplierNo:ids[0].sourceNo,checkedAt:NEW},"CLEAR",next);
    expect(later).toEqual({...next,checkedAt:NEW});
    expect(nextSupplierAvailabilityReceipt({productId:p.id,supplierNo:ids[0].sourceNo,checkedAt:NEW},"SOLD_OUT",later).v).toBe(1);
    const normal = nextSupplierAvailabilityReceipt({productId:p.id,supplierNo:ids[0].sourceNo,checkedAt:DATE},"CLEAR",null);
    expect(normal.v).toBe(1);expect(supplierRestockReceipt(p,JSON.stringify(normal))).toBeNull();
    const wrong = nextSupplierAvailabilityReceipt({productId:p.id,supplierNo:ids[0].sourceNo,checkedAt:DATE},"CLEAR",receipt(ids[1],OLD));
    expect(wrong.v).toBe(1);
    expect(supplierRestockReceipt(p,JSON.stringify({...next,supplierNo:"1"}))).toBeNull();
    expect(supplierRestockReceipt(p,JSON.stringify({...next,restockedAt:OLD}))).toBeNull();
    expect(supplierRestockReceipt(p,JSON.stringify({...next,checkedAt:new Date(Date.now()+600000).toISOString()}))).toBeNull();
    expect(parseSupplierAvailability(JSON.stringify({...next,extra:true}))).toBeNull();
  });
  it("past supplier check is preserved and shown in explicit KST time", () => {
    expect(formatSupplierCheckedAt(DATE)).toBe("2026-12-27 18:29 KST");
    expect(parseSupplierAvailability(JSON.stringify(receipt(ids[0])))).toEqual(receipt(ids[0]));
    expect(parseSupplierAvailability(JSON.stringify({ ...receipt(ids[0]), checkedAt: "2026-02-30T09:00:00.000Z" }))).toBeNull();
  });
});

describe.skipIf(!config.ok)("actual isolated PostgreSQL supplier availability records", () => {
  beforeAll(async () => {
    expect(await db.product.count()).toBe(0);
    expect(await db.setting.count()).toBe(0);
    await db.category.create({ data: { slug: "qa-badge", name: "QA" } });
    await db.product.createMany({ data: ids.map((r, i) => {
      const p = product(r, "SKU-"+i);
      if (i === 0) p.status = "ACTIVE";
      if (i === 5) p.sourceUrl = uri("123"); // conflicted mapping
      return p;
    }) });
    await db.priceTier.createMany({ data: ids.map(r => ({ productId: r.id, minQty: 1, unitPrice: 13400 })) });
    await db.productCategory.createMany({ data: ids.map(r => ({ productId: r.id, categorySlug: "qa-badge" })) });
    await db.productAsset.createMany({ data: ids.map(r => ({ productId: r.id, kind: "MAIN", url: "/qa.png" })) });
    await db.productOption.create({ data: { productId: ids[1].id, name: "일반포장", unitPrice: 0 } });
    await db.product.create({ data: { ...product({ id: "qa-badge-duplicate", sourceNo: ids[6].sourceNo }, "OTHER"), sourceId: null, description: "[원본] " + uri(ids[6].sourceNo) } });
    await db.setting.createMany({ data: [
      { key: "shipping_fee", value: "3500" },
      { key: supplierAvailabilityKey(ids[2].id), value: JSON.stringify(receipt(ids[2], NEW, "CLEAR")) },
      { key: supplierAvailabilityKey(ids[3].id), value: JSON.stringify(receipt(ids[3])) },
      { key: supplierAvailabilityKey(ids[4].id), value: JSON.stringify(receipt(ids[4], DATE, "CLEAR")) },
      { key: supplierAvailabilityKey(ids[7].id), value: "{bad" },
    ] });
  });

  afterAll(async () => await db?.$disconnect());

  it("requires admin and rejects malformed, duplicate, oversized and future input", async () => {
    auth.allowed = false;
    await expect(previewSupplierAvailability([ids[0]], "SOLD_OUT", DATE)).rejects.toThrow("DENIED");
    await expect(applySupplierAvailability([ids[0]], "SOLD_OUT", DATE, "a".repeat(64))).rejects.toThrow("DENIED");
    auth.allowed = true;
    for (const input of [[], null, [null], [ids[0], ids[0]], [ids[0], { id: "other", sourceNo: ids[0].sourceNo }], [{ id: ids[0].id, sourceNo: "abc" }], Array(81).fill(ids[0])]) {
      expect(await previewSupplierAvailability(input as typeof ids, "SOLD_OUT", DATE)).toHaveProperty("error");
    }
    expect(await previewSupplierAvailability([ids[0]], "SOLD_OUT", new Date(Date.now()+600_000).toISOString())).toHaveProperty("error");
    expect(await previewSupplierAvailability([ids[0]], "SOLD_OUT", "invalid")).toHaveProperty("error");
    expect(await logs()).toEqual([]);
  });

  it("preview-only finds exact product/source, holds stale/same-time conflict/mismatch/duplicate/corrupt, and includes ACTIVE/HIDDEN", async () => {
    const products = await snapshotProducts(), settings = await snapshotSettings();
    const p = await preview();
    expect([p.count, p.unchanged, p.held]).toEqual([2, 1, 5]);
    expect(p.rows.map(r => r.result)).toEqual([
      "품절 확인 기록 저장", "품절 확인 기록 저장", "기존 확인보다 오래된 기록", "이미 동일", "동일 확인시각 상충",
      "도매처 상품번호 불일치", "도매처 상품번호 중복 확인 필요", "기존 확인 기록 검토 필요",
    ]);
    expect(p.rows[0].productStatus).toBe("ACTIVE");
    expect(p.rows[1].productStatus).toBe("HIDDEN");
    expect((await preview([{ id: ids[0].id, sourceNo: "123" }])).held).toBe(1);
    expect((await preview([{ id: "qa-missing", sourceNo: "123" }])).rows[0].result).toBe("상품 없음");
    expect(await snapshotProducts()).toEqual(products);
    expect(await snapshotSettings()).toEqual(settings);
  });

  it("stale receipt or changed product prevents entire batch; audit failure rolls back all settings", async () => {
    let p = await preview();
    await db.product.update({ where: { id: ids[0].id }, data: { name: "QA concurrent" } });
    let before = await snapshotSettings();
    expect(await applySupplierAvailability(ids.slice(0, 8), "SOLD_OUT", DATE, p.token)).toMatchObject({ error: expect.stringContaining("다시 조회") });
    expect(await snapshotSettings()).toEqual(before);
    p = await preview();
    const key = supplierAvailabilityKey(ids[0].id);
    await db.setting.create({ data: { key, value: JSON.stringify(receipt(ids[0], OLD, "CLEAR")) } });
    before = await snapshotSettings();
    expect(await applySupplierAvailability(ids.slice(0, 8), "SOLD_OUT", DATE, p.token)).toHaveProperty("error");
    expect(await snapshotSettings()).toEqual(before);
    p = await preview();
    await db.$executeRawUnsafe("CREATE FUNCTION qa_badge_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'qa'; END; $$");
    await db.$executeRawUnsafe('CREATE TRIGGER qa_badge_fail BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION qa_badge_fail()');
    try {
      expect(await applySupplierAvailability(ids.slice(0, 8), "SOLD_OUT", DATE, p.token)).toMatchObject({ error: expect.stringContaining("롤백") });
      expect(await snapshotSettings()).toEqual(before);
      expect(await logs()).toEqual([]);
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER qa_badge_fail ON "AuditLog"');
      await db.$executeRawUnsafe("DROP FUNCTION qa_badge_fail()");
    }
  });

  it("real mark receipt only; active/hidden and all product fields, unlisted own0 and shipping remain untouched; idempotent replay", async () => {
    const products = await snapshotProducts(), settings = await snapshotSettings();
    const p = await preview();
    expect(await applySupplierAvailability(ids.slice(0, 8), "SOLD_OUT", DATE, p.token)).toEqual({ saved: 2, unchanged: 1, held: 5 });
    expect(await snapshotProducts()).toEqual(products);
    const next = await snapshotSettings();
    const expected = new Map(settings.map(s => [s.key, s.value]));
    for (const r of ids.slice(0, 2)) expected.set(supplierAvailabilityKey(r.id), JSON.stringify(receipt(r)));
    expect(new Map(next.map(s => [s.key, s.value]))).toEqual(expected);
    expect(next.some(s => s.key === supplierAvailabilityKey(ids[8].id))).toBe(false);
    expect(await logs()).toHaveLength(2);
    expect(await applySupplierAvailability(ids.slice(0, 8), "SOLD_OUT", DATE, p.token)).toHaveProperty("error");
    const fresh = await preview();
    expect(await applySupplierAvailability(ids.slice(0, 8), "SOLD_OUT", DATE, fresh.token)).toEqual({ saved: 0, unchanged: 3, held: 5 });
    expect(await snapshotSettings()).toEqual(next);
    expect(await logs()).toHaveLength(2);
  });

  it("later verified clear removes badge, stores monotonic tombstone and blocks older/same-time contradictory re-mark", async () => {
    const products = await snapshotProducts(), p = await preview([ids[0]], "CLEAR", NEW);
    expect(p.rows[0].restocked).toBe(true);
    expect(await applySupplierAvailability([ids[0]], "CLEAR", NEW, p.token)).toMatchObject({ saved: 1, unchanged: 0, held: 0, restocked:[{id:ids[0].id,sourceNo:ids[0].sourceNo,checkedAt:NEW}] });
    const key = supplierAvailabilityKey(ids[0].id);
    const stored = await db.setting.findUniqueOrThrow({ where: { key } });
    expect(parseSupplierAvailability(stored.value)).toEqual({...receipt(ids[0], NEW, "CLEAR"),v:2,priorSoldOutAt:DATE,restockedAt:NEW});
    const p0 = (await db.product.findUniqueOrThrow({ where: { id: ids[0].id } }));
    expect(supplierSoldOutReceipt(p0, stored.value)).toBeNull();
    expect(supplierRestockReceipt(p0,stored.value)?.restockedAt).toBe(NEW);
    expect((await preview([ids[0]], "SOLD_OUT", DATE)).rows[0].result).toBe("기존 확인보다 오래된 기록");
    expect((await preview([ids[0]], "SOLD_OUT", NEW)).rows[0].result).toBe("동일 확인시각 상충");
    expect(await snapshotProducts()).toEqual(products);
    expect(await logs()).toHaveLength(3);
  });
  it("later clear check retains original event and does not notify twice; restock after next confirmed sold-out emits a new event only", async () => {
    const products=await snapshotProducts(), key=supplierAvailabilityKey(ids[0].id);
    const later="2026-12-27T09:31:00.000Z";
    const sold="2026-12-27T09:32:00.000Z";
    const again="2026-12-27T09:33:00.000Z";
    let p=await preview([ids[0]],"CLEAR",later);
    expect(p.rows[0].restocked).toBe(false);
    expect(await applySupplierAvailability([ids[0]],"CLEAR",later,p.token)).toEqual({saved:1,unchanged:0,held:0});
    expect(parseSupplierAvailability((await db.setting.findUniqueOrThrow({where:{key}})).value)).toMatchObject({v:2,restockedAt:NEW,checkedAt:later});
    p=await preview([ids[0]],"SOLD_OUT",sold);
    expect(await applySupplierAvailability([ids[0]],"SOLD_OUT",sold,p.token)).toEqual({saved:1,unchanged:0,held:0});
    expect(parseSupplierAvailability((await db.setting.findUniqueOrThrow({where:{key}})).value)).toMatchObject({v:1,state:"SOLD_OUT"});
    p=await preview([ids[0]],"CLEAR",again);
    expect(await applySupplierAvailability([ids[0]],"CLEAR",again,p.token)).toMatchObject({saved:1,restocked:[{id:ids[0].id,checkedAt:again}]});
    expect(parseSupplierAvailability((await db.setting.findUniqueOrThrow({where:{key}})).value)).toMatchObject({v:2,priorSoldOutAt:sold,restockedAt:again});
    expect(await snapshotProducts()).toEqual(products);
  });
});
