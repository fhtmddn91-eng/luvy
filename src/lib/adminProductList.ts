import type { Prisma } from "@prisma/client";
import { PER_PAGE_CHOICES } from "@/lib/pagination";

export const PRODUCT_LIST_FILTERS = [
  { value: "ALL", label: "전체" },
  { value: "ACTIVE", label: "판매중" },
  // 기존 HIDDEN 주소는 전체 숨김 조회로 유지한다. 검수 분류는 별도의 읽기 전용 필터다.
  { value: "HIDDEN", label: "전체 숨김" },
  { value: "HOLD", label: "보류상품" },
  { value: "VERIFIED_HIDDEN", label: "검수완료 숨김" },
  { value: "RESTOCKED", label: "재판매 가능" },
] as const;

export type ProductListStatus = (typeof PRODUCT_LIST_FILTERS)[number]["value"];

export function parseProductListFilter(params: { q?: unknown; status?: unknown }): {
  q: string;
  status: ProductListStatus;
} {
  return {
    q: typeof params.q === "string" ? params.q.trim() : "",
    status: PRODUCT_LIST_FILTERS.some(f => f.value === params.status) ? params.status as ProductListStatus : "ALL",
  };
}

export function productListWhere(q: string, status: ProductListStatus = "ALL", verifiedHiddenIds: string[] = [], restockedIds: string[] = []): Prisma.ProductWhereInput {
  const where: Prisma.ProductWhereInput = {};
  if (q) {
    where.OR = [
      { name: { contains: q } },
      { brand: { contains: q } },
      // 품번은 대문자로 저장되므로 소문자로 쳐도 찾히게 한다.
      { sku: { contains: q.toUpperCase() } },
    ];
  }
  if (status === "ACTIVE" || status === "HIDDEN") where.status = status;
  if (status === "HOLD" || status === "VERIFIED_HIDDEN") {
    where.status = "HIDDEN";
    where.id = status === "HOLD" ? { notIn: verifiedHiddenIds } : { in: verifiedHiddenIds };
  }
  if (status === "RESTOCKED") {
    where.status = "HIDDEN";
    where.id = { in: restockedIds };
  }
  return where;
}

/** 현재 검색/상태를 보존하는 내부 목록 주소. 탭·페이지 크기 변경 시 page 생략(1페이지). */
export function productListHref(q: string, status: ProductListStatus, per: number, page = 1): string {
  const sp = new URLSearchParams();
  if (q) sp.set("q", q);
  if (status !== "ALL") sp.set("status", status);
  if (per !== PER_PAGE_CHOICES[0]) sp.set("per", String(per));
  if (page > 1) sp.set("page", String(page));
  const qs = sp.toString();
  return `/admin/products${qs ? `?${qs}` : ""}`;
}
