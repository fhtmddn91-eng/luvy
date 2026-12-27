import { createElement as h } from "react";
import { won } from "@/lib/format";
import type { PilotSupplierLink } from "@/lib/supplierLinkPilot";

export function SupplierLinkPilot({ source, optionName, quantity }: { source: PilotSupplierLink | null; optionName?: string; quantity?: number }) {
  return h("div", {className:"rounded border border-hairline bg-canvas p-3 text-[13px] text-ink-soft", "data-testid":"supplier-link-pilot"},
    h("div", {className:"flex flex-wrap items-center gap-2"},
      h("strong", {className:"text-ink-deep"}, "도매처 주문 정보"),
      h("span", {className:"text-[11px] font-semibold text-muted"}, "관리자 전용 · 1상품 TEST")),
    !source ? h("p", {className:"mt-2"}, "확인 필요 · 원본 상품번호 또는 링크가 없거나 일치하지 않습니다.") :
      h("div", null,
        h("p", {className:"mt-2"}, `${source.supplier} · 원본 상품번호 ${source.productNo}`),
        h("p", null, `표시 공급가: ${source.listedSupply === null ? "확인 필요" : won(source.listedSupply)}`),
        h("p", null, `VAT 포함 예상 지급액: ${source.estimatedPaid === null ? "확인 필요" : won(source.estimatedPaid)}`),
        typeof quantity === "number" && h("p", null, `주문 옵션: ${optionName || "미지정"} · ${quantity}개 · 공급처 포장 옵션은 직접 확인`),
        h("a", {href:source.url,target:"_blank",rel:"noopener noreferrer",referrerPolicy:"no-referrer",className:"mt-2 inline-block rounded bg-ink-deep px-3 py-2 font-semibold text-white"},"도매처 주문 바로가기 ↗"),
        h("p", {className:"mt-1 text-[11px] text-muted"}, "기록된 기준가입니다. 주문 전 현재 가격·재고·포장 옵션을 확인하세요. 자동 주문이나 결제는 하지 않습니다.")));
}
