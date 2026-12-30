"use client";
import {useState,useRef} from "react";
import {useRouter} from "next/navigation";
import {previewAdminSameNameImport,commitAdminSameNameImport} from "@/lib/actions/admin-same-name-review";
type Preview=NonNullable<Awaited<ReturnType<typeof previewAdminSameNameImport>>["preview"]>;
export function SameNameReviewImport(){
 const router=useRouter(),busyRef=useRef(false);
 const [raw,setRaw]=useState(""),[preview,setPreview]=useState<Preview|null>(null),[busy,setBusy]=useState(false),[agreed,setAgreed]=useState(false),[message,setMessage]=useState("");
 function change(value:string){setRaw(value);setPreview(null);setAgreed(false);setMessage("");}
 async function inspect(){
  if(busyRef.current)return;busyRef.current=true;setBusy(true);setMessage("");setPreview(null);setAgreed(false);
  try{const r=await previewAdminSameNameImport(raw);if(r.preview)setPreview(r.preview);else setMessage(r.error??"확인 실패");}
  catch{setMessage("미리보기 응답 확인 실패");}finally{busyRef.current=false;setBusy(false);}
 }
 async function save(){
  if(busyRef.current||!agreed||!preview?.token)return;busyRef.current=true;setBusy(true);setMessage("");
  try{const r=await commitAdminSameNameImport(raw,preview.token);if(r.result){setMessage("검토 목록 등록 완료. 상품은 변경하지 않았습니다.");setRaw("");setPreview(null);router.refresh();}else setMessage(r.error??"등록 확인 실패");}
  catch{setMessage("결과를 확인하지 못했습니다. 목록을 새로고침해주세요.");}finally{busyRef.current=false;setBusy(false);}
 }
 return <details className="mb-4 border border-hairline bg-white p-4">
  <summary className="cursor-pointer font-semibold">검토 기록 등록 (관리자 전용)</summary>
  <p className="my-2 text-sm text-muted">기존 검토 JSON 목록을 등록합니다. 정확히 일치하는 품번만 상품 ID에 연결하고 상품·판매 상태는 수정하지 않습니다. 사용자 제외 및 연결되지 않은 항목은 자동 생성하지 않습니다.</p>
  <label className="block text-sm">검토 JSON 파일<input type="file" accept=".json,application/json" disabled={busy} className="block"
    onChange={async e=>{const f=e.target.files?.[0];if(!f)return;if(f.size>1_000_000){setMessage("1MB 이하 파일만 등록할 수 있습니다.");return;}try{change(await f.text());}catch{setMessage("파일 읽기 실패");}}}/></label>
  <label className="mt-2 block text-sm">또는 JSON 붙여넣기<textarea value={raw} disabled={busy} onChange={e=>change(e.target.value)} rows={4} className="block w-full border p-2 text-xs" /></label>
  <button type="button" disabled={busy||!raw} onClick={inspect} className="mt-2 border px-3 py-2">검토 목록 미리보기</button>
  {preview&&<div className="mt-3 text-sm">
    <p>전체 {preview.selected}개 · 기록상 일치 {preview.matched}개 · 원본 누락 {preview.missing}개</p>
    <p>정확한 품번 연결 {preview.bound}개 · 연결되지 않음 {preview.unresolved}개 · 사용자 제외 {preview.excluded}개</p>
    {preview.already?<p>동일한 목록이 이미 등록되어 있습니다.</p>:<>
      <label className="mt-2 flex gap-2"><input type="checkbox" checked={agreed} disabled={busy} onChange={e=>setAgreed(e.target.checked)}/> 이 검토 기록만 등록하는 것을 확인했습니다.</label>
      <button type="button" disabled={busy||!agreed||!preview.token} onClick={save} className="mt-2 bg-ink-deep px-3 py-2 text-white disabled:opacity-40">검토 목록 등록</button>
    </>}
  </div>}
  {message&&<p role="status" className="mt-2 text-sm">{message}</p>}
 </details>;
}
