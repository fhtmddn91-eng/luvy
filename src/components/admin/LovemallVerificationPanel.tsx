"use client";

import type { SizeProof, LovemallSizePricing } from "@/lib/lovemallSizePricing";
import { useActionState } from "react";
import { btnPrimary } from "@/components/ui/Panel";
import { saveLovemallVerification, type VerificationFormState } from "@/lib/actions/admin-lovemall-verification";

type Review = {
  ready: boolean; reasons: string[]; supplierNo: string | null; actualName: string | null; rawSupply: number | null;
  recommendedRetail: number | null; expectedWholesale: number | null;
  price: { sale: number; net: number; margin: number; policy: "TARGET_15" | "RETAIL_CAP"; targetSale: number; retailEqual: boolean } | null;
  exceptionRecorded: boolean;
  sizePricing?: LovemallSizePricing | null;
  sizeRecorded?: boolean;
  record: { checkedAt: string; optionPolicy: "NONE" | "GENERAL_ONLY" | "SIZE"; sizeProof?: SizeProof } | null;
  nameMatches: { id: string; name: string; sku: string | null; status: string; supplierNo: string | null }[];
};

export function LovemallVerificationPanel({ productId, review }: { productId: string; review: Review }) {
  const [state, action, pending] = useActionState<VerificationFormState, FormData>(saveLovemallVerification.bind(null, productId), {});
  return <details className="border border-hairline bg-white" data-testid="lovemall-verification-panel">
    <summary className="cursor-pointer px-5 py-4 text-sm font-bold">
      러브몰 판매 전 검수 · {review.ready ? "검수 기록 확인" : "확인 필요"}
    </summary>
    <div className="border-t border-hairline p-5 text-sm">
      <p className="mb-2">관리자 전용. 실제 도매처 상세 화면을 열어 상품번호·상품명·공급가·권장가·판매가능·옵션 추가금을 확인한 뒤 저장하세요. API 추정값은 검수 근거가 아닙니다. 고객 화면에 정보가 나오지 않으며 상품은 숨김 그대로입니다.</p>
      {review.reasons.length > 0 && <ul className="mb-3 list-disc pl-5 text-amber-800" role="status">{review.reasons.map(r => <li key={r}>{r}</li>)}</ul>}
      {review.expectedWholesale !== null && <p>VAT 포함 계산 도매가: {review.expectedWholesale.toLocaleString("ko-KR")}원</p>}
      {review.price && <p>계산 순이익: {review.price.net.toLocaleString("ko-KR")}원 · 순마진 {(review.price.margin*100).toFixed(2)}%</p>}
      {review.price?.policy === "RETAIL_CAP" && <p className="font-semibold text-amber-800">저마진 예외 {review.exceptionRecorded ? "기록 확인" : "기록 필요 (기존 상품 임의 적용 불가)"} · 15% 목표 도매가 {review.price.targetSale.toLocaleString("ko-KR")}원 · 원본 권장가 상한 적용</p>}
      {review.price?.retailEqual && <p className="font-semibold text-amber-800">주의: 도매가 = 권장가 · 거래처 판매차익 0원</p>}
      {review.record && <p>이전 검수 기록: {review.record.checkedAt} · {review.record.optionPolicy === "NONE" ? "무옵션" : review.record.optionPolicy === "SIZE" ? "사이즈 "+(review.record.sizeProof?.options.length??0)+"개" : "일반포장 1개"}</p>}
      {review.sizePricing && <ul className="my-2 text-xs">{review.sizePricing.variants.map(v=><li key={v.label}>{v.label} · 선택 공급가 {v.selectedRawSupply.toLocaleString("ko-KR")}원 (추가 {v.additionalSupply.toLocaleString("ko-KR")}원) · 도매가 {v.price.sale.toLocaleString("ko-KR")}원 · 순이익 {v.price.net.toLocaleString("ko-KR")}원 / {(v.price.margin*100).toFixed(2)}% {v.price.policy==="RETAIL_CAP"&&"· 저마진 예외"} {v.price.retailEqual&&"· 도매가 = 권장가"}</li>)}</ul>}
      {review.nameMatches.length > 0 && <div className="mt-3 rounded border border-amber-300 p-3 text-xs">
        <p className="font-bold text-amber-800">동일 상품명 기존 {review.nameMatches.length}개 — 이름만으로 동일 상품이라고 단정하지 않습니다.</p>
        <ul className="mt-1 list-disc pl-5">{review.nameMatches.map(r => <li key={r.id}>
          <a href={"/admin/products/" + encodeURIComponent(r.id)} target="_blank" rel="noopener noreferrer" className="underline">{r.name} · {r.sku ?? "품번 없음"}</a>
          {" · "}{r.status === "ACTIVE" ? "판매중" : "숨김"}{" · 원본번호 "}{r.supplierNo ?? "확인 필요"}
        </li>)}</ul>
      </div>}
      <form action={action} className="mt-3 space-y-2">
        <input type="hidden" name="nameReview" value={JSON.stringify(review.nameMatches.map(r => r.id).sort())} />
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="text-xs">검증 도매처 상품번호<input name="supplierNo" defaultValue={review.supplierNo ?? ""} required className="block w-full border p-2 text-sm" /></label>
          <label className="text-xs">검증 도매처 실제 상품명<input name="actualName" defaultValue={review.actualName ?? ""} required className="block w-full border p-2 text-sm" /></label>
          <label className="text-xs">검증 도매처 공급가 (VAT 별도 원표시)<input name="rawSupply" type="number" min={1} defaultValue={review.rawSupply ?? ""} required className="block w-full border p-2 text-sm" /></label>
          <label className="text-xs">검증 도매처 권장판매가<input name="recommendedRetail" type="number" min={1} defaultValue={review.recommendedRetail ?? ""} required className="block w-full border p-2 text-sm" /></label>
          <label className="text-xs">원본 옵션 확인<select name="optionPolicy" defaultValue="" required className="block w-full border p-2 text-sm">
            <option value="" disabled>직접 확인 후 선택</option><option value="NONE">실제 무옵션</option><option value="GENERAL_ONLY">일반포장 주문 가능 · 추가금 0원</option>{review.record?.optionPolicy==="SIZE"&&<option value="SIZE">검증된 신규 사이즈 옵션 재확인</option>}
          </select></label>
          <label className="text-xs">도매처 확인 일시 (한국시간 KST)<input name="checkedAt" type="datetime-local" required className="block w-full border p-2 text-sm" /></label>
        </div>
        {review.record?.optionPolicy==="SIZE"&&<><label className="text-xs">실제 사이즈 옵션 원본 확인 기록<textarea name="sizeProof" required rows={5} className="block w-full border p-2 font-mono text-xs" defaultValue={JSON.stringify(review.record.sizeProof)}/></label><label className="flex items-start gap-2 text-xs"><input name="sizeConfirmed" type="checkbox" value="yes" required/> 모든 사이즈의 실제 선택 공급가·추가금·공급가능·구성 및 단일축을 확인했습니다.</label></>}
        <label className="flex items-start gap-2 text-xs"><input name="confirmed" type="checkbox" value="yes" required /> 실제 도매처 상세에서 위 정보와 판매가능 상태를 확인했습니다. 품절·미조회·추측 자료가 아닙니다.</label>
        {review.nameMatches.length > 0 && <label className="flex items-start gap-2 text-xs"><input name="distinctNameReviewed" type="checkbox" value="yes" required /> 위 동일 이름 후보의 실제 원본번호를 개별 대조하여 서로 다른 상품임을 확인했습니다. 같은 상품이면 기존 상품을 사용하고 신규 판매하지 않습니다.</label>}
        <button type="submit" disabled={pending} className={btnPrimary}>판매 전 검수 기록 저장</button>
        {state.error && <p role="alert" className="text-red-700">{state.error}</p>}
        {state.saved && <p role="status" className="text-green-700">{state.saved}</p>}
      </form>
    </div>
  </details>;
}
