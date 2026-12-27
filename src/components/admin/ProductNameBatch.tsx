"use client";

import {useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {btnPrimary} from "@/components/ui/Panel";
import {areaCls,errorCls} from "@/components/ui/form";
import {previewProductNames,applyProductNames,type NameBatchRow,type NamePreview} from "@/lib/actions/admin-product-name-only";
import {IMPORTED_GENERIC_NAME} from "@/lib/productNameCorrection";

export function ProductNameBatch(){
  const router=useRouter();
  const [value,setValue]=useState("");
  const [previews,setPreviews]=useState<NamePreview[]>([]);
  const [message,setMessage]=useState("");
  const [count,setCount]=useState(0);
  const [pending,startTransition]=useTransition();
  function runPreview(){
    setMessage("");setCount(0);setPreviews([]);
    let rows:NameBatchRow[];
    try{
      const parsed:unknown=JSON.parse(value);
      if(!Array.isArray(parsed)||parsed.length<1||parsed.length>30||
        parsed.some(r=>!r||typeof r!=="object"||Object.keys(r).length!==3||
          typeof r.productId!=="string"||typeof r.expectedOldName!=="string"||typeof r.newName!=="string"||
          Object.keys(r).some(k=>!["productId","expectedOldName","newName"].includes(k))))throw Error("input");
      rows=parsed;
    }catch{setMessage("상품 ID / 기존 상품명 / 새 상품명의 JSON 배열 1~30개를 확인해주세요.");return;}
    startTransition(async()=>{
      try{
        const result=await previewProductNames(rows);
        if("previews" in result)setPreviews(result.previews);
        else setMessage("error" in result?result.error:"상품명 미리보기 실패");
      }catch{setMessage("상품명 미리보기 응답을 확인하지 못했습니다.");}
    });
  }
  function commit(){
    if(!previews.length)return;
    setMessage("");
    startTransition(async()=>{
      try{
        const result=await applyProductNames(previews);
        setPreviews([]);
        if("savedCount" in result){setCount(result.savedCount);router.refresh();}
        else setMessage("error" in result?result.error:"상품명 저장 결과 확인 필요");
      }catch{setPreviews([]);setMessage("상품명 저장 응답을 확인하지 못했습니다. 다시 저장하기 전에 실제 상품명을 확인해주세요.");}
    });
  }
  return <details className="border border-hairline bg-white" data-testid="name-batch-collapsible">
    <summary className="cursor-pointer px-5 py-4 text-[13px] font-bold text-ink-deep sm:px-6">
      상품명만 일괄 수정 (상세 상품명 기준, 최대 30개)
      <span className="ml-3 text-[11px] font-normal text-muted">{pending?"처리 중…":count>0?`${count}개 저장 완료`:message?"확인 필요":"클릭하여 펼치기 / 접기"}</span>
    </summary>
    <div className="border-t border-hairline px-5 py-5 sm:px-6">
    <p className="text-sm mb-2">숨김 상태·권장 판매가 0원·판매 전환 요청 없음인 상품 중 공통 사이트 제목이 잘못 저장된 상품 전용입니다. 상세 설명의 상품명: 항목과 새 상품명이 정확히 일치해야 저장됩니다. 카테고리·가격·재고·품번·이미지·상세·옵션·판매상태는 그대로 유지됩니다. 한 건이라도 오류가 있으면 이번 묶음 전체를 저장하지 않습니다.</p>
    <label htmlFor="name-batch-input">상품명 수정용 JSON (상품 ID / 기존 상품명 / 새 상품명)</label>
    <textarea id="name-batch-input" className={areaCls} rows={5} disabled={pending}
      placeholder={JSON.stringify([{productId:"상품고유ID",expectedOldName:IMPORTED_GENERIC_NAME,newName:"상세의 실제 상품명"}])}
      value={value} onChange={e=>{setValue(e.target.value);setPreviews([]);setCount(0);setMessage("");}} />
    <button type="button" className={btnPrimary} disabled={pending} onClick={runPreview}>상품명 미리보기</button>
    {previews.length>0&&<div className="my-3">
      <p>{previews.length}개 상품명의 상세 근거를 검증했습니다. 다음 이름으로만 변경됩니다.</p>
      <ul className="text-sm max-h-80 overflow-auto">{previews.map(p=><li className="border-b py-2" key={p.productId}>
        <strong>{p.productId}</strong><br/>기존: {p.expectedOldName}<br/>새 상품명: {p.newName}
      </li>)}</ul>
      <button type="button" className={btnPrimary} disabled={pending} onClick={commit}>{previews.length}개 상품명만 변경 확정</button>
      <button type="button" disabled={pending} onClick={()=>setPreviews([])}>상품명 변경 취소</button>
    </div>}
    {message&&<p role="alert" className={errorCls}>{message}</p>}
    {count>0&&<p role="status">{count}개 상품명 변경 저장 완료</p>}
    </div>
  </details>;
}
