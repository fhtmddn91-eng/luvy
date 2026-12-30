import "server-only";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { ADMIN_CATALOG_MAX_ROWS } from "@/lib/catalogCapacity";
import { hiddenReviewSnapshot } from "@/lib/adminHiddenReview";
import { PRODUCT_LIST_FILTERS, productListWhere, type ProductListStatus } from "@/lib/adminProductList";

export const BULK_PUBLISH_BATCH_SIZE = 50;
export const BULK_PUBLISH_ACTION = "PRODUCT_BULK_PUBLISH";
export const BULK_HIDE_ACTION = "PRODUCT_BULK_HIDE";
export type BulkTarget = "ACTIVE" | "HIDDEN";
type Entry = { id: string; fingerprint: string };
export type Selection = { q: string; status: ProductListStatus; mode: "ids" | "all"; target: BulkTarget; ids?: string[] };
type Proof = { v: 2; actor: string; target: BulkTarget; nonce: string; expires: number; entries: Entry[] };
export type Excluded = { id: string; name: string; sku: string | null; reasons: string[] };
export type BatchResult = { target: BulkTarget; published: string[]; excluded: { id: string; reasons: string[] }[] };
const validId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(v);
export function parseBulkSelection(input: unknown): Selection {
  const r = input as Selection | null;
  if (!r || typeof r.q !== "string" || r.q.length > 300 || !PRODUCT_LIST_FILTERS.some(f => f.value === r.status) ||
      (r.mode !== "ids" && r.mode !== "all") || (r.target !== "ACTIVE" && r.target !== "HIDDEN")) throw Error("선택 조건을 다시 확인해주세요.");
  if (r.mode === "all") {
    if (r.ids !== undefined) throw Error("전체 선택과 개별 선택을 구분해주세요.");
    return { q: r.q.trim(), status: r.status, target: r.target, mode: "all" };
  }
  if (!Array.isArray(r.ids) || !r.ids.length || r.ids.length > ADMIN_CATALOG_MAX_ROWS ||
      !r.ids.every(validId) || new Set(r.ids).size !== r.ids.length) throw Error("선택 상품을 다시 확인해주세요.");
  return { q: r.q.trim(), status: r.status, target: r.target, mode: "ids", ids: r.ids };
}
function secret() {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 16) throw Error("판매 검수 서명 설정이 없습니다.");
  return s;
}
function sign(data: string) { return createHmac("sha256", secret()).update("luvy-bulk-status-v2:" + data).digest("hex"); }
function encode(p: Proof) {
  const b = Buffer.from(JSON.stringify(p)).toString("base64url");
  return b + "." + sign(b);
}
export function decode(token: unknown, actor: string): Proof {
  if (typeof token !== "string" || token.length > 30000) throw Error("검수 기록이 잘못되었습니다.");
  const [b, mac, extra] = token.split(".");
  if (!b || !mac || extra !== undefined || !/^[a-f0-9]{64}$/.test(mac) ||
      !timingSafeEqual(Buffer.from(mac, "hex"), Buffer.from(sign(b), "hex"))) throw Error("검수 기록이 잘못되었습니다.");
  const p = JSON.parse(Buffer.from(b,"base64url").toString()) as Proof;
  if (p.v !== 2 || (p.target !== "ACTIVE" && p.target !== "HIDDEN") || p.actor !== actor || !validId(p.nonce) || !Number.isSafeInteger(p.expires) ||
      !Array.isArray(p.entries) || !p.entries.length || p.entries.length > BULK_PUBLISH_BATCH_SIZE ||
      !p.entries.every(e => validId(e.id) && /^[a-f0-9]{64}$/.test(e.fingerprint)) ||
      new Set(p.entries.map(e=>e.id)).size !== p.entries.length) throw Error("검수 기록이 잘못되었습니다.");
  return p;
}

async function hideSnapshot(tx: Prisma.TransactionClient, ids: string[]) {
  const rows=await tx.product.findMany({where:{id:{in:ids}},include:{
    priceTiers:{orderBy:{id:"asc"}},options:{orderBy:{id:"asc"}},
    categories:{orderBy:{categorySlug:"asc"}},
    assets:{select:{id:true,kind:true,url:true,bytes:true,sortOrder:true,translateStatus:true,originalSha256:true},orderBy:{id:"asc"}},
  }});
  return new Map(rows.map(p=>[p.id,{
    ready:p.status==="ACTIVE"&&p.publishRequestedAt===null,
    reasons:p.status==="HIDDEN"?["이미 숨김"]:p.status!=="ACTIVE"?["판매중 상품 아님"]:p.publishRequestedAt?["기존 판매 요청 상태 확인 필요"]:[],
    fingerprint:createHash("sha256").update(JSON.stringify(p)).digest("hex"),
  }]));
}

