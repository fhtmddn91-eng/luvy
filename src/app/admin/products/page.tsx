import { BulkPublishSelection, BulkPublishPageCheckbox, BulkPublishRowCheckbox } from "@/components/admin/BulkPublishSelection";
import Link from "next/link";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { won } from "@/lib/format";
import { hiddenReviewSnapshot } from "@/lib/adminHiddenReview";
import { setProductStatus, deleteProduct, setProductBrand } from "@/lib/actions/admin-products";
import { isPlaceholderBrand, BLOCKING_TRANSLATE_STATUSES } from "@/lib/productPublishGate";
import { paginate, pageWindow, PER_PAGE_CHOICES } from "@/lib/pagination";
import { PRODUCT_LIST_FILTERS, parseProductListFilter, productListWhere, productListHref } from "@/lib/adminProductList";
import { ProductCategoryBatch } from "@/components/admin/ProductCategoryBatch";
import { ProductNameBatch } from "@/components/admin/ProductNameBatch";
import { HiddenCatalogBatch } from "@/components/admin/HiddenCatalogBatch";
import { VerifiedGeneralPackingBatch } from "@/components/admin/VerifiedGeneralPackingBatch";
import { SupplierAvailabilityBatch } from "@/components/admin/SupplierAvailabilityBatch";
import { supplierAvailabilityKey, supplierCurrentAvailabilityReceipt, supplierSoldOutReceipt, supplierRestockReceipt, formatSupplierCheckedAt } from "@/lib/adminSupplierAvailability";
import availabilityStyles from "./supplierAvailability.module.css";
import { ProductThumb } from "@/components/product/ProductThumb";
import { stockLabel, stockState } from "@/lib/stock";
import {
 PageHeader,
 Panel,
 StatusPill,
 TableWrap,
 Th,
 EmptyState,
 btnPrimary,
} from "@/components/ui/Panel";



