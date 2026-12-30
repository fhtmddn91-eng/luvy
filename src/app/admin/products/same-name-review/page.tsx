import Link from "next/link";
import {db} from "@/lib/db";
import {requireAdmin} from "@/lib/auth";
import {loadSameNameReview,type CurrentState} from "@/lib/adminSameNameReview";
import {SameNameReviewImport} from "@/components/admin/SameNameReviewImport";
import {paginate,pageWindow,PER_PAGE_CHOICES} from "@/lib/pagination";
import {formatSupplierCheckedAt} from "@/lib/adminSupplierAvailability";
import {PageHeader,Panel,TableWrap,Th,EmptyState} from "@/components/ui/Panel";
const path="/admin/products/same-name-review";
const historyFilters=[{value:"ALL",label:"전체 검토"},{value:"MATCH",label:"기록상 원본 일치"},{value:"MISSING",label:"기록상 원본 누락"}] as const;
const currentLabels:Record<CurrentState,string>={MATCH:"현재 일치",MISSING:"현재 원본 누락",CHECK:"재검토 필요",UNRESOLVED:"연결 안 됨",DELETED:"삭제된 상품",EXCLUDED:"사용자 제외"};
type History=typeof historyFilters[number]["value"];
export default async function SameNameReviewPage({searchParams}:{searchParams:Promise<{q?:string;history?:string;current?:string;page?:string;per?:string}>}){
 await requireAdmin();
 const params=await searchParams;
 const q=typeof params.q==="string"?params.q.trim().slice(0,300):"";
 const history=historyFilters.some(x=>x.value===params.history)?params.history as History:"ALL";
 const current=typeof params.current==="string"&&Object.hasOwn(currentLabels,params.current)?params.current as CurrentState:"ALL";
 let data;
 try{data=await db.$transaction(tx=>loadSameNameReview(tx),{isolationLevel:"RepeatableRead",timeout:30000});}
 catch{return <div><PageHeader title="동일명 검토" eyebrow="Catalog" description="검토 기록 조회 실패"/><Link href="/admin/products">상품 관리 돌아가기</Link><p role="alert">검토 기록을 읽지 못했습니다. 상품은 변경되지 않았습니다.</p></div>;}
 const scoped=data.rows.filter(r=>!q||[r.sku,r.currentSku,r.sourceNo,r.productName].some(x=>x?.toLowerCase().includes(q.toLowerCase())));
 const currentScoped=scoped.filter(r=>current==="ALL"||r.state===current);
 const counts={ALL:currentScoped.length,MATCH:currentScoped.filter(r=>r.historical==="exact_source_and_order_link_match").length,MISSING:currentScoped.filter(r=>r.historical==="original_missing").length};
 const filtered=currentScoped.filter(r=>history==="ALL"||(history==="MATCH"?r.historical==="exact_source_and_order_link_match":r.historical==="original_missing"));
 const pg=paginate(filtered.length,Number(params.page??"1"),Number(params.per??"0"));
 const rows=filtered.slice(pg.skip,pg.skip+pg.take);
 function href(h:History=history,c:CurrentState|"ALL"=current,page=1,per=pg.take){
  const sp=new URLSearchParams();if(q)sp.set("q",q);if(h!=="ALL")sp.set("history",h);if(c!=="ALL")sp.set("current",c);if(per!==PER_PAGE_CHOICES[0])sp.set("per",String(per));if(page>1)sp.set("page",String(page));return path+(sp.size?"?"+sp.toString():"");
 }
 const back=href(history,current,pg.page);
 return <div data-testid="same-name-review-page">
   <PageHeader eyebrow="Catalog" title="동일명 검토" description={`기존 검토 ${data.counts.total}개 · 기록상 원본 일치 ${data.counts.match}개 · 원본 누락 ${data.counts.missing}개`} action={<Link className="border bg-white px-4 py-2 text-sm" href="/admin/products">상품 관리 돌아가기</Link>}/>
   <p className="mb-3 text-sm text-muted">기존 검토 목록만 표시합니다. 과거 기록과 현재 저장된 원본 정보를 구분하며, 상품명만으로 같은 상품을 연결하지 않습니다. 실시간 도매처 조회는 아닙니다.</p>
   {data.importedAt&&<p className="mb-3 text-xs text-muted">검토 목록 등록: {formatSupplierCheckedAt(data.importedAt)}</p>}
   {!data.importedAt&&<SameNameReviewImport/>}
   <nav aria-label="동일명 기록 필터" className="mb-3 flex flex-wrap gap-2">
    {historyFilters.map(f=><Link key={f.value} href={href(f.value)} aria-current={history===f.value?"page":undefined} className={`border px-3 py-2 text-sm ${history===f.value?"bg-ink-deep text-white":"bg-white"}`}>{f.label} {counts[f.value]}</Link>)}
   </nav>
   <form action={path} className="mb-3 flex flex-wrap items-center gap-2">
    {history!=="ALL"&&<input type="hidden" name="history" value={history}/>}
    {pg.take!==PER_PAGE_CHOICES[0]&&<input type="hidden" name="per" value={pg.take}/>}
    <input name="q" defaultValue={q} placeholder="품번 · 원본번호 · 상품명 검색" className="border bg-white p-2 text-sm"/>
    <label className="text-sm">현재 상태 <select name="current" defaultValue={current} className="border bg-white p-2"><option value="ALL">전체</option>{Object.entries(currentLabels).map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>
    <button className="border bg-white px-3 py-2 text-sm" type="submit">검색</button>
   </form>
   <p className="mb-2 text-xs text-muted">조회 {filtered.length}개 · {pg.page}/{pg.pages}페이지</p>
   <Panel flush>{rows.length===0?<EmptyState>해당 검토 상품이 없습니다.</EmptyState>:<TableWrap minWidth={860}>
    <thead><tr><Th>검토 품번</Th><Th>현재 상품명</Th><Th>원본번호</Th><Th>과거 검토</Th><Th>현재 상태</Th><Th>관리</Th></tr></thead>
    <tbody>{rows.map(r=><tr key={r.sourceNo} className="border-b border-hairline-soft">
      <td className="px-4 py-3 text-sm">{r.sku||"품번 없음"}{r.currentSku&&r.currentSku!==r.sku&&<p className="text-xs text-amber-800">현재 {r.currentSku}</p>}</td>
      <td className="px-4 py-3 text-sm">{r.productName??"연결 상품 없음"}{r.productStatus&&<p className="text-xs text-muted">{r.productStatus==="ACTIVE"?"판매중":r.productStatus==="HIDDEN"?"숨김":r.productStatus}</p>}</td>
      <td className="px-4 py-3 text-sm">{r.sourceNo}</td>
      <td className="px-4 py-3 text-sm">{r.historical==="exact_source_and_order_link_match"?"원본 일치":"원본 누락"}</td>
      <td className="px-4 py-3 text-sm"><p className={r.state==="MATCH"?"font-semibold":"font-semibold text-amber-800"}>{currentLabels[r.state]}</p><p className="text-xs">{r.reason}</p></td>
      <td className="px-4 py-3 text-sm">{r.productId?<Link href={`/admin/products/${encodeURIComponent(r.productId)}?back=${encodeURIComponent(back)}`} className="underline">수정</Link>:<span className="text-muted">수정 불가</span>}</td>
    </tr>)}</tbody>
   </TableWrap>}</Panel>
   <nav aria-label="동일명 검토 페이지 이동" className="mt-4 flex flex-wrap items-center gap-2 text-sm">
    {pg.page>1&&<Link href={href(history,current,pg.page-1)}>‹ 이전</Link>}
    {pageWindow(pg.pages,pg.page).map(n=><Link key={n} href={href(history,current,n)} aria-current={n===pg.page?"page":undefined} className={`border px-2 py-1 ${n===pg.page?"bg-ink-deep text-white":"bg-white"}`}>{n}</Link>)}
    {pg.page<pg.pages&&<Link href={href(history,current,pg.page+1)}>다음 ›</Link>}
    {PER_PAGE_CHOICES.map(n=><Link key={n} href={href(history,current,1,n)} className="ml-2">{n}개</Link>)}
   </nav>
 </div>;
}
