"use client";
import {useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {previewVerifiedPacking,applyVerifiedPacking} from "@/lib/actions/admin-verified-packing";
import {btnPrimary} from "@/components/ui/Panel";
type P=Exclude<Awaited<ReturnType<typeof previewVerifiedPacking>>,{error:string}>;
function parse(input:string){return input.trim().split(/\r?\n/).filter(Boolean).map(line=>{const [id,sourceNo,...rest]=line.trim().split(/[\t, ]+/);return {id,sourceNo,...(rest.length?{invalid:true}:{})};});}
export function VerifiedPackingBatch(){
 const router=useRouter(),[text,setText]=useState(""),[pending,start]=useTransition(),[preview,setPreview]=useState<P|null>(null),[message,setMessage]=useState(""),[backup,setBackup]=useState(false);
 const inputs=parse(text);
 const load=()=>{setPreview(null);setMessage("");setBackup(false);start(async()=>{try{const x=await previewVerifiedPacking(inputs);if(x.rows)setPreview(x);else setMessage(x.error??"조회 실패");}catch{setMessage("조회 실패");}});};
 const download=()=>{if(!preview)return;const url=URL.createObjectURL(new Blob([JSON.stringify({input:inputs,original:preview.rows,token:preview.token},null,2)],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="LUVY_포장옵션_변경전_백업.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);setBackup(true);};
 const save=()=>{if(!preview||!backup||!preview.count)return;start(async()=>{try{const r=await applyVerifiedPacking(inputs,preview.token);setPreview(null);setBackup(false);if("saved" in r){setMessage(`숨김 ${r.saved}개 · 포장 옵션 ${r.options}개 추가 완료 · ${r.held}개 유지/보류`);router.refresh();}else setMessage(r.error??"실패");}catch{setMessage("응답 미확인, 재조회 필요");setPreview(null);setBackup(false);}});};
 return <details className="border border-hairline bg-white" data-testid="verified-packing-collapsible"><summary className="cursor-pointer px-5 py-4 text-sm font-bold">도매처 검증 포장 옵션만 일괄 추가</summary><div className="border-t border-hairline p-5">
  <p className="text-sm mb-2">도매처 현재 상세에서 일반포장·매장용포장 2개 모두 판매가능·추가금 0원으로 확인한 숨김 상품만 입력합니다. 기존 옵션이 있거나 판매중, 원본번호 불일치면 보류. 0원 옵션 단가는 기존 수량별 도매가를 그대로 상속하며 재고는 0, 추적 없음. 상품 가격·품번·카테고리·설명·이미지·판매상태 불변.</p>
  <label className="text-xs">상품 ID, 도매처 상품번호 (행당 1개, 최대 80)</label><textarea rows={6} className="w-full border p-2 text-xs" value={text} onChange={e=>{setText(e.target.value);setPreview(null);setBackup(false);}} disabled={pending} placeholder="qa-product,123456"/>
  <button type="button" className={btnPrimary} disabled={pending||!text.trim()} onClick={load}>검증된 포장 옵션 미리보기</button>
  {preview&&preview.rows&&<div className="mt-4"><p role="status">입력 {preview.rows.length}개 · 추가 {preview.count}개 · 유지/보류 {preview.rows.length-preview.count}개</p><button type="button" className={btnPrimary+" mt-2"} disabled={pending} onClick={download}>변경 전 옵션 JSON 백업</button><div className="max-h-72 overflow-auto"><table className="w-full text-xs"><thead><tr><th>상품</th><th>품번</th><th>원본번호</th><th>상태</th><th>결과</th></tr></thead><tbody>{preview.rows.map(r=><tr key={r.id} data-packing-preview={r.id}><td>{r.name}</td><td>{r.sku}</td><td>{r.sourceNo}</td><td>{r.status}</td><td>{r.state}</td></tr>)}</tbody></table></div><button type="button" className={btnPrimary+" mt-2"} disabled={pending||!backup||!preview.count} onClick={save}>{preview.count}개 검증 포장 옵션만 추가 확정</button></div>}
  {message&&<p role="status" className="mt-3 text-sm">{message}</p>}
 </div></details>;
}
