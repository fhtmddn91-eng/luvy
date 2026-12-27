"use client";
import {useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {previewHiddenCatalog,applyHiddenCatalog} from "@/lib/actions/admin-hidden-catalog-rules";
import {btnPrimary} from "@/components/ui/Panel";
type Preview=Exclude<Awaited<ReturnType<typeof previewHiddenCatalog>>,{error:string}>;
export function HiddenCatalogBatch(){
 const router=useRouter(),[pending,start]=useTransition(),[preview,setPreview]=useState<Preview|null>(null),[selected,setSelected]=useState<string[]>([]),[backedUp,setBackedUp]=useState(false),[message,setMessage]=useState("");
 const load=()=>{setPreview(null);setSelected([]);setBackedUp(false);setMessage("");start(async()=>{try{const data=await previewHiddenCatalog();if(data.plans)setPreview(data);else setMessage(data.error??"조회 실패");}catch{setMessage("조회 실패");}});};
 const backup=()=>{if(!preview)return;const url=URL.createObjectURL(new Blob([JSON.stringify({ruleset:"LUVY-11",original:preview.backup,plan:preview.plans,token:preview.token},null,2)],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="LUVY_숨김상품_변경전_백업.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);setBackedUp(true);};
 const save=()=>{if(!preview||!backedUp||!selected.length)return;const ids=selected;start(async()=>{try{const result=await applyHiddenCatalog(preview.token,ids);setPreview(null);setSelected([]);setBackedUp(false);if("saved" in result){setMessage("숨김 "+result.saved+"개 저장 및 재검증 완료 · 도매가 "+result.priceWrites+"개 변경 · 판매중 "+result.active+"개 유지 · 숨김 "+result.hidden+"개 유지");router.refresh();}else setMessage(result.error??"재조회 필요");}catch{setPreview(null);setSelected([]);setBackedUp(false);setMessage("응답 미확인. 먼저 다시 조회해주세요.");}});};
 return <details className="border border-hairline bg-white" data-testid="hidden-catalog-collapsible"><summary className="cursor-pointer px-5 py-4 text-sm font-bold">숨김 상품 11규칙 정비 · 판매중 상품 유지</summary><div className="border-t border-hairline px-5 py-5">
  <p className="mb-3 text-sm">판매중 상품은 수정하지 않습니다. 숨김 상품의 근거 기반 초안을 계산하고 기존 전환 예약을 해제합니다. 원본 최신 가격·VAT 증빙·배송비·옵션·이미지 등 최종 검수 필요 항목은 별도 표시됩니다. 실제 공개 전환 기능은 없습니다.</p>
  <button type="button" className={btnPrimary} disabled={pending} onClick={load}>숨김 상품 전수 미리보기</button>
  {preview&&preview.plans&&<div className="mt-4"><p role="status">전체 {preview.total}개 · 판매중 {preview.active}개 유지 · 숨김 {preview.hidden}개 · 정비 후보 {preview.changed}개 · 가격 계산 {preview.priced}개</p>
   <button type="button" disabled={pending} className={btnPrimary+" mt-2"} onClick={backup}>변경 전 숨김상품 JSON 백업</button>
   <div className="mt-3 flex flex-wrap gap-3"><button type="button" disabled={pending} onClick={()=>setSelected(preview.plans.filter(x=>x.changed).slice(0,5).map(x=>x.id))}>검증용 5개 선택</button><button type="button" disabled={pending} onClick={()=>setSelected(preview.plans.filter(x=>x.changed).slice(0,80).map(x=>x.id))}>다음 최대 80개 선택</button><button type="button" onClick={()=>setSelected([])}>선택 해제</button></div>
   <div className="max-h-96 overflow-auto mt-2"><table className="w-full text-xs"><thead><tr><th>선택</th><th>상품 ID/상품명</th><th>브랜드·품번</th><th>원본번호/예상매입</th><th>권장가/도매가</th><th>검수 필요</th></tr></thead><tbody>{preview.plans.map(p=><tr key={p.id} className="border-t" data-hidden-plan={p.id}><td><input type="checkbox" aria-label={p.id+" 선택"} disabled={!p.changed||pending||selected.length>=80&&!selected.includes(p.id)} checked={selected.includes(p.id)} onChange={e=>setSelected(old=>e.target.checked?[...old,p.id]:old.filter(x=>x!==p.id))}/></td><td>{p.id}<br/>{p.name} → {p.nextName}</td><td>{p.oldBrand} → {p.nextBrand}<br/>{p.oldSku??"없음"} → {p.nextSku??"보류"}</td><td>{p.sourceNo??"보류"} / {p.paidCost??"보류"}</td><td>{p.oldRetail} → {p.nextRetail}<br/>{p.oldTiers.map(t=>t.unitPrice).join(",")} → {p.nextWholesale??"유지"}{p.margin!==null&&<span> ({(p.margin*100).toFixed(2)}%)</span>}</td><td>{p.holds.join(" · ")}</td></tr>)}</tbody></table></div>
   <p className="mt-2 text-xs">가격은 저장된 원본 기록과 설정한 마진식 기준 초안이며, 현재 도매처 실제 결제액이나 옵션까지 검증되었다는 뜻이 아닙니다.</p>
   <button type="button" className={btnPrimary+" mt-2"} disabled={pending||!backedUp||!selected.length} onClick={save}>{selected.length}개 숨김 유지하며 정비 확정</button>
  </div>}
  {message&&<p role="status" className="mt-3 text-sm">{message}</p>}
 </div></details>;
}
