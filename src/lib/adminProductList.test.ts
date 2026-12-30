import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseProductListFilter, productListWhere, productListHref } from "./adminProductList";

const qa = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  count: vi.fn(),
  findMany: vi.fn(),
  groupBy: vi.fn(),
  settingFind: vi.fn(),
  hidden: vi.fn(),
  category: vi.fn(),
  setStatus: vi.fn(),
  setBrand: vi.fn(),
  deleteProduct: vi.fn(),
}));
vi.mock("@/lib/db", () => { const tx = { product: { count: qa.count, findMany: qa.findMany }, category: { findMany: qa.category }, productAsset: { groupBy: qa.groupBy }, setting: { findMany: qa.settingFind } }; return { db: { ...tx, $transaction: (f: (tx: unknown) => unknown) => f(tx) } }; });
vi.mock("@/lib/adminHiddenReview", () => ({ hiddenReviewSnapshot: qa.hidden }));
vi.mock("@/lib/auth", () => ({ requireAdmin: qa.requireAdmin }));
vi.mock("@/lib/categories", () => ({ getAllCategories: qa.category }));
vi.mock("@/lib/actions/admin-products", () => ({
  setProductStatus: qa.setStatus,
  setProductBrand: qa.setBrand,
  deleteProduct: qa.deleteProduct,
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) =>
    React.createElement("a", props, children),
}));
// 기존 독립 편집 도구는 실제 사용자 상호작용이 필요하므로 이 읽기 전용 목록 렌더에선 자리만 보존한다.
vi.mock("@/components/admin/ProductCategoryBatch", () => ({ ProductCategoryBatch: () => null }));
vi.mock("@/components/admin/ProductNameBatch", () => ({ ProductNameBatch: () => null }));
vi.mock("@/components/admin/HiddenCatalogBatch", () => ({ HiddenCatalogBatch: () => null }));
vi.mock("@/components/admin/VerifiedGeneralPackingBatch", () => ({ VerifiedGeneralPackingBatch: () => null }));
vi.mock("@/components/admin/SupplierAvailabilityBatch", () => ({ SupplierAvailabilityBatch: () => null }));

vi.mock("@/components/admin/BulkPublishSelection",()=>({BulkPublishSelection:({children}:{children:React.ReactNode})=>children,BulkPublishPageCheckbox:()=>null,BulkPublishRowCheckbox:()=>null}));

import AdminProductsPage from "@/app/admin/products/page";

