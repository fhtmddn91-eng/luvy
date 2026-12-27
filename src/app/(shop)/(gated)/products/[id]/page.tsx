import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { getAllCategories } from "@/lib/categories";
import { PriceTierTable } from "@/components/product/PriceTierTable";
import { AddToCart } from "@/components/product/AddToCart";
import { OptionOrder } from "@/components/product/OptionOrder";
import { sellableOptions, anyOptionAvailable } from "@/lib/options";
import { getMoq, hasPrice, resolveUnitPrice, memberUnitPrice } from "@/lib/pricing";
import { getMemberDiscountBp } from "@/lib/memberDiscount";
import { discountLabel } from "@/lib/discount";
import { publicDescription } from "@/lib/productDescription";
import { hasSupplierLinkPilot } from "@/lib/supplierLinkPilot";
import { won } from "@/lib/format";
import { AssetDownloads } from "@/components/product/AssetDownloads";
import { ProductGallery } from "@/components/product/ProductGallery";
import { WishButton } from "@/components/product/WishButton";
import { isPlaceholderBrand } from "@/lib/productPublishGate";
import { RecentViewTracker } from "@/components/product/RecentViewTracker";
import { requireApprovedUser } from "@/lib/auth";
import { isWished } from "@/lib/wishlist";

export default async function ProductDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const product = await db.product.findUnique({
    where: { id },
    include: {
      priceTiers: true,
      options: { orderBy: { sortOrder: "asc" } },
      assets: { orderBy: { sortOrder: "asc" } },
    },
  });
  if (!product || product.status !== "ACTIVE") notFound();

  const user = await requireApprovedUser();
  // 숨긴 카테고리의 기존 상품도 이름은 표시되어야 하므로 전체 목록에서 찾는다
  const category = (await getAllCategories()).find((c) => c.slug === product.categorySlug);
  const moq = getMoq(product.priceTiers);
  const discountBp = await getMemberDiscountBp(user.id);
  const listPrice = resolveUnitPrice(product.priceTiers, moq);
  const wholesale = memberUnitPrice(product.priceTiers, moq, discountBp);
  // 수집 직후라 단가가 0인 상품은 "0원"으로 보여서도, 0원에 주문돼서도 안 된다
  const priced = hasPrice(product.priceTiers);
  const options = sellableOptions(product.options);
  const stockInfo = { trackStock: product.trackStock, stock: product.stock };
  // 상세 이미지가 하나도 없는(직접 등록한) 옛 상품은 있는 자료를 그대로 보여준다
  const onlyDetail = product.assets.filter((a) => a.kind === "DETAIL" || a.kind === "GIF");
  const detailAssets = onlyDetail.length > 0 ? onlyDetail : product.assets;
  // 대표이미지가 없으면 썸네일 한 장이라도 보여준다
  const mainImages = product.assets.filter((a) => a.kind === "MAIN").map((a) => a.url);
  const gallery = mainImages.length > 0 ? mainImages : product.image ? [product.image] : [];
  const wished = await isWished(user.id, product.id);

  return (
    <div className="mx-auto max-w-[1080px] px-6 py-10">
      <RecentViewTracker id={product.id} name={product.name} image={gallery[0] ?? ""} />
      <div className="grid gap-10 lg:grid-cols-2">
        <ProductGallery
          id={product.id}
          brand={product.brand}
          name={product.name}
          images={gallery}
        />
        <div>
          {/* 브랜드가 자리표시자("미정")면 줄에서 뺀다 — 카테고리만 남긴다.
              게이트가 새 노출은 막지만, 이미 판매중인 기존 수집분에도 즉시 적용돼야 한다 */}
          {(() => {
            const showBrand = !isPlaceholderBrand(product.brand);
            const line = [showBrand ? product.brand : null, category?.name ?? null].filter(Boolean).join(" · ");
            return line ? <p className="text-[13px] font-semibold text-brand-500">{line}</p> : null;
          })()}
          <h1 className="mt-2 text-[26px] font-extrabold leading-snug text-ink">{product.name}</h1>
          {/* 품번 — 거래처가 발주서에 적는 값이라 상세에 노출한다 */}
          {product.sku && (
            <p className="mt-1.5 text-[13px] text-muted">
              품번 <span className="font-semibold text-ink-soft">{product.sku}</span>
            </p>
          )}
          {/*
           * whitespace-pre-line: 관리자에서 줄을 나눠 쓴 그대로 보여준다.
           * 이게 없어서 단락·기능 나열이 한 덩어리로 뭉개져 있었다(2026-09-08).
           * 공지·FAQ·약관은 처음부터 이 규칙을 썼는데 상품 설명만 빠져 있었다.
           *
           * publicDescription: 수집 파이프라인이 붙인 원본 주소·매입 원가를 걷어낸다.
           * 줄바꿈을 살리면 그 두 줄이 또렷하게 드러나므로 반드시 함께 가야 한다.
           */}
          {publicDescription(product.description, hasSupplierLinkPilot(product.description)) && (
            <p className="mt-4 whitespace-pre-line text-[15px] leading-relaxed text-ink-soft">
              {publicDescription(product.description, hasSupplierLinkPilot(product.description))}
            </p>
          )}

          {/* 권장 판매가 ↔ 공급가. 거래처는 "얼마에 받아 얼마에 파는지"를 먼저 본다 */}
          <dl className="mt-6 space-y-1.5 border-t border-line pt-5 text-[15px]">
            {product.basePrice > 0 && (
              <div className="flex items-baseline gap-3">
                <dt className="w-[74px] shrink-0 text-[13px] text-muted">권장 판매가</dt>
                <dd className="font-semibold text-ink-soft">{won(product.basePrice)}</dd>
              </div>
            )}
            <div className="flex items-baseline gap-3">
              <dt className="w-[74px] shrink-0 text-[13px] text-muted">공급가</dt>
              <dd className="text-[20px] font-extrabold text-brand-600">
                {priced ? (
                  <>
                    {/* 할인 회원이면 정가를 함께 보여준다 — 얼마를 아끼는지가 도매의 설득력이다 */}
                    {wholesale < listPrice && (
                      <span className="mr-2 text-[15px] font-semibold text-muted line-through">
                        {won(listPrice)}
                      </span>
                    )}
                    {won(wholesale)}
                    {product.priceTiers.length > 1 && (
                      <span className="ml-1 text-[13px] font-semibold text-muted">부터</span>
                    )}
                    {wholesale < listPrice && (
                      <span className="ml-2 rounded-pill bg-brand-50 px-2 py-1 text-[12px] font-bold text-brand-600">
                        {discountLabel(discountBp)}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-[15px] font-bold text-muted">
                    가격 준비중 — 고객센터로 문의해주세요
                  </span>
                )}
              </dd>
            </div>
          </dl>

          <div className="mt-8">
            <h2 className="mb-3 text-[15px] font-bold text-ink">수량별 도매가</h2>
            <PriceTierTable tiers={product.priceTiers} discountBp={discountBp} />
          </div>

          <div className="mt-8">
            {priced && options.length > 0 ? (
              anyOptionAvailable(product.options, stockInfo) ? (
                <OptionOrder
                  productId={product.id}
                  options={options}
                  tiers={product.priceTiers}
                  moq={moq}
                  stockInfo={stockInfo}
                  discountBp={discountBp}
                />
              ) : (
                <div className="border border-line bg-cream px-4 py-4 text-center">
                  <p className="text-[15px] font-extrabold text-ink">모든 옵션이 품절입니다</p>
                  <p className="mt-1 text-[13px] text-muted">
                    재입고 문의는 고객센터 또는 1:1 문의를 이용해주세요.
                  </p>
                </div>
              )
            ) : priced ? (
              <AddToCart
                productId={product.id}
                tiers={product.priceTiers}
                moq={moq}
                stockInfo={stockInfo}
                discountBp={discountBp}
              />
            ) : (
              <div className="border border-line bg-cream px-4 py-4 text-center">
                <p className="text-[15px] font-extrabold text-ink">아직 판매 준비 중입니다</p>
                <p className="mt-1 text-[13px] text-muted">
                  도매 단가가 확정되면 바로 주문할 수 있습니다. 급하시면 고객센터로 문의해주세요.
                </p>
              </div>
            )}
            <div className="mt-3">
              <WishButton productId={product.id} initial={wished} />
            </div>
          </div>
        </div>
      </div>

      {/* 상세페이지 — 상세 이미지·GIF 만 순서대로 이어 붙인다.
          대표이미지까지 여기 깔면 관리자에서 본 썸네일과 화면이 어긋나 보인다
          (수집 상품은 대표만 10장이라 상세가 대표로 뒤덮였다). */}
      {detailAssets.length > 0 && (
        <section className="mx-auto mt-12 max-w-[860px]">
          <h2 className="mb-4 border-b border-line pb-3 text-[16px] font-bold text-ink">
            상품 상세
          </h2>
          <div>
            {detailAssets.map((a, i) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={a.id}
                src={a.url}
                alt={`${product.name} 상세 ${i + 1}`}
                loading={i < 2 ? "eager" : "lazy"}
                className="block w-full"
              />
            ))}
          </div>
        </section>
      )}

      <AssetDownloads
        productId={product.id}
        assets={product.assets.map((a) => ({
          id: a.id,
          kind: a.kind,
          url: a.url,
          bytes: a.bytes,
        }))}
      />
    </div>
  );
}
