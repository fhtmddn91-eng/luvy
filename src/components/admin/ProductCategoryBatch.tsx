"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { previewProductCategories, applyProductCategories, type CategoryPreview } from "@/lib/actions/admin-product-category-only";
import { btnPrimary } from "@/components/ui/Panel";
import { areaCls, errorCls } from "@/components/ui/form";

type Category = {slug: string; name: string; parentSlug: string|null; active: boolean};
export function ProductCategoryBatch({ categories }: {categories: Category[]}) {
  const router = useRouter();
  const [value,setValue] = useState("");
  const [previews,setPreviews] = useState<CategoryPreview[]>([]);
  const [message,setMessage] = useState("");
  const [count,setCount] = useState(0);
  const [pending,startTransition] = useTransition();
  const label=(s:string)=> {
    const c=categories.find(c=>c.slug===s);
    const p=categories.find(p=>p.slug===c?.parentSlug);
    return c ? p ? `${p.name} › ${c.name} (${s})` : `${c.name} (${s})` : s;
  };
  function runPreview() {
    setMessage("");setCount(0);setPreviews([]);
    let cells: string[][];
    try {
      if (value.trim().startsWith("[")) {
        const rows: unknown = JSON.parse(value);
        if (!Array.isArray(rows) || rows.some(r => !r || Object.keys(r).some(k => !["productId","expectedOldPrimary","newPrimary"].includes(k)) ||
          typeof r.productId !== "string" || typeof r.expectedOldPrimary !== "string" || typeof r.newPrimary !== "string")) throw Error("input");
        cells = rows.map(r=>[r.productId, r.expectedOldPrimary, r.newPrimary]);
      } else {
        const lines=value.split(/\r?\n/).filter(l=>l.trim());
        cells=lines.map(l=>l.split(l.includes("\t")?"\t":",").map(s=>s.trim()));
      }
    } catch {
      setMessage("JSON 배열 형식 또는 탭/쉼표 3열을 확인해주세요.");return;
    }
    if(cells.length<1||cells.length>30||cells.some(c=>c.length!==3||!c[0]||!c[2])){
      setMessage("1~30줄의 상품 ID, 현재 대표 slug, 새 대표 slug를 탭/쉼표로 구분해주세요.");return;
    }
    startTransition(async()=>{
      try {
        const result=await previewProductCategories(cells.map(([productId,expectedOldPrimary,newPrimary])=>({productId,expectedOldPrimary,newPrimary})));
        if("previews" in result)setPreviews(result.previews);
        else setMessage("error" in result?result.error:"미리보기 실패");
      }catch{setMessage("미리보기 응답을 확인하지 못했습니다.");}
    });
  }
  function commit(){
    if(!previews.length)return;
    setMessage("");
    startTransition(async()=>{
      try{
        const result=await applyProductCategories(previews);
        setPreviews([]);
        if("savedCount" in result){setCount(result.savedCount);router.refresh();}
        else setMessage("error" in result?result.error:"저장 결과 확인 필요");
      }catch{setPreviews([]);setMessage("저장 응답을 확인하지 못했습니다. 다시 저장하기 전에 상품 카테고리를 확인해주세요.");}
    });
  }
  return <details className="border border-hairline bg-white" data-testid="category-batch-collapsible">
    <summary className="cursor-pointer px-5 py-4 text-[13px] font-bold text-ink-deep sm:px-6">
      숨김·권장 판매가 0원 카테고리 일괄 변경 (최대 30개)
      <span className="ml-3 text-[11px] font-normal text-muted">{pending?"처리 중…":count>0?`${count}개 저장 완료`:message?"확인 필요":"클릭하여 펼치기 / 접기"}</span>
    </summary>
    <div className="border-t border-hairline px-5 py-5 sm:px-6">
    <p className="text-sm mb-2">숨김 상태·권장 판매가 0원·판매 전환 요청 없음인 상품 전용입니다. 가격이 정해졌거나 판매중인 상품은 개별 상품의 카테고리만 변경 기능을 사용하세요. 상품 ID, 현재 대표 slug, 새 대표 slug를 한 줄씩 붙여넣거나 JSON 배열을 입력하세요. 가격·재고·판매상태와 기존 추가 카테고리는 유지됩니다. 오류가 한 건이라도 있으면 이번 묶음의 변경을 저장하지 않습니다.</p>
    <details className="mb-2"><summary>활성 카테고리 slug 보기</summary>
      <ul className="text-sm">{categories.filter(c=>c.active&&(!c.parentSlug||categories.some(p=>p.slug===c.parentSlug&&p.active))).map(c=><li key={c.slug}>{label(c.slug)}</li>)}</ul>
    </details>
    <label htmlFor="category-batch-input">상품 ID / 현재 대표 / 새 대표</label>
    <textarea id="category-batch-input" className={areaCls} rows={5} disabled={pending}
      placeholder={"상품고유ID\t현재slug\t새slug"} value={value} onChange={e=>{setValue(e.target.value);setPreviews([]);setCount(0);setMessage("");}} />
    <button type="button" className={btnPrimary} disabled={pending} onClick={runPreview}>일괄 미리보기</button>
    {previews.length>0&&<div className="my-3">
      <p>{previews.length}개 변경 예정. 아래의 대표·추가 카테고리를 검토하세요.</p>
      <ul className="text-sm max-h-80 overflow-auto">{previews.map(p=><li className="border-b py-2" key={p.productId}>
        <strong>{p.productId}</strong><br/>{label(p.oldPrimary)} → {label(p.newPrimary)}<br/>
        기존 목록: {p.oldMemberships.map(label).join(", ")||"없음"}<br/>변경 후 목록: {p.newMemberships.map(label).join(", ")}
      </li>)}</ul>
      <button type="button" className={btnPrimary} disabled={pending} onClick={commit}>{previews.length}개 카테고리만 변경 확정</button>
      <button type="button" disabled={pending} onClick={()=>setPreviews([])}>취소</button>
    </div>}
    {message&&<p role="alert" className={errorCls}>{message}</p>}
    {count>0&&<p role="status">{count}개 카테고리 변경 저장 완료</p>}
    </div>
  </details>;
}
