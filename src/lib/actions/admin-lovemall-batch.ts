"use server";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { planVerifiedLovemallBatch } from "@/lib/import/lovemallBatchPlan";
import { loadVerifiedLovemallImage, verifiedLovemallImageUrl, MAX_BATCH_IMAGE_BYTES, type VerifiedImage } from "@/lib/import/lovemallBatchImages";
import { designateLovemall, evaluateLovemallPublication, lovemallCatalogIdentities, lovemallVerificationKey, validLovemallVerification, type LovemallVerification } from "@/lib/lovemallPublishGuard";
import { supplierAvailabilityKey } from "@/lib/adminSupplierAvailability";
import { publicDescription } from "@/lib/productDescription";
import { MISC_ROOT, makeMiscRootProof, miscRootProofKey, validMiscRootProof } from "@/lib/lovemallCategory";
const MAX_PRODUCTS=5, MAX_IMAGES=20;
const HIGH_WATER_KEY="admin:lovemall-import:sku-high-water:v1";
const HISTORICAL_HIGH_WATER=522;
type Plan=ReturnType<typeof planVerifiedLovemallBatch>;
type Ready=Extract<Plan[number],{ready:true}>;
async function snapshot(tx:Prisma.TransactionClient){
  const rows=await lovemallCatalogIdentities(tx);
  const cats=await tx.category.findMany({select:{slug:true,parentSlug:true,active:true},orderBy:{slug:"asc"}});
  const s=await tx.setting.findUnique({where:{key:HIGH_WATER_KEY}});
  if(s&&(!/^\d{1,6}$/.test(s.value)||Number(s.value)>=999999))throw Error("BAD_WATERMARK");
  return {rows,cats,floor:Math.max(HISTORICAL_HIGH_WATER,Number(s?.value??0))};
}
type Snapshot=Awaited<ReturnType<typeof snapshot>>;
function check(s:Snapshot,input:unknown,actor:string){
  if(!Array.isArray(input)||input.length<1||input.length>MAX_PRODUCTS)throw Error("BATCH_SIZE");
  const plan=planVerifiedLovemallBatch(input,s.rows,s.cats,Date.now(),s.floor);
  const ready=plan.filter((x):x is Ready=>x.ready);
  const urls=ready.flatMap(x=>[...x.input.mainImages,...x.input.detailImages]);
  if(urls.length>MAX_IMAGES||urls.some(u=>!verifiedLovemallImageUrl(u)))throw Error("IMAGE_SCOPE");
  // Full catalog identity, category map, watermark and complete input must still match at commit.
  const token=createHash("sha256").update(JSON.stringify([actor,s,plan])).digest("hex");
  return {plan,ready,urls:[...new Set(urls)],token};
}
const failure=(e:unknown)=>{
  const msg=e instanceof Error?e.message:"";
  if(msg==="STALE")return "미리보기 이후 상품/분류가 변경되었습니다. 다시 미리보기해주세요.";
  if(msg==="BATCH_SIZE")return "실제 저장은 1~5개씩 처리합니다.";
  if(msg==="IMAGE_SCOPE")return "러브몰 허용 이미지 주소와 한 번에 최대 20장을 확인해주세요.";
  if(msg.startsWith("IMAGE"))return "이미지 확인 실패. 이번 묶음의 상품·이미지·확인기록은 저장되지 않았습니다.";
  if(msg==="HOLD")return "보류 상품을 제외하고 다시 미리보기해주세요.";
  return "이번 묶음 저장 실패·롤백되었습니다. 다시 조회해주세요.";
};
export async function previewVerifiedLovemallImport(input:unknown){
  const admin=await requireAdmin();
  try{
    const s=await db.$transaction(snapshot,{isolationLevel:"Serializable",timeout:30000});
    const {plan,token,ready}=check(s,input,admin.id);
    return {plan,token,total:s.rows.length,readyCount:ready.length};
  }catch(e){return {error:failure(e)};}
}
/** An explicit admin request, no scheduling/no auto-publish. Every product, file,
 * price tier, option, source receipt, audit and import history row is inserted only
 * in a single Serializable transaction after complete byte checks. */
