import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany, groupBy, currentDiscountBp } = vi.hoisted(() => ({
  findMany: vi.fn(), groupBy: vi.fn(), currentDiscountBp: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ db: { product: { findMany }, orderItem: { groupBy } } }));
vi.mock("@/lib/memberDiscount", () => ({ currentDiscountBp }));
vi.mock("@/components/product/ProductGrid", () => ({
  ProductGrid: ({ products, discountBp }: { products: { id: string }[]; discountBp: number }) =>
    `grid:${products.map((p) => p.id).join(",")}:${discountBp}`,
}));
import EventsPage from "./page";

describe("events page welcome-points banner removal", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    currentDiscountBp.mockResolvedValue(350);
    findMany.mockResolvedValueOnce([{ id: "new" }]);
  });
  it("renders the sales materials offer and both product sections without the points card", async () => {
    groupBy.mockResolvedValue([{ productId: "best" }]);
    findMany.mockResolvedValueOnce([{ id: "best" }]);
    const html = renderToStaticMarkup(await EventsPage());
    expect(html).not.toContain("신규 가입 시");
    expect(html).not.toContain("10,000P");
    expect(html).not.toContain("웰컴 포인트");
    expect(html).toContain("판매자료 전 상품 무료 제공");
    expect(html).toContain('href="/partner"');
    expect(html).toContain('class="grid gap-3"');
    expect(html).not.toContain("sm:grid-cols-2");
    expect(html).toContain("이번주 신상품 기획전");
    expect(html).toContain('href="/new"');
    expect(html).toContain("grid:new:350");
    expect(html).toContain("많이 팔리는 상품 기획전");
    expect(html).toContain('href="/best"');
    expect(html).toContain("grid:best:350");
    expect(findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: { status: "ACTIVE" }, take: 8 }));
    expect(findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: { id: { in: ["best"] }, status: "ACTIVE" } }));
  });
  it("retains the single full-width offer when no best products exist", async () => {
    groupBy.mockResolvedValue([]);
    const html = renderToStaticMarkup(await EventsPage());
    expect(html).not.toContain("10,000P");
    expect(html).toContain("판매자료 전 상품 무료 제공");
    expect(html).toContain("이번주 신상품 기획전");
    expect(html).not.toContain("많이 팔리는 상품 기획전");
    expect(findMany).toHaveBeenCalledTimes(1);
  });
});
