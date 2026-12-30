import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { ADMIN_CATALOG_MAX_ROWS } from "@/lib/catalogCapacity";
import { exactLovemallLink, lovemallCatalogIdentities, lovemallSourceClaims } from "@/lib/lovemallPublishGuard";

export const SAME_NAME_REVIEW_KEY="admin:same-name-review:v1";
export const SAME_NAME_REVIEW_ACTION="PRODUCT_SAME_NAME_REVIEW_IMPORT";
const MATCH="exact_source_and_order_link_match", MISSING="original_missing";
type Historical=typeof MATCH|typeof MISSING;
type Evidence={sourceNo:string;sku:string;status:Historical;actualOriginal:string|null;actualLinkSource:string|null;ownerDuplicateExclusion:boolean};
export type StoredRow=Evidence & {productId:string|null};
type Record={v:1;digest:string;importedAt:string;rows:StoredRow[]};
export type CurrentState="MATCH"|"MISSING"|"CHECK"|"UNRESOLVED"|"DELETED"|"EXCLUDED";
const validNo=(n:unknown):n is string=>typeof n==="string"&&/^\d{1,15}$/.test(n);
const validId=(n:unknown):n is string=>typeof n==="string"&&/^[A-Za-z0-9_-]{1,200}$/.test(n);
const validSku=(n:unknown):n is string=>typeof n==="string"&&n.length<=120&&n.trim()===n&&!/[\x00-\x1f\x7f]/.test(n);
const fields=new Set(["sourceNo","sku","status","actualOriginal","actualLinkSource","ownerDuplicateExclusion"]);
function parseEvidence(value:unknown):Evidence[]{
 if(!Array.isArray(value)||!value.length||value.length>ADMIN_CATALOG_MAX_ROWS)throw Error("검토 목록 행 수를 확인해주세요.");
 const sources=new Set<string>(),skus=new Set<string>();
 return value.map(item=>{
  const r=item as Partial<Evidence>|null;
  if(!r||typeof r!=="object"||Array.isArray(r)||Object.keys(r).some(k=>!fields.has(k))||
    !validNo(r.sourceNo)||!validSku(r.sku)||(r.status!==MATCH&&r.status!==MISSING)||
    (r.ownerDuplicateExclusion!==undefined&&typeof r.ownerDuplicateExclusion!=="boolean")||
    (r.status===MATCH?(r.actualOriginal!==r.sourceNo||r.actualLinkSource!==r.sourceNo):(r.actualOriginal!=null||r.actualLinkSource!=null)))
   throw Error("원본번호·품번·검토 기록 형식을 확인해주세요.");
  if(sources.has(r.sourceNo)||r.sku&&skus.has(r.sku))throw Error("원본번호 또는 품번이 중복된 검토 기록입니다.");
  sources.add(r.sourceNo);if(r.sku)skus.add(r.sku);
  return {sourceNo:r.sourceNo,sku:r.sku,status:r.status,actualOriginal:r.actualOriginal??null,actualLinkSource:r.actualLinkSource??null,ownerDuplicateExclusion:r.ownerDuplicateExclusion===true};
 }).sort((a,b)=>a.sourceNo.localeCompare(b.sourceNo));
}
export function parseSameNameInput(raw:unknown){
 if(typeof raw!=="string"||Buffer.byteLength(raw)>1_000_000)throw Error("검토 JSON 크기/형식을 확인해주세요.");
 let parsed:unknown;try{parsed=JSON.parse(raw);}catch{throw Error("검토 JSON 형식을 확인해주세요.");}
 // Ignore unrelated historical survey metadata; store only reviewed row fields.
 return parseEvidence(Array.isArray(parsed)?parsed:(parsed as {rows?:unknown}|null)?.rows);
}
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function parseStoredSameName(raw:string|null|undefined):Record|null{
 if(raw==null)return null;
 const data=JSON.parse(raw) as Record;
 if(data?.v!==1||typeof data.digest!=="string"||!/^[a-f0-9]{64}$/.test(data.digest)||
  typeof data.importedAt!=="string"||!Number.isFinite(Date.parse(data.importedAt))||!Array.isArray(data.rows))throw Error("저장된 검토 기록을 확인할 수 없습니다.");
 const evidence=parseEvidence(data.rows.map(({productId,...r})=>r));
 if(digest(evidence)!==data.digest)throw Error("검토 기록 무결성 오류");
 const ids=new Set<string>();
 for(const r of data.rows){
  if(r.productId!==null&&(!validId(r.productId)||r.ownerDuplicateExclusion||!r.sku||ids.has(r.productId)))throw Error("검토 상품 식별 기록 오류");
  if(r.productId)ids.add(r.productId);
 }
 return data;
}
const sign=(actor:string,rows:StoredRow[],sourceDigest:string,current:string|null)=>{
 const secret=process.env.AUTH_SECRET;
 if(!secret||secret.length<16)throw Error("검토 서명 설정 오류");
 return createHmac("sha256",secret).update(JSON.stringify(["same-name-review-v1",actor,rows,sourceDigest,current])).digest("hex");
};
export async function previewSameNameImport(tx:Prisma.TransactionClient,raw:unknown,actor:string){
 const evidence=parseSameNameInput(raw),sourceDigest=digest(evidence);
 const existing=await tx.setting.findUnique({where:{key:SAME_NAME_REVIEW_KEY}});
 if(existing){
  const stored=parseStoredSameName(existing.value)!;
  if(stored.digest!==sourceDigest)throw Error("이미 다른 검토 기록이 등록되어 있습니다. 기존 기록은 자동 교체하지 않습니다.");
  return {already:true,selected:stored.rows.length,matched:stored.rows.filter(x=>x.status===MATCH).length,missing:stored.rows.filter(x=>x.status===MISSING).length,bound:stored.rows.filter(x=>x.productId).length,excluded:stored.rows.filter(x=>x.ownerDuplicateExclusion).length,unresolved:stored.rows.filter(x=>!x.productId&&!x.ownerDuplicateExclusion).length,token:null as string|null,rows:stored.rows,sourceDigest};
 }
 const skus=evidence.filter(x=>x.sku&&!x.ownerDuplicateExclusion).map(x=>x.sku);
 const products=await tx.product.findMany({where:{sku:{in:skus}},select:{id:true,sku:true}});
 const bySku=new Map<string,string[]>();
 for(const p of products)if(p.sku){const ids=bySku.get(p.sku)??[];ids.push(p.id);bySku.set(p.sku,ids);}
 const rows=evidence.map(x=>({...x,productId:!x.ownerDuplicateExclusion&&x.sku&&bySku.get(x.sku)?.length===1?bySku.get(x.sku)![0]:null}));
 return {already:false,selected:rows.length,matched:rows.filter(x=>x.status===MATCH).length,missing:rows.filter(x=>x.status===MISSING).length,bound:rows.filter(x=>x.productId).length,excluded:rows.filter(x=>x.ownerDuplicateExclusion).length,unresolved:rows.filter(x=>!x.productId&&!x.ownerDuplicateExclusion).length,token:sign(actor,rows,sourceDigest,null),rows,sourceDigest};
}
export async function commitSameNameImport(tx:Prisma.TransactionClient,raw:unknown,token:unknown,actor:{id:string;companyName:string;email:string;role:string}){
 const p=await previewSameNameImport(tx,raw,actor.id);
 // Idempotent re-import never binds newly created/reused SKU to old evidence.
 if(p.already)return {saved:0,already:true,total:p.selected};
 if(typeof token!=="string"||!/^[a-f0-9]{64}$/.test(token)||!p.token||
   !timingSafeEqual(Buffer.from(token,"hex"),Buffer.from(p.token,"hex")))throw Error("미리보기 이후 품번 연결이 변경되었습니다. 다시 검토해주세요.");
 const record:Record={v:1,digest:p.sourceDigest,importedAt:new Date().toISOString(),rows:p.rows};
 await tx.setting.create({data:{key:SAME_NAME_REVIEW_KEY,value:JSON.stringify(record)}});
 await tx.auditLog.create({data:{actorId:actor.id,actorName:(actor.companyName||actor.email).slice(0,120),actorRole:actor.role,
   action:SAME_NAME_REVIEW_ACTION,target:"product",summary:"동일명 검토 목록 "+p.selected+"개 등록 (상품 변경 없음)",meta:JSON.stringify({digest:p.sourceDigest,total:p.selected,bound:p.bound,excluded:p.excluded,unresolved:p.unresolved})}});
 return {saved:p.selected,already:false,total:p.selected};
}
export async function loadSameNameReview(tx:Prisma.TransactionClient){
 const stored=parseStoredSameName((await tx.setting.findUnique({where:{key:SAME_NAME_REVIEW_KEY}}))?.value);
 if(!stored)return {importedAt:null,rows:[] as ReviewRow[],counts:{total:0,match:0,missing:0}};
 const ids=stored.rows.flatMap(r=>r.productId?[r.productId]:[]);
 const products=await tx.product.findMany({where:{id:{in:ids}},select:{id:true,name:true,sku:true,status:true,sourceId:true,sourceUrl:true,description:true}});
 const productMap=new Map(products.map(p=>[p.id,p]));
 // Whole catalog source claims; if capacity exceeded no false current match.
 const catalogCount=await tx.product.count();
 const complete=catalogCount<=ADMIN_CATALOG_MAX_ROWS;
 const sourceIds=new Map<string,Set<string>>();
 if(complete)for(const p of await lovemallCatalogIdentities(tx))for(const no of lovemallSourceClaims(p)){
   const set=sourceIds.get(no)??new Set<string>();set.add(p.id);sourceIds.set(no,set);
 }
 const rows:ReviewRow[]=stored.rows.map(r=>{
   const p=r.productId?productMap.get(r.productId):undefined;
   let state:CurrentState,reason:string;
   if(r.ownerDuplicateExclusion){state="EXCLUDED";reason="사용자 중복 제외 — 연결·재생성 없음";}
   else if(!r.productId){state="UNRESOLVED";reason="등록 시 정확한 품번 상품을 찾지 못함 — 자동 재연결 없음";}
   else if(!p){state="DELETED";reason="기존 연결 상품이 삭제됨 — 자동 재연결 없음";}
   else if(p.sku!==r.sku){state="CHECK";reason="연결 상품 품번 변경 확인 필요";}
   else if(!complete){state="CHECK";reason="전체 원본 중복 확인 범위 초과";}
   else {
     const claims=lovemallSourceClaims(p),link=exactLovemallLink(p);
     if(link?.productNo===r.sourceNo && claims.size===1 && claims.has(r.sourceNo) && (sourceIds.get(r.sourceNo)?.size??0)===1){
       state="MATCH";reason="현재 원본번호·관리자 주문링크 일치";
     } else if(claims.size===0 && !p.sourceId && !p.sourceUrl && !/^\s*\[원본\]/m.test(p.description)){state="MISSING";reason="현재 원본번호·주문링크 없음";}
     else {state="CHECK";reason="원본번호·주문링크 불일치 또는 중복 확인 필요";}
   }
   return {sourceNo:r.sourceNo,sku:r.sku,historical:r.status,productId:p&&!r.ownerDuplicateExclusion?p.id:null,productName:p?.name??null,currentSku:p?.sku??null,productStatus:p?.status??null,state,reason};
 });
 return {importedAt:stored.importedAt,rows,counts:{total:rows.length,match:rows.filter(x=>x.historical===MATCH).length,missing:rows.filter(x=>x.historical===MISSING).length}};
}
export type ReviewRow={sourceNo:string;sku:string;historical:Historical;productId:string|null;productName:string|null;currentSku:string|null;productStatus:string|null;state:CurrentState;reason:string};
