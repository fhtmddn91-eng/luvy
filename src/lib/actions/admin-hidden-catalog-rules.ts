"use server";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { revalidatePath } from "next/cache";
import { planHiddenCatalog, RULESET, type RuleRow } from "@/lib/hiddenCatalogRules";
import { SUPPLIER_LINK_PILOT_MARKER } from "@/lib/supplierLinkPilot";
import { ADMIN_CATALOG_MAX_ROWS as MAX_ROWS, assertCompleteCatalog } from "@/lib/catalogCapacity";
const MAX_BATCH=80;
const select={id:true,name:true,brand:true,sku:true,status:true,publishRequestedAt:true,categorySlug:true,description:true,image:true,basePrice:true,stock:true,trackStock:true,sourceUrl:true,sourceId:true,
 priceTiers:{select:{id:true,minQty:true,unitPrice:true},orderBy:{id:"asc"}},
 options:{select:{id:true,name:true,unitPrice:true,trackStock:true,stock:true,active:true},orderBy:{id:"asc"}},
 categories:{select:{categorySlug:true},orderBy:{categorySlug:"asc"}},
 assets:{select:{id:true,kind:true,url:true,translateStatus:true},orderBy:{id:"asc"}}
} satisfies Prisma.ProductSelect;
async function snapshot(tx:Prisma.TransactionClient){
 const products=await tx.product.findMany({take:MAX_ROWS+1,orderBy:{id:"asc"},select});
 assertCompleteCatalog(products);
 const rows:RuleRow[]=products.map(r=>({...r,publishRequestedAt:r.publishRequestedAt?.toISOString()??null}));
 const cats=await tx.category.findMany({select:{slug:true,parentSlug:true,active:true},orderBy:{slug:"asc"}});
 return {rows,cats};
}
const fingerprint=(s:Awaited<ReturnType<typeof snapshot>>)=>createHash("sha256").update(JSON.stringify([RULESET,s])).digest("hex");
export async function previewHiddenCatalog(){
 await requireAdmin();
 try{
  const s=await db.$transaction(snapshot,{isolationLevel:"Serializable",timeout:30000});
  const plans=planHiddenCatalog(s.rows,s.cats),hidden=plans.length;
  // Full hidden-record backup is available only to admin, including original private source information.
  return {token:fingerprint(s),plans,backup:s.rows.filter(r=>r.status==="HIDDEN"),total:s.rows.length,active:s.rows.filter(r=>r.status==="ACTIVE").length,hidden,changed:plans.filter(r=>r.changed).length,priced:plans.filter(r=>r.nextWholesale!==null).length};
 }catch{return {error:"숨김 상품 전수 조회 실패. 저장되지 않았습니다."};}
}
export async function applyHiddenCatalog(token:string,ids:string[]){
 const admin=await requireAdmin();
 if(typeof token!=="string"||!(/^[a-f0-9]{64}$/.test(token))||!Array.isArray(ids)||!ids.length||ids.length>MAX_BATCH||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=="string"||!(/^[A-Za-z0-9_-]{1,200}$/.test(id))))return {error:"최신 미리보기에서 최대 80개 숨김 상품을 선택하세요."};
 try{
  const result=await db.$transaction(async tx=>{
   const s=await snapshot(tx);
   if(fingerprint(s)!==token)throw Error("STALE");
   const plans=planHiddenCatalog(s.rows,s.cats),byId=new Map(plans.map(p=>[p.id,p])),source=new Map(s.rows.map(p=>[p.id,p]));
   const selected=ids.map(id=>byId.get(id));
   if(selected.some(p=>!p||!p.changed||p.status!=="HIDDEN"))throw Error("SCOPE");
   const activeBefore=s.rows.filter(r=>r.status!=="HIDDEN");
   let priceWrites=0;
   for(const p of selected.sort((a,b)=>a!.id.localeCompare(b!.id))){
    if(!p)throw Error("SCOPE");
    const old=source.get(p.id)!;
    const patch:Prisma.ProductUpdateManyMutationInput={brand:p.nextBrand,name:p.nextName,sku:p.nextSku,basePrice:p.nextRetail,publishRequestedAt:null};
    if(p.addLink)patch.description=old.description.trimEnd()+"\n\n"+SUPPLIER_LINK_PILOT_MARKER;
    const n=await tx.product.updateMany({where:{id:p.id,status:"HIDDEN",publishRequestedAt:old.publishRequestedAt?new Date(old.publishRequestedAt):null},data:patch});
    if(n.count!==1)throw Error("STALE");
    if(p.nextWholesale!==null){
     if(!old.priceTiers.length){await tx.priceTier.create({data:{productId:p.id,minQty:1,unitPrice:p.nextWholesale}});priceWrites++;}
     else if(old.priceTiers[0].unitPrice!==p.nextWholesale){
      const u=await tx.priceTier.updateMany({where:{id:old.priceTiers[0].id,productId:p.id,minQty:1,unitPrice:old.priceTiers[0].unitPrice},data:{unitPrice:p.nextWholesale}});
      if(u.count!==1)throw Error("STALE");priceWrites++;
     }
    }
    await tx.auditLog.create({data:{actorId:admin.id,actorName:(admin.companyName||admin.email).slice(0,120),actorRole:admin.role,action:"HIDDEN_CATALOG_RULES",target:"product",targetId:p.id,summary:(p.nextName+" 숨김 유지·11규칙 정비").slice(0,300),meta:JSON.stringify({ruleset:RULESET,before:{name:old.name,brand:old.brand,sku:old.sku,basePrice:old.basePrice,publishRequestedAt:old.publishRequestedAt,description:old.description,priceTiers:old.priceTiers},after:{name:p.nextName,brand:p.nextBrand,sku:p.nextSku,basePrice:p.nextRetail,wholesale:p.nextWholesale,sourceMarker:p.addLink,status:"HIDDEN"},holds:p.holds,previewHash:token})}});
   }
   const after=await snapshot(tx);
   if(JSON.stringify(after.rows.filter(r=>r.status!=="HIDDEN"))!==JSON.stringify(activeBefore))throw Error("ACTIVE_CHANGED");
   const afterMap=new Map(after.rows.map(r=>[r.id,r]));
   for(const p of selected){
    const prior=source.get(p!.id)!,actual=afterMap.get(p!.id);
    if(!actual||actual.status!=="HIDDEN"||actual.publishRequestedAt!==null||actual.name!==p!.nextName||actual.brand!==p!.nextBrand||actual.sku!==p!.nextSku||actual.basePrice!==p!.nextRetail||
     actual.description!==(p!.addLink?prior.description.trimEnd()+"\n\n"+SUPPLIER_LINK_PILOT_MARKER:prior.description)||actual.stock!==prior.stock||actual.trackStock!==prior.trackStock||actual.categorySlug!==prior.categorySlug||actual.image!==prior.image||actual.sourceUrl!==prior.sourceUrl||actual.sourceId!==prior.sourceId||
     JSON.stringify(actual.categories)!==JSON.stringify(prior.categories)||JSON.stringify(actual.assets)!==JSON.stringify(prior.assets)||JSON.stringify(actual.options)!==JSON.stringify(prior.options)||
     p!.nextWholesale!==null&&(actual.priceTiers.length!==1||actual.priceTiers[0].minQty!==1||actual.priceTiers[0].unitPrice!==p!.nextWholesale)||
     p!.nextWholesale===null&&JSON.stringify(actual.priceTiers)!==JSON.stringify(prior.priceTiers))throw Error("VERIFY_FAILED");
   }
   return {saved:ids.length,priceWrites,hidden:after.rows.filter(r=>r.status==="HIDDEN").length,active:after.rows.filter(r=>r.status==="ACTIVE").length};
  },{isolationLevel:"Serializable",timeout:60000});
  try{revalidatePath("/","layout");}catch{}
  return result;
 }catch(e){return {error:(e as Error)?.message==="STALE"?"미리보기와 실제 상품이 달라졌습니다. 다시 조회해주세요.":"이번 숨김 상품 묶음 저장 실패·롤백되었습니다. 재조회해주세요."};}
}