export async function commitVerifiedLovemallImport(input:unknown,token:string){
  const admin=await requireAdmin();
  if(typeof token!=="string"||!(/^[a-f0-9]{64}$/.test(token)))return {error:"최신 미리보기를 먼저 진행해주세요."};
  try{
    const before=await db.$transaction(snapshot,{isolationLevel:"Serializable",timeout:30000});
    const plan=check(before,input,admin.id);
    if(plan.token!==token)throw Error("STALE");
    if(plan.ready.length!==plan.plan.length)throw Error("HOLD");
    const images=new Map<string,VerifiedImage>();let bytes=0;
    // Bounded sequential reads; no file/DB writes on download failure.
    const deadline=Date.now()+45000;
    for(const url of plan.urls){if(Date.now()>deadline)throw Error("IMAGE_TIMEOUT");const im=await loadVerifiedLovemallImage(url,MAX_BATCH_IMAGE_BYTES-bytes);if(im.sourceUrl!==url||im.bytes!==im.data.length||im.bytes<=0||createHash("sha256").update(im.data).digest("hex")!==im.sha256)throw Error("IMAGE_VERIFY");images.set(url,im);bytes+=im.bytes;}
    const result=await db.$transaction(async tx=>{
      const fresh=await snapshot(tx),rechecked=check(fresh,input,admin.id);
      if(rechecked.token!==token||rechecked.ready.length!==rechecked.plan.length)throw Error("STALE");
      for(const im of images.values())await tx.storedFile.create({data:{name:im.name,mime:im.mime,access:"public",bytes:im.bytes,data:new Uint8Array(im.data),sourceUrl:im.sourceUrl}});
      const inserted:{id:string;sku:string;sourceNo:string}[]=[];
      for(const row of rechecked.ready){
        const r=row.input,url="https://0625.co.kr/product/detail.html?product_no="+r.sourceNo;
        const desc=designateLovemall("[상품 정보]\n상품명: "+r.name+"\n권장판매가: "+r.recommendedRetail+"원\n공급가: "+r.rawSupply+"원\n\n[원본] "+url+"\n[러브몰 참고가] "+r.rawSupply+"원 (매입가 — 도매가 산정용)");
        const img=(u:string)=>{const x=images.get(u);if(!x)throw Error("IMAGE_VERIFY");return x;};
        const imagePath=(u:string)=>"/uploads/"+img(u).name;
        const assets=[...r.mainImages.map((u,i)=>({kind:"MAIN",url:imagePath(u),sortOrder:i,bytes:img(u).bytes,originalSha256:img(u).sha256})),...r.detailImages.map((u,i)=>({kind:"DETAIL",url:imagePath(u),sortOrder:i,bytes:img(u).bytes,originalSha256:img(u).sha256}))];
        const product=await tx.product.create({data:{name:r.name,brand:"기타 브랜드",sku:row.sku,categorySlug:r.categorySlug,description:desc,image:imagePath(r.mainImages[0]),basePrice:r.recommendedRetail,status:"HIDDEN",publishRequestedAt:null,trackStock:false,stock:0,sourceUrl:url,sourceId:"lovemall:"+r.sourceNo,categories:{create:{categorySlug:r.categorySlug}},priceTiers:{create:{minQty:1,unitPrice:row.wholesale}},...(r.optionPolicy==="GENERAL_ONLY"?{options:{create:{name:"일반포장",unitPrice:0,stock:0,trackStock:false,sortOrder:0,active:true}}}:r.optionPolicy==="SIZE"&&row.sizePricing?{options:{create:row.sizePricing.variants.map((v,i)=>({name:v.label,unitPrice:v.unitPrice,stock:0,trackStock:false,sortOrder:i,active:true}))}}:{}),assets:{create:assets}}});
        const attestation={productId:product.id,supplierNo:r.sourceNo,checkedAt:r.checkedAt,actualName:r.name,rawSupply:r.rawSupply,recommendedRetail:r.recommendedRetail,optionPolicy:r.optionPolicy,nameReview:[]};
        const receipt:LovemallVerification=r.optionPolicy==="SIZE"
          ? {v:3,...attestation,optionPolicy:"SIZE",sizeProof:r.sizeProof,sizePricing:row.sizePricing!}
          : row.pricePolicy==="RETAIL_CAP"
          ? {v:2,...attestation,optionPolicy:r.optionPolicy,pricePolicy:"RETAIL_CAP",wholesale:row.wholesale,net:row.net,margin:row.margin}
          : {v:1,...attestation,optionPolicy:r.optionPolicy};
        if(!validLovemallVerification(receipt))throw Error("RECEIPT");
        const key=lovemallVerificationKey(product.id),value=JSON.stringify(receipt);
        const availability={v:1,productId:product.id,supplierNo:r.sourceNo,checkedAt:r.checkedAt,state:"CLEAR"};
        await tx.setting.createMany({data:[{key,value},{key:supplierAvailabilityKey(product.id),value:JSON.stringify(availability)},
          ...(r.categorySlug===MISC_ROOT?[{key:miscRootProofKey(product.id),value:makeMiscRootProof(attestation,r.sourceCategory,r.sourceUrl)}]:[])]});
        await tx.importJob.create({data:{source:"lovemall",sourceId:product.sourceId!,sourceUrl:url,status:"DONE",rawTitle:r.name,koTitle:r.name,imageCount:assets.length,productId:product.id}});
        await tx.auditLog.create({data:{actorId:admin.id,actorName:(admin.companyName||admin.email).slice(0,120),actorRole:admin.role,action:"PRODUCT_IMPORT",target:"product",targetId:product.id,summary:(r.name+" 러브몰 검수 완료 신규 숨김 등록").slice(0,300),meta:JSON.stringify({state:"HIDDEN",sku:row.sku,receipt,rightsConfirmed:true,rawSupplierSource:r.sourceUrl,sourceCategory:r.sourceCategory,margin:row.margin,net:row.net,pricePolicy:row.pricePolicy,targetWholesale:row.targetWholesale,retailEqual:row.retailEqual,paidCost:row.paidCost,wholesale:row.wholesale,assets:assets.map(a=>({kind:a.kind,bytes:a.bytes,sha256:a.originalSha256}))})}});
        inserted.push({id:product.id,sku:row.sku,sourceNo:r.sourceNo});
      }
      const high=Math.max(fresh.floor,...inserted.map(p=>Number(p.sku.slice(1))));
      await tx.setting.upsert({where:{key:HIGH_WATER_KEY},create:{key:HIGH_WATER_KEY,value:String(high)},update:{value:String(high)}});
      const after=await lovemallCatalogIdentities(tx),newIds=new Set(inserted.map(x=>x.id));
      if(after.length!==fresh.rows.length+inserted.length||JSON.stringify(after.filter(x=>!newIds.has(x.id)))!==JSON.stringify(fresh.rows))throw Error("VERIFY");
      for(const [i,row] of rechecked.ready.entries()){
        const id=inserted[i].id,r=row.input;
        const p=await tx.product.findUniqueOrThrow({where:{id},include:{options:true,priceTiers:true,categories:true,assets:true}});
        const rec=await tx.setting.findUniqueOrThrow({where:{key:lovemallVerificationKey(id)}});
        const a=await tx.setting.findUniqueOrThrow({where:{key:supplierAvailabilityKey(id)}});
        const proof=JSON.parse(rec.value);
        if(r.categorySlug===MISC_ROOT){
          const root=await tx.setting.findUniqueOrThrow({where:{key:miscRootProofKey(id)}});
          if(!validMiscRootProof(root.value,proof,p.sourceId))throw Error("VERIFY");
        }
        if((r.optionPolicy==="SIZE"?proof.v!==3:(row.pricePolicy==="RETAIL_CAP"?proof.v!==2:proof.v!==1))||!validLovemallVerification(proof)||!evaluateLovemallPublication(p,after,proof,a.value).ready||p.status!=="HIDDEN"||p.publishRequestedAt||p.stock!==0||p.trackStock||p.categorySlug!==r.categorySlug||p.categories.length!==1||p.categories[0].categorySlug!==r.categorySlug||p.assets.length!==r.mainImages.length+r.detailImages.length||publicDescription(p.description,true).includes("공급가:"))throw Error("VERIFY");
        for(const [kind,urls] of [["MAIN",r.mainImages],["DETAIL",r.detailImages]] as const){
          const assets=p.assets.filter(a=>a.kind===kind).sort((a,b)=>a.sortOrder-b.sortOrder);
          if(assets.length!==urls.length)throw Error("VERIFY");
          for(const [j,url] of urls.entries()){const im=images.get(url)!;const asset=assets[j];if(asset.url!=="/uploads/"+im.name||asset.bytes!==im.bytes||asset.originalSha256!==im.sha256||asset.sortOrder!==j)throw Error("VERIFY");}
        }
        if(p.image!=="/uploads/"+images.get(r.mainImages[0])!.name)throw Error("VERIFY");
        if(await tx.importJob.count({where:{productId:id,status:"DONE"}})!==1||await tx.auditLog.count({where:{targetId:id,action:"PRODUCT_IMPORT"}})!==1)throw Error("VERIFY");
      }
      for(const im of images.values()){
        const f=await tx.storedFile.findUniqueOrThrow({where:{name:im.name}});
        if(f.sourceUrl!==im.sourceUrl||f.bytes!==im.bytes||f.mime!==im.mime||f.access!=="public"||createHash("sha256").update(f.data).digest("hex")!==im.sha256)throw Error("VERIFY_IMAGE");
      }
      return {saved:inserted.length,inserted,total:after.length,active:after.filter(x=>x.status==="ACTIVE").length,hidden:after.filter(x=>x.status==="HIDDEN").length};
    },{isolationLevel:"Serializable",timeout:60000});
    try{revalidatePath("/admin/products");revalidatePath("/admin/import/domestic");}catch{}
    return result;
  }catch(e){return {error:failure(e)};}
}
