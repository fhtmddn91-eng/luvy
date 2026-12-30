"use client";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { previewAdminBulkPublish, commitAdminBulkPublish } from "@/lib/actions/admin-bulk-publish";
import type { BulkTarget } from "@/lib/adminBulkPublish";
import type { ProductListStatus } from "@/lib/adminProductList";
type Preview = NonNullable<Awaited<ReturnType<typeof previewAdminBulkPublish>>["preview"]>;
type SelectionContext = { selected: string[]; mode: "ids"|"all"; busy: boolean; locked: boolean; pageIds: string[]; toggle(id:string):void; togglePage():void };
const Context=createContext<SelectionContext|null>(null);
const useSelection=()=>{const c=useContext(Context);if(!c)throw Error("selection unavailable");return c;};
export function BulkPublishRowCheckbox({id,name}:{id:string;name:string}){
 const s=useSelection();return <input type="checkbox" aria-label={name+" 선택"} checked={s.mode==="all"||s.selected.includes(id)}
   disabled={s.busy||s.locked||s.mode==="all"} onChange={()=>s.toggle(id)} />;
}
export function BulkPublishPageCheckbox(){
 const s=useSelection();return <input type="checkbox" aria-label="현재 페이지 전체 선택" checked={s.mode==="all"||s.pageIds.length>0&&s.pageIds.every(id=>s.selected.includes(id))}
   disabled={s.busy||s.locked||s.mode==="all"||!s.pageIds.length} onChange={s.togglePage} />;
}
export function BulkPublishSelection({children,pageIds,q,status,total}:{children:ReactNode;pageIds:string[];q:string;status:ProductListStatus;total:number}){
 const router=useRouter();
 const [selected,setSelected]=useState<string[]>([]),[mode,setMode]=useState<"ids"|"all">("ids");
 const [target,setTarget]=useState<BulkTarget>("ACTIVE");
 const [busy,setBusy]=useState(false),[preview,setPreview]=useState<Preview|null>(null),[confirmed,setConfirmed]=useState(false),[message,setMessage]=useState("");
 const [cursor,setCursor]=useState(0),[published,setPublished]=useState(0),[rejected,setRejected]=useState<{id:string;reasons:string[]}[]>([]);
 const [attempted,setAttempted]=useState(false);
 const locked=attempted;
 const inFlight=useRef(false);
 function reset(){setPreview(null);setConfirmed(false);setMessage("");setAttempted(false);setCursor(0);setPublished(0);setRejected([]);}
 function toggle(id:string){if(busy||locked)return;reset();setSelected(old=>old.includes(id)?old.filter(x=>x!==id):[...old,id]);}
 function togglePage(){if(busy||locked)return;reset();setMode("ids");setSelected(old=>pageIds.every(id=>old.includes(id))?old.filter(id=>!pageIds.includes(id)):[...new Set([...old,...pageIds])]);}
 function all(){reset();setSelected([]);setMode("all");}
 function clear(){reset();setSelected([]);setMode("ids");}
 async function inspect(){
  if(busy||locked||inFlight.current)return;inFlight.current=true;reset();setBusy(true);
  try{
   const out=await previewAdminBulkPublish(mode==="all"?{mode,q,status,target}:{mode,q,status,target,ids:selected});
   if(out.preview)setPreview(out.preview);else setMessage(out.error??"검수 실패");
  }catch{setMessage("검수 응답을 확인하지 못했습니다. 다시 검수해주세요.");}
  finally{inFlight.current=false;setBusy(false);}
 }
 async function commit(){
  if(!preview||!confirmed||busy||inFlight.current||cursor>=preview.batches.length)return;
  inFlight.current=true;
  setAttempted(true);setBusy(true);setMessage("");
  let n=cursor,p=published,r=rejected.slice();
  try{
   while(n<preview.batches.length){
    const out=await commitAdminBulkPublish(preview.batches[n].token);
    if(!out.result||out.result.target!==preview.target){setMessage(out.error??"결과 확인 실패");break;}
    p+=out.result.published.length;r.push(...out.result.excluded);n++;
    setCursor(n);setPublished(p);setRejected(r.slice());
   }
   if(n===preview.batches.length){setMessage("선택한 검수 묶음 처리 완료. 아래 결과를 확인해주세요.");router.refresh();}
  }catch{setMessage("이번 묶음의 응답을 확인하지 못했습니다. 같은 묶음을 다시 확인할 수 있습니다.");}
  finally{inFlight.current=false;setBusy(false);}
 }
 const selection={selected,mode,busy,locked,pageIds,toggle,togglePage};
 return <Context.Provider value={selection}>
 <div className="mb-3 rounded border border-hairline bg-white p-3 text-sm" data-testid="bulk-publish-panel">
  <p className="mb-2 font-semibold">상품 일괄 상태 변경</p>
  <div className="flex flex-wrap items-center gap-2">
   <button type="button" disabled={busy||locked||!pageIds.length} onClick={togglePage} className="border px-3 py-2">현재 페이지 선택 ({pageIds.length})</button>
   <button type="button" disabled={busy||locked||!total} onClick={all} className="border px-3 py-2">검색·필터 전체 선택 ({total})</button>
   <button type="button" disabled={busy} onClick={clear} className="border px-3 py-2">{attempted?"결과 닫기":"선택 해제"}</button>
   <span aria-live="polite">{mode==="all"?"현재 검색·필터 전체": "개별/현재 페이지"} · {mode==="all"?total:selected.length}개 선택</span>
  </div>
  <div className="mt-3 flex flex-wrap items-center gap-3 border-t pt-3">
   <span className="font-semibold">변경할 상태</span>
   {(["ACTIVE","HIDDEN"] as const).map(v=><label key={v} className="flex items-center gap-2 border bg-white px-3 py-2 font-semibold">
    <input type="radio" name="bulk-target" checked={target===v} disabled={busy||locked} onChange={()=>{reset();setTarget(v);}}/>{v==="ACTIVE"?"판매중":"숨김"}
   </label>)}
   <button type="button" disabled={busy||locked||!(mode==="all"?total:selected.length)} onClick={inspect} className="bg-ink-deep px-4 py-2 font-semibold text-white disabled:opacity-40">적용 전 검수</button>
   {!(mode==="all"?total:selected.length)&&<span className="text-xs text-muted">상품을 먼저 선택하세요.</span>}
  </div>
  <p className="mt-2 text-xs text-muted">판매중은 기존 상품 검수와 현재 저장정보가 일치하고 도매처 품절 등 보류 사유가 없는 숨김 상품만 전환하고, 숨김은 현재 판매중인 상품만 전환합니다. 상태 변경은 확인 버튼을 누른 후에만 진행합니다. 완료될 때까지 이 화면을 유지해주세요.</p>
  {preview&&<div className="mt-3 border-t pt-3">
   <p className="font-semibold">검수 결과 ({preview.target==="ACTIVE"?"판매중":"숨김"}): 선택 {preview.selected}개 · 적용 가능 {preview.eligible.length}개 · 제외 {preview.excluded.length}개</p>
   <details className="mt-2"><summary>적용 가능 상품 {preview.eligible.length}개 확인</summary>
    <ul className="max-h-48 overflow-auto text-xs">{preview.eligible.map(x=><li key={x.id}>{x.sku??"품번 없음"} · {x.name}</li>)}</ul></details>
   <details className="mt-2" open={preview.excluded.length>0&&preview.excluded.length<=10}><summary>제외 상품 {preview.excluded.length}개 및 사유</summary>
    <ul className="max-h-48 overflow-auto text-xs">{preview.excluded.map(x=><li key={x.id}>{x.sku??"품번 없음"} · {x.name}: {x.reasons.join(" · ")}</li>)}</ul></details>
   {preview.eligible.length===0&&<p className="mt-2 text-amber-800">적용 가능한 상품이 없습니다. 위 제외 사유를 확인해주세요.</p>}
   {!attempted&&preview.eligible.length>0&&<label className="mt-3 flex items-center gap-2"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> 검수 결과를 확인했으며 적용 가능 상품만 {preview.target==="ACTIVE"?"판매중":"숨김"}으로 전환합니다.</label>}
   {(preview.eligible.length===0||cursor<preview.batches.length)&&<button type="button" disabled={busy||!confirmed||preview.eligible.length===0} onClick={commit} className="mt-2 bg-ink-deep px-3 py-2 text-white disabled:opacity-40">{attempted?"미완료 묶음 다시 확인":"검수 완료 "+preview.eligible.length+"개 "+(preview.target==="ACTIVE"?"판매중":"숨김")+" 적용"}</button>}
   {attempted&&<div role="status" className="mt-3 text-sm">
    확인 완료 묶음 {cursor}/{preview.batches.length} · {preview.target==="ACTIVE"?"새 판매중":"새 숨김"} {published}개 · 적용 시 제외 {rejected.length}개 · 아직 결과 미확정 {preview.eligible.length-published-rejected.length}개
    {rejected.length>0&&<details><summary>적용 시 제외 사유</summary><ul className="max-h-48 overflow-auto text-xs">{rejected.map(x=><li key={x.id}>{preview.eligible.find(e=>e.id===x.id)?.sku??x.id}: {x.reasons.join(" · ")}</li>)}</ul></details>}
   </div>}
  </div>}
  {busy&&<p role="status" className="mt-2">처리 중입니다. 잠시 기다려주세요.</p>}
  {message&&<p role="status" className="mt-2 text-amber-800">{message}</p>}
 </div>
 {children}
 </Context.Provider>;
}