export async function createBulkPreview(tx: Prisma.TransactionClient, raw: unknown, actor: string, now: number) {
  const selection = parseBulkSelection(raw);
  const cats = await tx.category.findMany({ orderBy:{slug:"asc"} });
  const hidden = await hiddenReviewSnapshot(tx, selection.q, cats, now);
  if(hidden.capacityBlocked) throw Error("전체 중복 검수 한도를 초과했습니다.");
  const rows = await tx.product.findMany({
    where: { AND: [productListWhere(selection.q,selection.status,hidden.verifiedIds,hidden.restockedIds),
      ...(selection.mode==="ids"?[{id:{in:selection.ids}}]:[])] },
    select:{id:true,name:true,sku:true,status:true},orderBy:{id:"asc"},take:ADMIN_CATALOG_MAX_ROWS+1,
  });
  if(rows.length>ADMIN_CATALOG_MAX_ROWS || (selection.mode==="ids" && rows.length!==selection.ids!.length))
    throw Error("선택 상품 또는 검색 조건이 변경되었습니다. 목록을 새로고침해주세요.");
  const hide=selection.target==="HIDDEN"?await hideSnapshot(tx,rows.map(r=>r.id)):null;
  const eligible: {id:string;name:string;sku:string|null}[] = [], excluded: Excluded[] = [];
  const entries:Entry[]=[];
  for(const row of rows){
    const r=selection.target==="ACTIVE"?hidden.reviews.get(row.id):hide?.get(row.id);
    if(row.status===(selection.target==="ACTIVE"?"HIDDEN":"ACTIVE") && r?.ready && r.fingerprint){
      eligible.push({id:row.id,name:row.name,sku:row.sku});entries.push({id:row.id,fingerprint:r.fingerprint});
    } else excluded.push({id:row.id,name:row.name,sku:row.sku,reasons:row.status===selection.target?[selection.target==="ACTIVE"?"이미 판매중":"이미 숨김"]:r?.reasons??["전환 대상 상품 아님"]});
  }
  const expires=now+15*60*1000, batches:{token:string;count:number}[]=[];
  for(let i=0;i<entries.length;i+=BULK_PUBLISH_BATCH_SIZE){
    const batch=entries.slice(i,i+BULK_PUBLISH_BATCH_SIZE);
    batches.push({token:encode({v:2,actor,target:selection.target,nonce:randomUUID(),expires,entries:batch}),count:batch.length});
  }
  return {target:selection.target,selected:rows.length,eligible,excluded,batches,expires};
}
export async function applyBulkBatch(tx: Prisma.TransactionClient, token: unknown, actor: {id:string;companyName:string;email:string;role:string}, now: number): Promise<BatchResult> {
  const p=decode(token,actor.id), auditId="bulk-status-"+p.nonce;
  const action=p.target==="ACTIVE"?BULK_PUBLISH_ACTION:BULK_HIDE_ACTION;
  // A lost response can be retried safely; never reactivate a product later hidden by an operator.
  const old=await tx.auditLog.findUnique({where:{id:auditId}});
  if(old){
    if(old.actorId!==actor.id||old.action!==action)throw Error("검수 기록 충돌");
    return JSON.parse(old.meta) as BatchResult;
  }
  if(now>=p.expires) throw Error("검수 미리보기 시간이 지났습니다. 다시 확인해주세요.");
  const ids=p.entries.map(e=>e.id);
  const reviews=p.target==="ACTIVE"
    ? (await hiddenReviewSnapshot(tx,"",await tx.category.findMany({orderBy:{slug:"asc"}}),now,ids)).reviews
    : await hideSnapshot(tx,ids);
  const result:BatchResult={target:p.target,published:[],excluded:[]};
  for(const e of p.entries){
    const r=reviews.get(e.id);
    if(!r?.ready||!r.fingerprint||r.fingerprint!==e.fingerprint){
      result.excluded.push({id:e.id,reasons:r?.ready?["미리보기 이후 상품·검수기록 변경"]:r?.reasons??["상품 상태 변경 또는 검수 범위 초과"]});
      continue;
    }
    // Serializable transaction rechecks the complete duplicate universe, source receipt,
    // category/asset and option/price data before updating only status.
    const changed=await tx.product.updateMany({where:{id:e.id,status:p.target==="ACTIVE"?"HIDDEN":"ACTIVE",publishRequestedAt:null},data:{status:p.target}});
    if(changed.count!==1) throw Error("상품 상태가 변경되었습니다.");
    result.published.push(e.id);
  }
  await tx.auditLog.create({data:{id:auditId,actorId:actor.id,actorName:(actor.companyName||actor.email).slice(0,120),actorRole:actor.role,
    action,target:"product",summary:(p.target==="ACTIVE"?"일괄 판매 전환 ":"일괄 숨김 전환 ")+result.published.length+"개 / 제외 "+result.excluded.length+"개",meta:JSON.stringify(result)}});
  return result;
}
