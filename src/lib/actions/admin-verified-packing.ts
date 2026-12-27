"use server";
import {createHash} from "node:crypto";
import {db} from "@/lib/db";
import {requireAdmin} from "@/lib/auth";
import {pilotSupplierLink} from "@/lib/supplierLinkPilot";
import {revalidatePath} from "next/cache";
import type {Prisma} from "@prisma/client";
type Input={id:string;sourceNo:string};
const MAX=80, PACK=["일반포장","매장용포장"] as const;
const inputOk=(x:Input[])=>Array.isArray(x)&&x.length>0&&x.length<=MAX&&new Set(x.map(r=>r.id)).size===x.length&&new Set(x.map(r=>r.sourceNo)).size===x.length&&x.every(r=>r&&typeof r.id==="string"&&/^[A-Za-z0-9_-]{1,200}$/.test(r.id)&&typeof r.sourceNo==="string"&&/^\d{1,15}$/.test(r.sourceNo)&&Object.keys(r).length===2);
async function read(tx:Prisma.TransactionClient,inputs:Input[]){
 const all=await tx.product.findMany({where:{id:{in:inputs.map(r=>r.id)}},include:{options:{orderBy:{sortOrder:"asc"}},priceTiers:{orderBy:{id:"asc"}},categories:{orderBy:{categorySlug:"asc"}},assets:{select:{id:true,kind:true,url:true,translateStatus:true},orderBy:{id:"asc"}}},orderBy:{id:"asc"}});
 const map=new Map(all.map(p=>[p.id,p]));
 const rows=inputs.map(r=>{
  const p=map.get(r.id);if(!p)return {...r,name:"",sku:null,status:"",state:"상품 없음",before:[],eligible:false};
  const link=pilotSupplierLink(p), source=link?.productNo===r.sourceNo;
  const existing=p.options.map(o=>({id:o.id,name:o.name,unitPrice:o.unitPrice,stock:o.stock,trackStock:o.trackStock,sortOrder:o.sortOrder,active:o.active}));
  const identical=existing.length===2&&existing.every((o,i)=>o.name===PACK[i]&&o.unitPrice===0&&o.stock===0&&!o.trackStock&&o.active);
  let state="검증된 포장 옵션 추가";
  if(p.status!=="HIDDEN"||p.publishRequestedAt)state="숨김·판매 요청 없음 조건 불충족";
  else if(!source)state="도매처 상품번호 불일치";
  else if(!p.sku||p.basePrice<=0||!p.priceTiers.some(t=>t.minQty===1&&t.unitPrice>0))state="품번/가격 검수 필요";
  else if(identical)state="이미 동일";
  else if(existing.length)state="기존 옵션 별도 검토";
  return {...r,name:p.name,sku:p.sku,status:p.status,before:existing,state,eligible:state==="검증된 포장 옵션 추가"};
 });
 const hash=createHash("sha256").update(JSON.stringify({inputs,all,rows})).digest("hex");
 return {all,rows,token:hash};
}
export async function previewVerifiedPacking(inputs:Input[]){
 await requireAdmin();if(!inputOk(inputs))return {error:"중복 없는 상품 ID와 검수한 도매처 상품번호를 1~80개 입력하세요."};
 try{const x=await db.$transaction(tx=>read(tx,inputs),{isolationLevel:"Serializable",timeout:30000});return {rows:x.rows,token:x.token,count:x.rows.filter(r=>r.eligible).length};}catch{return {error:"옵션 미리보기 실패. 기존 상품을 수정하지 않았습니다."};}
}
export async function applyVerifiedPacking(inputs:Input[],token:string){
 const admin=await requireAdmin();if(!inputOk(inputs)||typeof token!=="string"||!/^[a-f0-9]{64}$/.test(token))return {error:"유효한 최신 미리보기 먼저 진행해주세요."};
 try{const result=await db.$transaction(async tx=>{
  const x=await read(tx,inputs);if(x.token!==token)throw Error("STALE");
  const planned=x.rows.filter(r=>r.eligible),saved=planned.map(r=>r.id);
  if(planned.length){
   const result=await tx.productOption.createMany({data:planned.flatMap(r=>PACK.map((name,sortOrder)=>({productId:r.id,name,unitPrice:0,stock:0,trackStock:false,sortOrder,active:true})))});
   if(result.count!==planned.length*2)throw Error("COUNT");
   await tx.auditLog.createMany({data:planned.map(r=>({actorId:admin.id,actorName:(admin.companyName||admin.email).slice(0,120),actorRole:admin.role,action:"VERIFIED_PACKING_OPTIONS_ONLY",target:"product",targetId:r.id,summary:(r.name+" 검증된 무추가금 포장 옵션 2개 추가").slice(0,300),meta:JSON.stringify({sourceNo:r.sourceNo,before:[],after:PACK.map(name=>({name,unitPrice:0,stock:0,trackStock:false})),previewHash:token,status:"HIDDEN"})}))});
  }
  const after=await read(tx,inputs);
  const strip=(r:typeof x.all[number])=>{const {options:_,...other}=r;return other;};
  if(JSON.stringify(x.all.map(strip))!==JSON.stringify(after.all.map(strip)))throw Error("OTHER_FIELDS_CHANGED");
  for(const p of x.all){const cur=after.all.find(r=>r.id===p.id);if(!cur)throw Error("MISSING");
   if(saved.includes(p.id)){if(cur.options.length!==2||cur.options.some((o,i)=>o.name!==PACK[i]||o.unitPrice!==0||o.stock!==0||o.trackStock||!o.active||o.sortOrder!==i))throw Error("VERIFY");}
   else if(JSON.stringify(cur.options)!==JSON.stringify(p.options))throw Error("UNRELATED_OPTIONS_CHANGED");
  }
  return {saved:planned.length,held:x.rows.length-planned.length,options:planned.length*2};
 },{isolationLevel:"Serializable",timeout:60000});
 try{revalidatePath("/","layout");}catch{}
 return result;
 }catch(e){return {error:(e as Error)?.message==="STALE"?"미리보기 이후 데이터가 달라졌습니다. 다시 조회하세요.":"포장 옵션 저장에 실패했습니다. 전체 묶음 롤백되었습니다."};}
}