describe("관리자 상품 상태 필터", () => {
  it("기본 및 잘못된 상태는 전체, 명시 허용 탭만 적용", () => {
    expect(parseProductListFilter({})).toEqual({ q: "", status: "ALL" });
    expect(parseProductListFilter({ status: "HIDDEN", q: "  A123  " })).toEqual({ q: "A123", status: "HIDDEN" });
    expect(parseProductListFilter({ status: "ACTIVE" }).status).toBe("ACTIVE");
    expect(parseProductListFilter({ status: "HOLD" }).status).toBe("HOLD");
    expect(parseProductListFilter({ status: "VERIFIED_HIDDEN" }).status).toBe("VERIFIED_HIDDEN");
    expect(parseProductListFilter({ status: "RESTOCKED" }).status).toBe("RESTOCKED");
    for (const status of ["hidden", "UNKNOWN", ["ACTIVE", "HIDDEN"], "all", null]) {
      expect(parseProductListFilter({ status }).status).toBe("ALL");
    }
    expect(parseProductListFilter({ q: ["a", "b"] }).q).toBe("");
  });
  it("기존 상품명/브랜드/대문자 품번 검색에 상태 조건을 AND로 결합", () => {
    const OR = [{ name: { contains: "a123" } }, { brand: { contains: "a123" } }, { sku: { contains: "A123" } }];
    expect(productListWhere("a123", "HIDDEN")).toEqual({ OR, status: "HIDDEN" });
    expect(productListWhere("a123", "ACTIVE")).toEqual({ OR, status: "ACTIVE" });
    expect(productListWhere("a123", "HOLD", ["qa1"])).toEqual({ OR, status: "HIDDEN", id: { notIn: ["qa1"] } });
    expect(productListWhere("a123", "VERIFIED_HIDDEN", ["qa1"])).toEqual({ OR, status: "HIDDEN", id: { in: ["qa1"] } });
    expect(productListWhere("a123", "RESTOCKED", ["qa1","qa2"], ["qa2"])).toEqual({ OR, status: "HIDDEN", id: { in: ["qa2"] } });
    expect(productListWhere("a123")).toEqual({ OR });
    expect(productListWhere("")).toEqual({});
  });
  it("탭/페이지 이동 주소는 검색어와 크기를 유지하고 선택 탭의 1페이지로 이동", () => {
    expect(productListHref("", "ALL", 20)).toBe("/admin/products");
    expect(productListHref("A123", "HIDDEN", 50, 3)).toBe("/admin/products?q=A123&status=HIDDEN&per=50&page=3");
    expect(productListHref("A123", "ACTIVE", 50)).toBe("/admin/products?q=A123&status=ACTIVE&per=50");
    expect(productListHref("A123", "ALL", 20)).toBe("/admin/products?q=A123");
    const url = new URL(productListHref("한글 & ?", "HIDDEN", 50), "http://localhost");
    expect(url.searchParams.get("q")).toBe("한글 & ?");
    expect(url.searchParams.get("status")).toBe("HIDDEN");
  });
});

type Fixture = { id: string; name: string; sku: string; status: string; publishRequestedAt: Date | null; brand: string };
const fixture = (index: number, status: string, publishRequestedAt: Date | null = null): Fixture & {
  categorySlug: string; sourceId: string | null; sourceUrl: string; description: string; trackStock: boolean; stock: number; image: string; priceTiers: { unitPrice: number }[];
} => ({
  id: "qa" + index, name: "품목-" + index, sku: "QA" + index, status, publishRequestedAt,
  brand: "검수브랜드", sourceId: null, sourceUrl: "", description: "", categorySlug: "qa-cat", trackStock: false, stock: 0, image: "", priceTiers: [{ unitPrice: 500 }],
});
const fixtures = [
  ...Array.from({ length: 53 }, (_, i) => fixture(i + 1, "HIDDEN", i === 0 ? new Date("2026-01-01") : null)),
  fixture(54, "ACTIVE"),
  fixture(55, "OTHER"),
].map(p=>[29,52,53].includes(Number(p.id.slice(2))) ? {...p,sourceId:"lovemall:"+p.id.slice(2),
  sourceUrl:"https://0625.co.kr/product/detail.html?product_no="+p.id.slice(2),
  description:"[도매처 링크 관리 TEST]"} : p);
function matched(where: ReturnType<typeof productListWhere>) {
  return fixtures.filter(p =>
    (!where.status || p.status === where.status) &&
    (!(where.id && typeof where.id === "object" && Array.isArray(where.id.in)) || where.id.in.includes(p.id)) &&
    (!(where.id && typeof where.id === "object" && Array.isArray(where.id.notIn)) || !where.id.notIn.includes(p.id)) &&
    (!where.OR || where.OR.some((row) => {
      const [field, filter] = Object.entries(row)[0] as [keyof Fixture, { contains: string }];
      return String(p[field]).includes(filter.contains);
    })),
  );
}

