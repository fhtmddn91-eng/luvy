"use client";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { previewAdminBulkPublish, commitAdminBulkPublish } from "@/lib/actions/admin-bulk-publish";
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
   const out=await previewAdminBulkPublish(mode==="all"?{mode,q,status}:{mode,q,status,ids:selected});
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
    if(!out.result){setMessage(out.error??"결과 확인 실패");break;}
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
  <p className="mb-2 font-semibold">상품 일괄 판매 전환</p>
  <div className="flex flex-wrap items-center gap-2">
   <button type="button" disabled={busy||locked||!pageIds.length} onClick={togglePage} className="border px-3 py-2">현재 페이지 선택 ({pageIds.length})</button>
   <button type="button" disabled={busy||locked||!total} onClick={all} className="border px-3 py-2">검색·필터 전체 선택 ({total})</button>
   <button type="button" disabled={busy} onClick={clear} className="border px-3 py-2">{attempted?"결과 닫기":"선택 해제"}</button>
   <span aria-live="polite">{mode==="all"?"현재 검색·필터 전체": "개별/현재 페이지"} · {mode==="all"?total:selected.length}개 선택</span>
   <button type="button" disabled={busy||locked||!(mode==="all"?total:selected.length)} onClick={inspect} className="bg-ink-deep px-3 py-2 text-white disabled:opacity-40">선택 상품 검수</button>
  </div>
  <p className="mt-2 text-xs text-muted">판매중·품절·미검수·24시간 경과 등 검수 불일치는 제외합니다. 판매 전환은 아래 확인 버튼을 누른 후에만 진행합니다. 완료될 때까지 이 화면을 유지해주세요.</p>
  {preview&&<div className="mt-3 border-t pt-3">
   <p className="font-semibold">검수 결과: 선택 {preview.selected}개 · 판매 가능 {preview.eligible.length}개 · 제외 {preview.excluded.length}개</p>
   <details className="mt-2"><summary>판매 가능 상품 {preview.eligible.length}개 확인</summary>
    <ul className="max-h-48 overflow-auto text-xs">{preview.eligible.map(x=><li key={x.id}>{x.sku??"품번 없음"} · {x.name}</li>)}</ul></details>
   <details className="mt-2" open={preview.excluded.length>0&&preview.excluded.length<=10}><summary>제외 상품 {preview.excluded.length}개 및 사유</summary>
    <ul className="max-h-48 overflow-auto text-xs">{preview.excluded.map(x=><li key={x.id}>{x.sku??"품번 없음"} · {x.name}: {x.reasons.join(" · ")}</li>)}</ul></details>
   {!attempted&&preview.eligible.length>0&&<label className="mt-3 flex items-center gap-2"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> 검수 결과를 확인했으며 판매 가능 상품만 판매중으로 전환합니다.</label>}
   {preview.eligible.length>0&&cursor<preview.batches.length&&<button type="button" disabled={busy||!confirmed} onClick={commit} className="mt-2 bg-ink-deep px-3 py-2 text-white disabled:opacity-40">{attempted?"미완료 묶음 다시 확인":"검수 완료 "+preview.eligible.length+"개 판매중 전환"}</button>}
   {attempted&&<div role="status" className="mt-3 text-sm">
    확인 완료 묶음 {cursor}/{preview.batches.length} · 새 판매중 {published}개 · 적용 시 제외 {rejected.length}개 · 아직 결과 미확정 {preview.eligible.length-published-rejected.length}개
    {rejected.length>0&&<details><summary>적용 시 제외 사유</summary><ul className="max-h-48 overflow-auto text-xs">{rejected.map(x=><li key={x.id}>{preview.eligible.find(e=>e.id===x.id)?.sku??x.id}: {x.reasons.join(" · ")}</li>)}</ul></details>}
   </div>}
  </div>}
  {busy&&<p role="status" className="mt-2">처리 중입니다. 잠시 기다려주세요.</p>}
  {message&&<p role="status" className="mt-2 text-amber-800">{message}</p>}
 </div>
 {children}
 </Context.Provider>;
}