export default async function AdminProductsPage({
 searchParams,
}: {
 searchParams: Promise<{ q?: string | string[]; status?: string | string[]; page?: string; per?: string }>;
}) {
 await requireAdmin();
 const params = await searchParams;
 const { page: rawPage, per: rawPer } = params;
 const { q: query, status } = parseProductListFilter(params);

 // A repeatable-read snapshot keeps counts, classification, and selected records consistent.
 // No writes or external supplier calls occur.
 const { cats, hidden, counts, totalCount, pg, products, blockedRows, supplierSettings } = await db.$transaction(async tx => {
   const cats = await tx.category.findMany({ orderBy: { sortOrder: "asc" } });
   const hidden = await hiddenReviewSnapshot(tx, query, cats, Date.now());
   const [allCount, liveCount, hiddenCount] = await Promise.all([
     tx.product.count({ where: productListWhere(query) }),
     tx.product.count({ where: productListWhere(query, "ACTIVE") }),
     tx.product.count({ where: productListWhere(query, "HIDDEN") }),
   ]);
   const counts = { ALL: allCount, ACTIVE: liveCount, HIDDEN: hiddenCount,
     HOLD: hiddenCount - hidden.verifiedIds.length, VERIFIED_HIDDEN: hidden.verifiedIds.length, RESTOCKED: hidden.restockedIds.length };
   const totalCount = counts[status];
   const pg = paginate(totalCount, Number(rawPage ?? "1"), Number(rawPer ?? "0"));
   const products = await tx.product.findMany({
     where: productListWhere(query, status, hidden.verifiedIds, hidden.restockedIds),
     include: { priceTiers: true },
     orderBy: [{ createdAt: "desc" }, { id: "desc" }],
     skip: pg.skip, take: pg.take,
   });
   const [blockedRows, supplierSettings] = await Promise.all([
     tx.productAsset.groupBy({
       by: ["productId"], where: { productId: { in: products.map(p => p.id) },
         translateStatus: { in: BLOCKING_TRANSLATE_STATUSES } }, _count: { _all: true },
     }),
     products.length ? tx.setting.findMany({ where: { key: { in: products.map(p => supplierAvailabilityKey(p.id)) } } }) : [],
   ]);
   return { cats, hidden, counts, totalCount, pg, products, blockedRows, supplierSettings };
 }, { isolationLevel: "RepeatableRead", timeout: 30000 });
 /** 세부 카테고리는 "남성용품 › 오나홀" 로 상위까지 보여준다 */
 const categoryName = (slug: string) => {
 const self = cats.find((c) => c.slug === slug);
 if (!self) return slug;
 const parent = self.parentSlug ? cats.find((c) => c.slug === self.parentSlug) : undefined;
 return parent ? `${parent.name} › ${self.name}` : self.name;
 };

 const blockedByProduct = new Map(blockedRows.map((r) => [r.productId, r._count._all]));
 const supplierByKey = new Map(supplierSettings.map(s => [s.key, s.value]));


 // 수정 화면이 저장 뒤 돌아올 자리 — 5페이지에서 열었으면 5페이지로 (2026-09-05 요청서 5번).
 // 예전엔 저장마다 1페이지로 떨어져 매번 다시 넘겨야 했다.
 const editHref = (id: string) => `/admin/products/${id}?back=${encodeURIComponent(pageHref(pg.page))}`;

 return (
 <div>
 <PageHeader
 eyebrow="Catalog"
 title="상품 관리"
 description={`전체 ${counts.ALL}개 · 판매중 ${counts.ACTIVE}개 · 전체 숨김 ${counts.HIDDEN}개 · 보류상품 ${counts.HOLD}개 · 검수완료 숨김 ${counts.VERIFIED_HIDDEN}개 · 재판매 가능 ${counts.RESTOCKED}개${pg.pages > 1 ? ` · ${pg.page}/${pg.pages}페이지` : ""}`}
 action={
 <div className="flex gap-2"><Link href="/admin/products/same-name-review" className="border border-hairline bg-white px-4 py-2 text-sm font-semibold">동일명 검토</Link>
 <Link href="/admin/products/new" className={btnPrimary}>
 + 상품 등록
 </Link></div>
 }
 />

 <div className="mb-4"><ProductCategoryBatch categories={cats} /></div>
 <div className="mb-4"><ProductNameBatch /></div>
 <div className="mb-4"><HiddenCatalogBatch /></div>
 <div className="mb-4"><VerifiedGeneralPackingBatch /></div>
 <div className="mb-4"><SupplierAvailabilityBatch /></div>

 <nav aria-label="상품 상태 필터" className="rise rise-1 mb-3 flex flex-wrap items-center gap-2">
 {PRODUCT_LIST_FILTERS.map(({ value, label }) => (
 <Link
 key={value}
 href={productListHref(query, value, pg.take)}
 aria-current={status === value ? "page" : undefined}
 className={`inline-flex min-h-10 items-center gap-2 border px-4 py-2 text-[13px] font-semibold transition-colors ${
   status === value
     ? "border-ink-deep bg-ink-deep text-white"
     : "border-hairline bg-white text-ink-soft hover:border-ink-deep hover:text-ink-deep"
 }`}
 >
 {label}<span className="font-display tabular-nums">{counts[value]}</span>
 </Link>
 ))}
 </nav>
 <p className="mb-3 text-xs text-muted">검수완료 숨김은 기존 검수 기록과 현재 저장정보가 일치하는 상품입니다. 시간만 지나서는 보류되지 않습니다. 재판매 가능은 도매처 품절 후 재입고가 확인된 검수완료 숨김 상품입니다. 실시간 재고나 자동 판매 전환은 아닙니다.</p>
 {hidden.capacityBlocked && <p role="status" className="mb-3 text-xs text-amber-700">전체 중복 검수 범위를 초과했습니다. 숨김 상품은 재검수 대상으로 표시합니다.</p>}

 <form className="rise rise-1 mb-4" action="/admin/products">
 {status !== "ALL" && <input type="hidden" name="status" value={status} />}
 {pg.take !== PER_PAGE_CHOICES[0] && <input type="hidden" name="per" value={pg.take} />}

 <div className="relative max-w-sm">
 <input
 name="q"
 defaultValue={query}
 placeholder="상품명 또는 브랜드 검색"
 className="h-11 w-full border border-hairline bg-white pl-4 pr-20 text-[14px] text-ink-deep placeholder:text-muted focus:border-ink-deep focus:outline-none"
 />
 <button
 type="submit"
 className="absolute right-1.5 top-1/2 -translate-y-1/2 px-3.5 py-1.5 text-[13px] font-semibold text-ink-soft transition-colors hover:text-ink-deep"
 >
 검색
 </button>
 </div>
 </form>

 <BulkPublishSelection key={JSON.stringify([query,status,rawPage,rawPer])} pageIds={products.map(p=>p.id)} q={query} status={status} total={totalCount}>
 <div className="rise rise-2">
 <Panel flush>
 {products.length === 0 ? (
 <EmptyState>
 {query ? `‘${query}’ 검색 결과가 없습니다.` : status === "HOLD" ? "보류상품이 없습니다." : status === "VERIFIED_HIDDEN" ? "검수완료 숨김 상품이 없습니다." : status === "RESTOCKED" ? "재판매 가능 상품이 없습니다." : status === "HIDDEN" ? "숨김 상품이 없습니다." : status === "ACTIVE" ? "판매중 상품이 없습니다." : "등록된 상품이 없습니다."}
 </EmptyState>
 ) : (
 <TableWrap minWidth={940}>
 <thead>
 <tr className="border-b border-hairline-soft">
 <Th><BulkPublishPageCheckbox /></Th>
 <Th>상품</Th>
 <Th>브랜드</Th>
 <Th>카테고리</Th>
 <Th align="right">최저 도매가</Th>
 <Th align="center">재고</Th>
 <Th align="center">상태</Th>
 <Th align="right">관리</Th>
 </tr>
 </thead>
 <tbody>
 {products.map((p) => {
 const minTier = [...p.priceTiers].sort((a, b) => a.unitPrice - b.unitPrice)[0];
 const live = p.status === "ACTIVE";
 const review = hidden.reviews.get(p.id);
 const currentAvailability = supplierCurrentAvailabilityReceipt(p, supplierByKey.get(supplierAvailabilityKey(p.id)));
 const soldOutReceipt = supplierSoldOutReceipt(p, supplierByKey.get(supplierAvailabilityKey(p.id)));
 const soldOutTitle = soldOutReceipt ? "도매처 품절 확인: " + formatSupplierCheckedAt(soldOutReceipt.checkedAt) : "";
 const restockReceipt = supplierRestockReceipt(p, supplierByKey.get(supplierAvailabilityKey(p.id)));
 const restockTitle = restockReceipt ? "도매처 재입고 확인: " + formatSupplierCheckedAt(restockReceipt.restockedAt) +
   " · 최근 판매가능 확인: " + formatSupplierCheckedAt(restockReceipt.checkedAt) : "";
 const restockReady = p.status === "HIDDEN" && review?.ready && hidden.restockedIds.includes(p.id);
 return (
 <tr
 key={p.id}
 className="border-b border-hairline-soft last:border-0 transition-colors hover:bg-canvas"
 >
 <td className="px-3 py-3"><BulkPublishRowCheckbox id={p.id} name={p.name} /></td>
 <td className="px-5 py-3 sm:px-6">
 <Link
 href={editHref(p.id)}
 className="flex items-center gap-3 font-semibold text-ink-deep hover:text-ink-deep"
 >
 <ProductThumb
 id={p.id}
 brand={p.brand}
 image={p.image || undefined}
 alt={p.name}
 compact
 tone="neutral"
 className="h-11 w-11 shrink-0 text-[7px]"
 />
 <span className="min-w-0">
 <span className="flex min-w-0 items-baseline gap-1.5">
 <span className="line-clamp-2 min-w-0">{p.name}</span>
 {soldOutReceipt && <span className={availabilityStyles.soldOut} data-testid="supplier-sold-out-badge" title={soldOutTitle} aria-label={soldOutTitle}>(품절)</span>}
 {restockReceipt && <span className="whitespace-nowrap text-[11px] font-semibold text-emerald-700" data-testid="supplier-restock-badge" title={restockTitle} aria-label={restockTitle}>{restockReady ? "(재판매 가능)" : "(도매처 재입고 확인)"}</span>}
 </span>
 {p.sku && (
 <span className="mt-0.5 block font-display text-[11px] tracking-[0.04em] text-muted">
 {p.sku}
 </span>
 )}
 </span>
 </Link>
 </td>
 {/* 브랜드는 목록에서 바로 친다 — 수집 상품은 브랜드를 모른 채 들어와서,
 수백 건을 상품마다 수정 폼 열어 채울 수 없다. 아직 안 채운 칸은 테두리로 표시 */}
 <td className="px-5 py-3 text-[13px] text-ink-soft sm:px-6">
 <form action={setProductBrand.bind(null, p.id)}>
 <input
 name="brand"
 defaultValue={isPlaceholderBrand(p.brand) ? "" : p.brand}
 placeholder="브랜드 입력"
 aria-label={`${p.name} 브랜드`}
 className={`w-full min-w-[7rem] max-w-[11rem] rounded-md border bg-white px-2 py-1 text-[13px] text-ink-deep outline-none transition-colors focus:border-ink-deep ${
 isPlaceholderBrand(p.brand) ? "border-amber-400 placeholder:text-amber-700" : "border-hairline"
 }`}
 />
 </form>
 </td>
 <td className="px-5 py-3 text-[13px] text-ink-soft sm:px-6">
 {categoryName(p.categorySlug)}
 </td>
 <td className="whitespace-nowrap px-5 py-3 text-right font-semibold text-ink-deep sm:px-6">
 {minTier ? won(minTier.unitPrice) : "—"}
 </td>
 <td className="whitespace-nowrap px-5 py-3 text-center text-[13px] font-semibold sm:px-6">
 <span
 className={
 stockState(p) === "sold_out"
 ? "text-brand-600"
 : stockState(p) === "low"
 ? "text-[#95651a]"
 : "text-ink-soft"
 }
 >
 {stockLabel(p)}
 </span>
 </td>
 <td className="px-5 py-3 text-center sm:px-6">
 <StatusPill tone={live ? "bg-ink-deep text-white" : "bg-hairline-soft text-muted"}>
 {live ? "판매중" : review?.ready ? "검수완료 숨김" : p.publishRequestedAt ? "판매 보류" : p.status === "HIDDEN" ? "보류 · 숨김" : p.status}
 </StatusPill>
 {p.status === "HIDDEN" && review?.ready && review.checkedAt && <span className="mt-1 block text-[11px] text-muted">상품 검수: {formatSupplierCheckedAt(review.checkedAt)}</span>}
 {restockReceipt && <span className="mt-1 block text-[11px] text-emerald-700">{restockTitle}</span>}
 {currentAvailability?.state === "CLEAR" && !restockReceipt && <span className="mt-1 block text-[11px] text-muted">도매처 판매가능 확인: {formatSupplierCheckedAt(currentAvailability.checkedAt)}</span>}
 {p.status === "HIDDEN" && !review?.ready && <Link href={editHref(p.id)} className="mt-1 block max-w-[15rem] text-[11px] font-semibold text-amber-700">
   {review?.reasons.join(" · ") || "검수 기록 재확인 필요"}
 </Link>}
 {/* 보류 사유는 실제 원인을 적는다 — 브랜드가 비어 막힌 상품에 "번역 검증
 대기"를 띄우면 운영자가 영원히 안 오는 번역을 기다린다 */}
 {(p.publishRequestedAt || blockedByProduct.has(p.id)) && (
 <span className="mt-1 block text-[11px] font-semibold text-amber-700">
 {[
 blockedByProduct.has(p.id) ? `번역 확인 필요 ${blockedByProduct.get(p.id)}장` : null,
 isPlaceholderBrand(p.brand) ? "브랜드 미정" : null,
 ]
 .filter(Boolean)
 .join(" · ") || "번역 검증 대기"}
 </span>
 )}
 </td>
 <td className="px-5 py-3 sm:px-6">
 <div className="flex items-center justify-end gap-3 whitespace-nowrap text-[13px]">
 <form
 action={setProductStatus.bind(null, p.id, live ? "HIDDEN" : "ACTIVE")}
 >
 <button
 type="submit"
 className="text-ink-soft transition-colors hover:text-ink-deep"
 >
 {live ? "숨김" : "판매"}
 </button>
 </form>
 <span aria-hidden className="h-3 w-px bg-hairline" />
 <Link
 href={editHref(p.id)}
 className="text-ink-soft transition-colors hover:text-ink-deep"
 >
 수정
 </Link>
 <span aria-hidden className="h-3 w-px bg-hairline" />
 <form action={deleteProduct.bind(null, p.id)}>
 <button
 type="submit"
 className="text-muted transition-colors hover:text-ink-deep"
 >
 삭제
 </button>
 </form>
 </div>
 </td>
 </tr>
 );
 })}
 </tbody>
 </TableWrap>
 )}
 </Panel>
 </div>
 </BulkPublishSelection>

 {/* 페이지 이동 — 검색어 및 상태를 유지한다 */}
 {(pg.pages > 1 || totalCount > PER_PAGE_CHOICES[0]) && (
 <nav aria-label="페이지 이동" className="mt-5 flex flex-wrap items-center justify-between gap-3">
 <div className="flex items-center gap-1 text-[13px]">
 <PageLink label="‹ 이전" href={pageHref(pg.page - 1)} disabled={pg.page === 1} />
 {pageWindow(pg.pages, pg.page).map((n, i, arr) => (
 <span key={n} className="flex items-center">
 {i > 0 && arr[i - 1] !== n - 1 && <span className="px-1 text-muted">…</span>}
 <PageLink label={String(n)} href={pageHref(n)} current={n === pg.page} />
 </span>
 ))}
 <PageLink label="다음 ›" href={pageHref(pg.page + 1)} disabled={pg.page === pg.pages} />
 </div>
 <div className="flex items-center gap-2 text-[12px] text-muted">
 한 페이지에
 {PER_PAGE_CHOICES.map((n) => (
 <Link
 key={n}
 href={perHref(n)}
 className={`px-2 py-1 font-bold ${n === pg.take ? "bg-ink-deep text-white" : "border border-hairline text-ink-deep hover:border-ink-deep"}`}
 >
 {n}개
 </Link>
 ))}
 </div>
 </nav>
 )}
 </div>
 );

 /** 검색어와 상태를 유지한 채 페이지만 바꾼 주소 */
 function pageHref(page: number): string {
 return productListHref(query, status, pg.take, page);
 }
 /** 페이지 크기를 바꾸면 1페이지부터 — 검색어와 상태는 유지한다 */
 function perHref(per: number): string {
 return productListHref(query, status, per);
 }

}

/** 페이지 번호 하나 — 현재 페이지는 눌리지 않는 검정 칸 */
function PageLink({
 label,
 href,
 current,
 disabled,
}: {
 label: string;
 href: string;
 current?: boolean;
 disabled?: boolean;
}) {
 if (disabled) return <span className="px-2.5 py-1.5 text-muted opacity-40">{label}</span>;
 if (current) return <span aria-current="page" className="bg-ink-deep px-2.5 py-1.5 font-bold text-white">{label}</span>;
 return (
 <Link href={href} className="px-2.5 py-1.5 font-semibold text-ink-deep hover:bg-hairline-soft">
 {label}
 </Link>
 );
}