describe("실제 관리자 목록 진입점 렌더 (격리된 fixture DB)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    qa.requireAdmin.mockResolvedValue({ id: "qa" });
    qa.category.mockResolvedValue([{ slug: "qa-cat", name: "검수 카테고리" }]);
    qa.groupBy.mockResolvedValue([]);
    qa.settingFind.mockImplementation(async ({where})=>[29,52,53].filter(n=>where.key.in.includes("admin:supplier-availability:v1:qa"+n)).map(n=>({
      key:"admin:supplier-availability:v1:qa"+n,
      value:JSON.stringify({v:n===52?1:2,productId:"qa"+n,supplierNo:String(n),checkedAt:"2026-12-29T11:00:00.000Z",state:"CLEAR",
        ...(n===52?{}:{priorSoldOutAt:"2026-12-28T09:00:00.000Z",restockedAt:"2026-12-29T09:00:00.000Z"})})
    })));
    qa.hidden.mockImplementation(async (_tx, query) => {
      const ready = matched(productListWhere(query, "HIDDEN")).filter(p => Number(p.id.slice(2)) >= 30);
      return { verifiedIds: ready.map(p => p.id), restockedIds: ready.filter(p=>p.id==="qa53").map(p=>p.id), reviews: new Map(ready.map(p => [p.id, { ready: true, reasons: [], checkedAt: "2026-12-28T10:00:00.000Z" }])), capacityBlocked: false };
    });
    qa.count.mockImplementation(async ({ where }) => matched(where).length);
    qa.findMany.mockImplementation(async ({ where, skip, take }) => matched(where).slice(skip, skip + take));
  });

  async function page(params: Awaited<Parameters<typeof AdminProductsPage>[0]["searchParams"]> = {}) {
    const element = await AdminProductsPage({ searchParams: Promise.resolve(params) });
    return renderToStaticMarkup(element);
  }

  it("보류상품은 HIDDEN만 표시 (자동 판매요청 대기 및 일반 숨김 모두); 판매중·예외 상태 제외", async () => {
    const html = await page({ status: "HIDDEN", per: "50" });
    expect(qa.requireAdmin).toHaveBeenCalledOnce();
    expect(qa.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { status: "HIDDEN" }, skip: 0, take: 50 }));
    expect(html).toContain("전체 55개 · 판매중 1개 · 전체 숨김 53개 · 보류상품 29개 · 검수완료 숨김 24개");
    expect(html).toContain("판매 보류");
    expect(html).toContain("숨김");
    expect(html).toContain("품목-1");
    expect(html).not.toContain("품목-54");
    expect(html).not.toContain("품목-55");
    expect(html).toMatch(/href="\/admin\/products\?status=HIDDEN&amp;per=50" aria-current="page"/);
    expect(qa.setStatus).not.toHaveBeenCalled();
    expect(qa.setBrand).not.toHaveBeenCalled();
    expect(qa.deleteProduct).not.toHaveBeenCalled();
  });

  it("판매중·전체 탭은 각각 기존 상태 및 전상품을 조회", async () => {
    const active = await page({ status: "ACTIVE" });
    expect(active).toContain("품목-54");
    expect(active).not.toContain("품목-1<");
    expect(qa.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { status: "ACTIVE" }, skip: 0, take: 20 }));
    await page({});
    expect(qa.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: {}, skip: 0, take: 20 }));
  });

  it("보류 2페이지 및 편집 복귀 링크와 페이지 크기 변경까지 상태를 유지", async () => {
    const html = await page({ status: "HIDDEN", page: "2", per: "50" });
    expect(qa.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { status: "HIDDEN" }, skip: 50, take: 50 }));
    expect(html).toContain("2/2페이지");
    expect(html).toContain("품목-51");
    expect(html).toContain("품목-53");
    expect(html).not.toContain("품목-50");
    expect(html).toContain("back=%2Fadmin%2Fproducts%3Fstatus%3DHIDDEN%26per%3D50%26page%3D2");
    expect(html).toContain('href="/admin/products?status=HIDDEN"');
  });

  it("보류 내 검색 결과·탭 수·검색 폼 상태/50개 설정 일치, 편집 복귀 검색 유지", async () => {
    const html = await page({ status: "HIDDEN", q: "qa53", per: "50", page: "999" });
    expect(qa.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: productListWhere("qa53", "HIDDEN"), skip: 0, take: 50,
    }));
    expect(html).toContain("품목-53");
    expect(html).not.toContain("품목-54");
    expect(html).toContain("전체 1개 · 판매중 0개 · 전체 숨김 1개 · 보류상품 0개 · 검수완료 숨김 1개");
    expect(html).toContain('name="status" value="HIDDEN"');
    expect(html).toContain('name="per" value="50"');
    expect(html).toContain("back=%2Fadmin%2Fproducts%3Fq%3Dqa53%26status%3DHIDDEN%26per%3D50");
  });

  it("빈 보류 목록은 정확한 검색 결과 안내 및 탭 0개", async () => {
    const html = await page({ status: "HIDDEN", q: "QA54" });
    expect(html).toContain("전체 1개 · 판매중 1개 · 전체 숨김 0개 · 보류상품 0개 · 검수완료 숨김 0개");
    expect(html).toContain("검색 결과가 없습니다.");
    expect(html).not.toContain("품목-54");
  });

  it("인증 실패는 상품 조회 이전에 차단", async () => {
    qa.requireAdmin.mockRejectedValueOnce(new Error("unauthorized"));
    await expect(page({ status: "HIDDEN" })).rejects.toThrow("unauthorized");
    expect(qa.count).not.toHaveBeenCalled();
    expect(qa.findMany).not.toHaveBeenCalled();
  });

  it("새 보류/검수완료 숨김 필터는 분리되고 검색 및 페이지 이동 유지", async () => {
    const hold = await page({status:"HOLD",page:"2"});
    expect(hold).toContain("품목-21"); expect(hold).not.toContain("품목-30<");
    expect(hold).toContain("back=%2Fadmin%2Fproducts%3Fstatus%3DHOLD%26page%3D2");
    expect(hold).toContain("보류 · 숨김");
    const ready = await page({status:"VERIFIED_HIDDEN",page:"2"});
    expect(ready).toContain("품목-50"); expect(ready).not.toContain("품목-29<");
    expect(ready).toContain("검수완료 숨김"); expect(ready).toContain("상품 검수:");
    expect(ready).toContain("back=%2Fadmin%2Fproducts%3Fstatus%3DVERIFIED_HIDDEN%26page%3D2");
    const searched = await page({status:"VERIFIED_HIDDEN",q:"qa53"});
    expect(searched).toContain("품목-53"); expect(searched).not.toContain("품목-52<");
    expect(searched).toContain('name="status" value="VERIFIED_HIDDEN"');
    expect(searched).toContain("전체 1개 · 판매중 0개 · 전체 숨김 1개 · 보류상품 0개 · 검수완료 숨김 1개");
  });
  it("재판매 가능 필터 only ready hidden restock IDs, including search and edit return", async () => {
    const html=await page({status:"RESTOCKED",q:"qa53"});
    expect(html).toContain("재판매 가능 1개");
    expect(html).toContain("품목-53");
    expect(html).toContain("(재판매 가능)");
    expect(html).toContain("도매처 재입고 확인: 2026-12-29 18:00 KST");
    expect(html).not.toContain("품목-54");
    expect(html).toContain('name="status" value="RESTOCKED"');
    expect(html).toContain("back=%2Fadmin%2Fproducts%3Fq%3Dqa53%26status%3DRESTOCKED");
    const empty=await page({status:"RESTOCKED"});
    expect(empty).toContain("품목-53");
    expect(empty).not.toContain("품목-30<");
    const held=await page({status:"HOLD",q:"qa29"});
    expect(held).toContain("(도매처 재입고 확인)");
    expect(held).not.toContain("(재판매 가능)");
    const normal=await page({status:"VERIFIED_HIDDEN",q:"qa52"});
    expect(normal).toContain("도매처 판매가능 확인: 2026-12-29 20:00 KST");
    expect(normal).not.toContain("(재판매 가능)");
    expect(qa.setStatus).not.toHaveBeenCalled();
  });
});
