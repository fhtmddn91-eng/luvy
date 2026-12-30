import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { ADMIN_CATALOG_MAX_ROWS } from "@/lib/catalogCapacity";
import { hiddenReviewSnapshot } from "@/lib/adminHiddenReview";
import { PRODUCT_LIST_FILTERS, productListWhere, type ProductListStatus } from "@/lib/adminProductList";

export const BULK_PUBLISH_BATCH_SIZE = 50;
export const BULK_PUBLISH_ACTION = "PRODUCT_BULK_PUBLISH";
type Entry = { id: string; fingerprint: string };
export type Selection = { q: string; status: ProductListStatus; mode: "ids" | "all"; ids?: string[] };
type Proof = { v: 1; actor: string; nonce: string; expires: number; entries: Entry[] };
export type Excluded = { id: string; name: string; sku: string | null; reasons: string[] };
export type BatchResult = { published: string[]; excluded: { id: string; reasons: string[] }[] };
const validId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(v);
export function parseBulkSelection(input: unknown): Selection {
  const r = input as Selection | null;
  if (!r || typeof r.q !== "string" || r.q.length > 300 || !PRODUCT_LIST_FILTERS.some(f => f.value === r.status) ||
      (r.mode !== "ids" && r.mode !== "all")) throw Error("선택 조건을 다시 확인해주세요.");
  if (r.mode === "all") {
    if (r.ids !== undefined) throw Error("전체 선택과 개별 선택을 구분해주세요.");
    return { q: r.q.trim(), status: r.status, mode: "all" };
  }
  if (!Array.isArray(r.ids) || !r.ids.length || r.ids.length > ADMIN_CATALOG_MAX_ROWS ||
      !r.ids.every(validId) || new Set(r.ids).size !== r.ids.length) throw Error("선택 상품을 다시 확인해주세요.");
  return { q: r.q.trim(), status: r.status, mode: "ids", ids: r.ids };
}
function secret() {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 16) throw Error("판매 검수 서명 설정이 없습니다.");
  return s;
}
function sign(data: string) { return createHmac("sha256", secret()).update("luvy-bulk-publish-v1:" + data).digest("hex"); }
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
  if (p.v !== 1 || p.actor !== actor || !validId(p.nonce) || !Number.isSafeInteger(p.expires) ||
      !Array.isArray(p.entries) || !p.entries.length || p.entries.length > BULK_PUBLISH_BATCH_SIZE ||
      !p.entries.every(e => validId(e.id) && /^[a-f0-9]{64}$/.test(e.fingerprint)) ||
      new Set(p.entries.map(e=>e.id)).size !== p.entries.length) throw Error("검수 기록이 잘못되었습니다.");
  return p;
}
export async function createBulkPreview(tx: Prisma.TransactionClient, raw: unknown, actor: string, now: number) {
  const selection = parseBulkSelection(raw);
  const cats = await tx.category.findMany({ orderBy:{slug:"asc"} });
  const hidden = await hiddenReviewSnapshot(tx, selection.q, cats, now);
  if(hidden.capacityBlocked) throw Error("전체 중복 검수 한도를 초과했습니다.");
  const rows = await tx.product.findMany({
    where: { AND: [productListWhere(selection.q,selection.status,hidden.verifiedIds),
      ...(selection.mode==="ids"?[{id:{in:selection.ids}}]:[])] },
    select:{id:true,name:true,sku:true,status:true},orderBy:{id:"asc"},take:ADMIN_CATALOG_MAX_ROWS+1,
  });
  if(rows.length>ADMIN_CATALOG_MAX_ROWS || (selection.mode==="ids" && rows.length!==selection.ids!.length))
    throw Error("선택 상품 또는 검색 조건이 변경되었습니다. 목록을 새로고침해주세요.");
  const eligible: {id:string;name:string;sku:string|null}[] = [], excluded: Excluded[] = [];
  const entries:Entry[]=[];
  for(const row of rows){
    const r=hidden.reviews.get(row.id);
    if(row.status==="HIDDEN" && r?.ready && r.fingerprint){
      eligible.push({id:row.id,name:row.name,sku:row.sku});entries.push({id:row.id,fingerprint:r.fingerprint});
    } else excluded.push({id:row.id,name:row.name,sku:row.sku,reasons:row.status==="ACTIVE"?["이미 판매중"]:r?.reasons??["검수 대상 숨김 상품 아님"]});
  }
  const expires=now+15*60*1000, batches:{token:string;count:number}[]=[];
  for(let i=0;i<entries.length;i+=BULK_PUBLISH_BATCH_SIZE){
    const batch=entries.slice(i,i+BULK_PUBLISH_BATCH_SIZE);
    batches.push({token:encode({v:1,actor,nonce:randomUUID(),expires,entries:batch}),count:batch.length});
  }
  return {selected:rows.length,eligible,excluded,batches,expires};
}
export async function applyBulkBatch(tx: Prisma.TransactionClient, token: unknown, actor: {id:string;companyName:string;email:string;role:string}, now: number): Promise<BatchResult> {
  const p=decode(token,actor.id), auditId="bulk-publish-"+p.nonce;
  // A lost response can be retried safely; never reactivate a product later hidden by an operator.
  const old=await tx.auditLog.findUnique({where:{id:auditId}});
  if(old){
    if(old.actorId!==actor.id||old.action!==BULK_PUBLISH_ACTION)throw Error("검수 기록 충돌");
    return JSON.parse(old.meta) as BatchResult;
  }
  if(now>=p.expires) throw Error("검수 미리보기 시간이 지났습니다. 다시 확인해주세요.");
  const ids=p.entries.map(e=>e.id);
  const cats=await tx.category.findMany({orderBy:{slug:"asc"}});
  const hidden=await hiddenReviewSnapshot(tx,"",cats,now,ids);
  const result:BatchResult={published:[],excluded:[]};
  for(const e of p.entries){
    const r=hidden.reviews.get(e.id);
    if(!r?.ready||!r.fingerprint||r.fingerprint!==e.fingerprint){
      result.excluded.push({id:e.id,reasons:r?.ready?["미리보기 이후 상품·검수기록 변경"]:r?.reasons??["상품 상태 변경 또는 검수 범위 초과"]});
      continue;
    }
    // Serializable transaction rechecks the complete duplicate universe, source receipt,
    // category/asset and option/price data before updating only status.
    const changed=await tx.product.updateMany({where:{id:e.id,status:"HIDDEN",publishRequestedAt:null},data:{status:"ACTIVE"}});
    if(changed.count!==1) throw Error("상품 상태가 변경되었습니다.");
    result.published.push(e.id);
  }
  await tx.auditLog.create({data:{id:auditId,actorId:actor.id,actorName:(actor.companyName||actor.email).slice(0,120),actorRole:actor.role,
    action:BULK_PUBLISH_ACTION,target:"product",summary:"일괄 판매 전환 "+result.published.length+"개 / 제외 "+result.excluded.length+"개",meta:JSON.stringify(result)}});
  return result;
}
