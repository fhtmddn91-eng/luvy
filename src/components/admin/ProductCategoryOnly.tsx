"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { previewProductCategory, applyProductCategory, type CategoryPreview } from "@/lib/actions/admin-product-category-only";
import { Panel, btnPrimary } from "@/components/ui/Panel";
import { fieldCls, errorCls } from "@/components/ui/form";

type Cat = { slug: string; name: string; active: boolean; parentSlug: string | null };
export function ProductCategoryOnly({ productId, current, categories }: {
  productId: string; current: string; categories: Cat[];
}) {
  const router = useRouter();
  const [to, setTo] = useState(current);
  const [preview, setPreview] = useState<CategoryPreview | null>(null);
  const [message, setMessage] = useState("");
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const choices = categories.filter(c =>
    c.active && (!c.parentSlug || categories.some(p => p.slug === c.parentSlug && p.active)));
  const label = (slug: string) => {
    const c = categories.find(c => c.slug === slug);
    const p = categories.find(p => p.slug === c?.parentSlug);
    return c ? p ? `${p.name} › ${c.name}` : c.name : slug;
  };

  function runPreview() {
    setMessage(""); setSaved(false);
    startTransition(async () => {
      try {
        const result = await previewProductCategory(productId, to);
        if ("preview" in result) setPreview(result.preview);
        else { setPreview(null); setMessage("error" in result ? result.error : "미리보기를 다시 진행해주세요."); }
      } catch { setMessage("미리보기를 완료하지 못했습니다. 다시 시도해주세요."); }
    });
  }
  function commit() {
    if (!preview || preview.productId !== productId || preview.newPrimary !== to) return;
    setMessage("");
    startTransition(async () => {
      try {
        const result = await applyProductCategory(preview);
        setPreview(null);
        if ("saved" in result) { setSaved(true); router.refresh(); }
        else setMessage("error" in result ? result.error : "결과를 확인해주세요.");
      } catch { setPreview(null); setMessage("저장 결과를 확인할 수 없습니다. 재시도 전에 새로고침해주세요."); }
    });
  }

  return <Panel title="카테고리만 변경">
    <p className="mb-2 text-sm">가격·재고·상품명·품번·판매상태·옵션·이미지는 그대로 둡니다. 기존 추가 카테고리를 유지하고 이전 대표 위치만 교체합니다. 일반 수정 화면에서 입력 중인 내용은 먼저 저장해주세요.</p>
    <p className="text-sm">현재: {label(current)}</p>
    <label htmlFor="category-only-target">새 대표 카테고리</label>
    <select id="category-only-target" className={fieldCls} value={to} disabled={pending} onChange={e => {
      setTo(e.target.value); setPreview(null); setSaved(false); setMessage("");
    }}>
      {!choices.some(c => c.slug === current) && <option value={current} disabled>{label(current)} (기존)</option>}
      {choices.map(c => <option key={c.slug} value={c.slug}>{label(c.slug)}</option>)}
    </select>
    <button type="button" disabled={pending || !to} className={btnPrimary} onClick={runPreview}>변경 미리보기</button>
    {preview && <div className="mt-3 border rounded p-3">
      <p>대표: {label(preview.oldPrimary)} → {label(preview.newPrimary)}</p>
      <p>기존 목록: {preview.oldMemberships.map(label).join(", ") || "없음"}</p>
      <p>변경 후 목록: {preview.newMemberships.map(label).join(", ")}</p>
      <button type="button" disabled={pending} className={btnPrimary} onClick={commit}>카테고리만 변경 확정</button>
      <button type="button" disabled={pending} onClick={() => setPreview(null)}>취소</button>
    </div>}
    {message && <p role="alert" className={errorCls}>{message}</p>}
    {saved && <p role="status">카테고리 변경 저장 완료</p>}
  </Panel>;
}
