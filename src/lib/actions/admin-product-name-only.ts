"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { detailProductName, IMPORTED_GENERIC_NAME, isCorrectedName } from "@/lib/productNameCorrection";
import type { Prisma } from "@prisma/client";

export type NameBatchRow = { productId: string; expectedOldName: string; newName: string };
export type NamePreview = NameBatchRow & { detailHash: string };
export type NameBatchResult = { error: string } | { previews: NamePreview[] } | { savedCount: number };
const MAX_BATCH = 30;

const validId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(value);
const validRow = (row: NameBatchRow): boolean =>
  !!row && typeof row === "object" && validId(row.productId) &&
  row.expectedOldName === IMPORTED_GENERIC_NAME && isCorrectedName(row.newName);
const validRows = (rows: NameBatchRow[]): boolean =>
  Array.isArray(rows) && rows.length > 0 && rows.length <= MAX_BATCH &&
  rows.every(row => validRow(row) &&
    Object.keys(row).length === 3 && Object.keys(row).every(k=>["productId","expectedOldName","newName"].includes(k))) &&
  new Set(rows.map(row => row.productId)).size === rows.length;
const validPreviews = (previews: NamePreview[]): boolean =>
  Array.isArray(previews) && previews.length > 0 && previews.length <= MAX_BATCH &&
  previews.every(row => validRow(row) && typeof row.detailHash === "string" && /^[a-f0-9]{64}$/.test(row.detailHash) &&
    Object.keys(row).length === 4 && Object.keys(row).every(k=>["productId","expectedOldName","newName","detailHash"].includes(k))) &&
  new Set(previews.map(row=>row.productId)).size === previews.length;

async function readPlan(tx: Prisma.TransactionClient,row: NameBatchRow) {
  const p = await tx.product.findUnique({
    where: { id: row.productId },
    select: { name: true, description: true, status: true, basePrice: true, publishRequestedAt: true },
  });
  if (!p) throw Error("NAME_PRODUCT_NOT_FOUND");
  if (p.status !== "HIDDEN" || p.basePrice !== 0 || p.publishRequestedAt !== null)
    throw Error("NAME_NOT_ELIGIBLE");
  if (p.name !== row.expectedOldName || p.name !== IMPORTED_GENERIC_NAME)
    throw Error("NAME_CHANGED");
  const derived = detailProductName(p.description);
  if (derived === null) throw Error("NAME_DETAIL_MISSING_OR_AMBIGUOUS");
  if (derived !== row.newName) throw Error("NAME_DETAIL_MISMATCH");
  const preview: NamePreview = { productId:row.productId, expectedOldName:p.name, newName:derived,
    detailHash:createHash("sha256").update(p.description,"utf8").digest("hex") };
  return { preview, description:p.description };
}

function reason(err:unknown):string {
  const code=err instanceof Error ? err.message : "";
  if(code==="NAME_PRODUCT_NOT_FOUND")return "상품을 찾을 수 없습니다.";
  if(code==="NAME_NOT_ELIGIBLE")return "숨김·권장 판매가 0원·판매 전환 요청 없음 상품만 변경할 수 있습니다.";
  if(code==="NAME_DETAIL_MISSING_OR_AMBIGUOUS")return "상세의 상품명: 항목이 없거나 서로 다릅니다. 직접 확인해주세요.";
  if(code==="NAME_DETAIL_MISMATCH")return "상세의 상품명: 항목과 제안한 새 상품명이 다릅니다.";
  if (code==="NAME_CHANGED" || (err as {code?:string}|null)?.code==="P2034")
    return "상품명 또는 상세 내용이 변경됐습니다. 최신 내용을 확인하고 미리보기를 다시 진행해주세요.";
  return "상품명 변경에 실패했습니다. 저장되지 않았습니다.";
}
class BatchRowError extends Error {
  constructor(readonly productId:string,readonly original:unknown){super("NAME_BATCH_ROW_ERROR");}
}
function failed(err:unknown):NameBatchResult {
  if(err instanceof BatchRowError)return {error:`상품 ${err.productId}: ${reason(err.original)} 이번 묶음 전체가 저장되지 않았습니다.`};
  return {error:reason(err)};
}

export async function previewProductNames(rows:NameBatchRow[]):Promise<NameBatchResult> {
  await requireAdmin();
  if(!validRows(rows))return {error:"일괄 대상은 1~30개 고유 상품 ID, 지정된 기존 공통 제목, 새 상품명입니다. 중복 ID나 다른 입력 필드는 허용되지 않습니다."};
  try{
    const previews=await db.$transaction(async tx=>{
      const result:NamePreview[]=[];
      for(const row of rows){
        try { result.push((await readPlan(tx,row)).preview); }
        catch(err){ throw new BatchRowError(row.productId,err); }
      }
      return result;
    },{isolationLevel:"Serializable",timeout:20_000});
    return {previews};
  }catch(err){return failed(err);}
}

async function applyOne(tx:Prisma.TransactionClient,row:NamePreview,admin:Awaited<ReturnType<typeof requireAdmin>>){
  const {preview:current,description}=await readPlan(tx,row);
  if(current.detailHash!==row.detailHash)throw Error("NAME_CHANGED");
  // Explicitly write only Product.name; condition protects exact source detail,
  // generic baseline, and current hidden/unpriced/no-publish state.
  const result=await tx.product.updateMany({
    where:{id:current.productId,name:current.expectedOldName,description,status:"HIDDEN",basePrice:0,publishRequestedAt:null},
    data:{name:current.newName},
  });
  if(result.count!==1)throw Error("NAME_CHANGED");
  await tx.auditLog.create({data:{
    actorId:admin.id,actorName:(admin.companyName||admin.email).slice(0,120),
    actorRole:admin.role,action:"PRODUCT_NAME_ONLY",target:"product",targetId:current.productId,
    summary:`상품명 수정: ${current.expectedOldName} → ${current.newName}`.slice(0,300),
    meta:JSON.stringify(current),
  }});
}

export async function applyProductNames(previews:NamePreview[]):Promise<NameBatchResult>{
  const admin=await requireAdmin();
  if(!validPreviews(previews))return {error:"1~30개 검토된 미리보기 항목을 다시 확인해주세요. 중복 ID나 다른 입력 필드는 허용되지 않습니다."};
  try{
    await db.$transaction(async tx=>{
      for(const row of [...previews].sort((a,b)=>a.productId.localeCompare(b.productId))){
        try { await applyOne(tx,row,admin); } catch(err){ throw new BatchRowError(row.productId,err); }
      }
    },{isolationLevel:"Serializable",timeout:20_000});
  }catch(err){return failed(err);}
  try{revalidatePath("/","layout");}catch{/* commit already succeeded */}
  return {savedCount:previews.length};
}
