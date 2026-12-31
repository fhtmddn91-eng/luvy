"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { previewVerifiedLovemallImport,commitVerifiedLovemallImport } from "@/lib/actions/admin-lovemall-batch";
import {btnPrimary} from "@/components/ui/Panel";
type Preview=Extract<Awaited<ReturnType<typeof previewVerifiedLovemallImport>>,{token:string}>;
export function VerifiedLovemallImport(){
 const [raw,setRaw]=useState(""),[preview,setPreview]=useState<Preview|null>(null),[message,setMessage]=useState(""),[pending,start]=useTransition(),router=useRouter();
 const load=()=>{setPreview(null);setMessage("");let payload:unknown;try{payload=JSON.parse(raw);}catch{setMessage("상품 검수 JSON 형식을 확인해주세요.");return;}start(async()=>{try{const p=await previewVerifiedLovemallImport(payload);if(p.token&&p.plan)setPreview(p);else setMessage(p.error??"미리보기 실패");}catch{setMessage("미리보기 실패. 실제 저장은 없습니다.");}});};
 const save=()=>{if(!preview||preview.readyCount!==preview.plan.length)return;const token=preview.token,payload=JSON.parse(raw);setPreview(null);start(async()=>{try{const r=await commitVerifiedLovemallImport(payload,token);if("saved" in r&&r.saved){setMessage("숨김 "+r.saved+"개 등록·재검증 완료. 판매중 "+r.active+"개 · 숨김 "+r.hidden+"개. 품번 "+r.inserted.map(x=>x.sku).join(", "));setRaw("");router.refresh();}else setMessage("error" in r?r.error:"저장 결과 재확인 필요");}catch{setMessage("응답 미확인: 다시 미리보기하여 이미 등록되었는지 확인한 뒤 진행하세요.");}});};
 return <details className="border border-hairline bg-white" data-testid="verified-lovemall-import">
 <summary className="cursor-pointer px-5 py-4 text-sm font-bold">러브몰 검수 완료 상품 숨김 일괄등록</summary>
 <div className="border-t border-hairline px-5 py-5 space-y-3">
 <p className="text-sm">원본 가격·옵션·공급·이미지 사용권·정확한 분류를 확인한 신규 상품의 검수 JSON을 1~5개씩 넣으세요. 특별공급·제한 브랜드·중복·불명확한 상품은 제외합니다. 목표 순마진 15% 도매가가 원본 권장가를 초과할 때만 100원 단위로 원본 권장가 이내의 최고 도매가를 적용하며, 순이익이 양수일 때만 등록합니다. 기존 상품은 수정하지 않으며 자동 판매 전환은 없습니다.</p>
 <p className="text-xs">향수·오락용품의 기타용품 대분류는 하위 분류 없이 직접 등록할 수 있습니다. sourceCategory는 기타용품, categorySlug는 miscellaneous, sourceUrl은 러브몰 기타용품 목록의 실제 원본 링크(category/83/display/1/)를 사용하세요. 다른 대분류는 기존과 같이 세부 카테고리가 필요합니다.</p>
 <p className="text-xs">사이즈는 단일 원본 축과 패키지 구성이 확인된 경우만 지원합니다. optionPolicy: SIZE, sizeProof: &#123;axis, singleAxisConfirmed: true, packageCompositionConfirmed: true, options: [&#123;label, additionalSupply, selectedRawSupply, available: true&#125;]&#125;. 각 옵션의 실제 선택 공급가를 직접 확인하세요. 하나라도 확인되지 않으면 상품 전체를 보류합니다.</p>
 <label className="block text-xs font-semibold" htmlFor="verified-lovemall-payload">원본 검수 목록 JSON</label>
 <textarea id="verified-lovemall-payload" className="block w-full border p-2 font-mono text-xs" rows={6} value={raw} disabled={pending} onChange={e=>{setRaw(e.target.value);setPreview(null);setMessage("");}} placeholder='[{"sourceNo":"...","sourceUrl":"https://0625.co.kr/...","...":"..."}]'/>
 <button type="button" className={btnPrimary} onClick={load} disabled={pending||!raw.trim()}>숨김 등록 사전검수</button>
 {preview&&<div className="space-y-2"><p role="status">신규 검수 {preview.readyCount}/{preview.plan.length}개 · 기존 전체 {preview.total}개</p>
 <VerifiedLovemallPreviewTable plan={preview.plan} />
 <p className="text-xs">저장 시 최신 전체 중복과 실제 이미지 바이트를 재검수합니다. 보류가 있으면 제외 후 새로 사전검수하세요.</p>
 <button type="button" className={btnPrimary} onClick={save} disabled={pending||preview.readyCount!==preview.plan.length||!preview.readyCount}>{preview.readyCount}개 숨김 신규등록</button>
 </div>}
 {message&&<p role="status" className="text-sm">{message}</p>}
 </div></details>;
}

export function VerifiedLovemallPreviewTable({plan}:{plan:Preview["plan"]}) {
 return ( <div className="overflow-auto"><table className="w-full text-xs"><thead><tr><th>원본번호</th><th>품번·상품명</th><th>권장가 / 도매가</th><th>마진·검수</th></tr></thead><tbody>{plan.map((p,i)=><tr key={p.sourceNo+"-"+i} className="border-t"><td>{p.sourceNo}</td><td>{p.ready?p.sku+" · "+p.input.name:"보류"}</td><td>{p.ready?p.input.recommendedRetail+" / "+p.wholesale:"-"}</td><td>{p.ready?<><span>순이익 {p.net.toLocaleString("ko-KR")}원 · 순마진 {(p.margin*100).toFixed(2)}% · 이미지 {p.input.mainImages.length+p.input.detailImages.length}장</span>{p.pricePolicy==="RETAIL_CAP"&&<span className="block font-semibold text-amber-800">저마진 예외 · 15% 목표 도매가 {p.targetWholesale.toLocaleString("ko-KR")}원 초과 방지</span>}{p.retailEqual&&<span className="block font-semibold text-amber-800">주의: 도매가 = 권장가 · 거래처 판매차익 0원</span>}{p.sizePricing&&<ul className="mt-2 space-y-1">{p.sizePricing.variants.map(v=><li key={v.label}>{v.label} · 원본 추가 {v.additionalSupply.toLocaleString("ko-KR")}원 · 선택 공급가 {v.selectedRawSupply.toLocaleString("ko-KR")}원 · 도매가 {v.price.sale.toLocaleString("ko-KR")}원 · 순이익 {v.price.net.toLocaleString("ko-KR")}원 / {(v.price.margin*100).toFixed(2)}% {v.price.policy==="RETAIL_CAP"&&"· 저마진 예외"} {v.price.retailEqual&&"· 도매가 = 권장가"}</li>)}</ul>}</>:p.reasons.join(" · ")}</td></tr>)}</tbody></table></div>);
}
