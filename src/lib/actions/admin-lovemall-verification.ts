"use server";

import { calculateLovemallSizes } from "@/lib/lovemallSizePricing";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { revalidatePath } from "next/cache";
import {
  type LovemallVerification, validLovemallVerification, lovemallVerificationKey, readLovemallReview, LOVEMALL_VERIFICATION_ACTION,
} from "@/lib/lovemallPublishGuard";

export type VerificationFormState = { error?: string; saved?: string };

export async function saveLovemallVerification(id: string, _prev: VerificationFormState, form: FormData): Promise<VerificationFormState> {
  const admin = await requireAdmin();
  const money = (key: string) => /^\d{1,9}$/.test(String(form.get(key) ?? "")) ? Number(form.get(key)) : 0;
  const local = String(form.get("checkedAt") ?? "");
  const checked = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local) ? new Date(local + ":00+09:00") : null;
  let nameReview: unknown;
  try { nameReview = JSON.parse(String(form.get("nameReview") ?? "[]")); } catch { return { error: "동일 이름 후보를 다시 확인해주세요." }; }
  if (Array.isArray(nameReview) && nameReview.length > 0 && form.get("distinctNameReviewed") !== "yes")
    return { error: "동일 이름 기존 상품의 원본번호를 직접 대조하여 서로 다른 상품임을 확인해주세요." };
  const proposed = {
    v: 1, productId: id, supplierNo: String(form.get("supplierNo") ?? "").trim(), checkedAt: checked && Number.isFinite(checked.getTime()) ? checked.toISOString() : "",
    actualName: String(form.get("actualName") ?? "").trim(), rawSupply: money("rawSupply"), recommendedRetail: money("recommendedRetail"),
    optionPolicy: String(form.get("optionPolicy") ?? ""), nameReview,
  };
  let proposal: unknown = proposed;
  if (proposed.optionPolicy === "SIZE") {
    if (form.get("sizeConfirmed") !== "yes") return {error:"각 사이즈의 실물 선택 가격·공급·구성 확인이 필요합니다."};
    try {
      const sizeProof: unknown = JSON.parse(String(form.get("sizeProof") ?? ""));
      proposal = {...proposed,v:3,sizeProof,sizePricing:calculateLovemallSizes(proposed.rawSupply, proposed.recommendedRetail, sizeProof)};
    } catch {return {error:"사이즈 확인 기록 형식 오류"};}
  }
  if (form.get("confirmed") !== "yes" || !validLovemallVerification(proposal)) {
    return { error: "도매처 원본번호·상품명·공급가·권장가·옵션·판매가능 확인 및 일시(KST)를 정확히 입력하세요." };
  }
  try {
    const result = await db.$transaction(async tx => {
      let receipt: LovemallVerification = proposal;
      let current = await readLovemallReview(tx, id, receipt);
      if (!current || current.product.status !== "HIDDEN") return { error: "러브몰 검수 대상 숨김 상품만 확인 기록을 저장할 수 있습니다." };
      const previous = current.previous;
      if (previous?.v === 3 || receipt.v === 3) {
        if (previous?.v !== 3 || receipt.v !== 3 ||
            previous.productId !== receipt.productId || previous.supplierNo !== receipt.supplierNo ||
            previous.actualName !== receipt.actualName || previous.rawSupply !== receipt.rawSupply ||
            previous.recommendedRetail !== receipt.recommendedRetail ||
            JSON.stringify(previous.sizeProof) !== JSON.stringify(receipt.sizeProof) ||
            JSON.stringify(previous.sizePricing) !== JSON.stringify(receipt.sizePricing))
          return {error:"사이즈는 검증된 신규 등록의 정확한 옵션·가격 기록만 재확인 가능합니다."};
      }
      if (previous?.v === 2) {
        // A verification action can preserve the existing exact exception but can
        // never create or change one (only the verified NEW import grants it).
        if (previous.productId !== receipt.productId || previous.supplierNo !== receipt.supplierNo ||
            previous.actualName !== receipt.actualName || previous.rawSupply !== receipt.rawSupply ||
            previous.recommendedRetail !== receipt.recommendedRetail)
          return { error: "기존 권장가 상한 예외의 원본·가격 변경은 별도 검토가 필요합니다." };
        receipt = { ...receipt, v: 2, optionPolicy:receipt.optionPolicy as "NONE"|"GENERAL_ONLY", pricePolicy: "RETAIL_CAP", wholesale: previous.wholesale, net: previous.net, margin: previous.margin };
        if (!validLovemallVerification(receipt)) return { error: "기존 권장가 상한 예외 검수 기록 확인 필요" };
        current = await readLovemallReview(tx, id, receipt);
        if (!current) return { error: "도매처 검수 대상/원본 정보 변경" };
      }
      const { product, review } = current;
      if (!review.ready) return { error: review.reasons.join(" · ") };
      if (previous && previous.checkedAt > receipt.checkedAt) return { error: "기존 확인보다 오래된 자료입니다." };
      if (previous && previous.checkedAt === receipt.checkedAt) {
        return JSON.stringify(previous) === JSON.stringify(receipt) ?
          { saved: "이미 동일한 검수 기록입니다. 상품은 변경되지 않았습니다." } : { error: "동일 확인시각의 기존 자료와 상충합니다." };
      }
      const key = lovemallVerificationKey(id), value = JSON.stringify(receipt);
      await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
      await tx.auditLog.create({ data: {
        actorId: admin.id, actorName: (admin.companyName || admin.email).slice(0, 120), actorRole: admin.role,
        action: LOVEMALL_VERIFICATION_ACTION, target: "product", targetId: id,
        summary: (product.name + " 도매처 판매 전 검수 확인 기록 저장").slice(0, 300),
        meta: JSON.stringify({ before: previous, after: receipt }),
      } });
      const after = await readLovemallReview(tx, id);
      if (!after || !after.review.ready || after.raw !== value || JSON.stringify(after.product) !== JSON.stringify(product))
        throw Error("VERIFY");
      return { saved: "검수 기록 저장 완료. 상품은 숨김 그대로입니다. 판매 전환은 별도로 진행해주세요." };
    }, { isolationLevel: "Serializable", timeout: 30000 });
    if (result.saved) try { revalidatePath("/admin/products"); revalidatePath("/admin/products/" + id); } catch {}
    return result;
  } catch { return { error: "검수 기록 저장 실패·롤백되었습니다. 다시 확인해주세요." }; }
}
