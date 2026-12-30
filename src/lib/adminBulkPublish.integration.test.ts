import {beforeAll,afterAll,describe,it,expect,vi} from "vitest";
import {PrismaClient} from "@prisma/client";
import {createBulkPreview,applyBulkBatch,decode,parseBulkSelection} from "./adminBulkPublish";
import {suggestedWholesale} from "./hiddenCatalogRules";
import {designateLovemall,lovemallVerificationKey} from "./lovemallPublishGuard";
import {supplierAvailabilityKey} from "./adminSupplierAvailability";
vi.mock("@/lib/db",()=>({db:{}}));
const url=process.env.BULK_PUBLISH_QA_URL;
const allowed=url==="postgresql://guard_qa@127.0.0.1:55498/postgres?schema=bulk_publish_qa";
const db=allowed?new PrismaClient({datasourceUrl:url}):null!;
const actor={id:"qa-actor",companyName:"QA",email:"qa@example.invalid",role:"ADMIN"};
const now=Date.now(), checked=new Date(now-60000).toISOString();
const supply=2345,retail=9900,wholesale=suggestedWholesale(Math.ceil(supply*1.1))!.sale;
const id=(n:number)=>"qa-bulk-"+String(n).padStart(4,"0");
const source=(n:number)=>"https://0625.co.kr/product/detail.html?product_no="+(980000+n);
const name=(n:number)=>"QA Neutral "+n;
const preview=(input:unknown,at=Date.now())=>db.$transaction(t=>createBulkPreview(t,input,actor.id,at),{isolationLevel:"RepeatableRead",timeout:30000});
const apply=(token:string,at=Date.now())=>db.$transaction(t=>applyBulkBatch(t,token,actor,at),{isolationLevel:"Serializable",timeout:30000});
const all=(status="ALL",q="",target:"ACTIVE"|"HIDDEN"="ACTIVE")=>({q,status,mode:"all",target});
const selected=(ids:string[],target:"ACTIVE"|"HIDDEN"="ACTIVE")=>({q:"",status:"ALL",mode:"ids",ids,target});
const entry={name:"일반포장",unitPrice:0,stock:0,trackStock:false,sortOrder:0,active:true};
describe("bulk selection validation",()=>{
 it("fails closed on invalid filter/IDs or ambiguous selection",()=>{
 for(const v of [null,{}, {q:"",mode:"all",status:"UNKNOWN"}, {q:"",mode:"all",status:"ALL"}, {...all(),target:"DELETE"},{...selected([id(1),id(1)])},{...all(),ids:[id(1)]},{...selected([])}])expect(()=>parseBulkSelection(v)).toThrow();
 expect(parseBulkSelection(all())).toEqual(all());
 });
});
describe.skipIf(!allowed)("actual isolated PostgreSQL bulk publish",()=>{
 beforeAll(async()=>{
  expect(await db.product.count()).toBe(0);
  await db.category.createMany({data:[{slug:"qa-parent",name:"QA Parent"},{slug:"qa-leaf",name:"QA Leaf",parentSlug:"qa-parent"}]});
  const numbers=Array.from({length:1226},(_,i)=>i+1);
  await db.product.createMany({data:numbers.map(n=>({id:id(n),name:name(n),sku:"QA"+n,brand:"기타 브랜드",categorySlug:n===1223?"qa-parent":"qa-leaf",status:n===1226?"ACTIVE":"HIDDEN",basePrice:retail,image:"/qa.png",
    description:designateLovemall("상품명: "+name(n)+"\n권장판매가: "+retail+"원\n공급가: "+supply+"원\n[원본] "+source(n)+"\n[러브몰 참고가] "+supply+"원 (매입가)"),
    sourceId:"lovemall:"+(980000+n),sourceUrl:source(n),stock:0,trackStock:false}))});
  await db.productCategory.createMany({data:numbers.map(n=>({productId:id(n),categorySlug:n===1223?"qa-parent":"qa-leaf"}))});
  await db.priceTier.createMany({data:numbers.map(n=>({productId:id(n),minQty:1,unitPrice:wholesale+(n===1224?100:0)}))});
  await db.productAsset.createMany({data:numbers.flatMap(n=>[{productId:id(n),kind:"MAIN",url:"/qa.png"},{productId:id(n),kind:"DETAIL",url:"/qa-detail.png"}])});
  await db.productOption.createMany({data:numbers.filter(n=>n%2===0).map(n=>({productId:id(n),...entry}))});
  await db.setting.createMany({data:numbers.filter(n=>n!==1219).flatMap(n=>[
   {key:lovemallVerificationKey(id(n)),value:JSON.stringify({v:1,productId:id(n),supplierNo:String(980000+n),checkedAt:n===1221?new Date(now-25*3600e3).toISOString():checked,actualName:name(n),rawSupply:supply,recommendedRetail:retail,optionPolicy:n%2===0?"GENERAL_ONLY":"NONE",nameReview:[]})},
   {key:supplierAvailabilityKey(id(n)),value:JSON.stringify(n===1||n===1223?
    {v:2,productId:id(n),supplierNo:String(980000+n),checkedAt:checked,state:"CLEAR",priorSoldOutAt:new Date(now-48*3600e3).toISOString(),restockedAt:new Date(now-3600e3).toISOString()}:
    {v:1,productId:id(n),supplierNo:String(980000+n),checkedAt:checked,state:n===1220?"SOLD_OUT":"CLEAR"})}
  ])});
  // A same-name unrelated ACTIVE record and source-number alias hold candidates.
  await db.product.createMany({data:[{id:"qa-name-alias",name:name(1222),sku:"QAALIAS",brand:"manual",categorySlug:"qa-leaf",description:"manual",basePrice:100,status:"ACTIVE"},
  {id:"qa-source-alias",name:"QA source alias",sku:"QAALIAS2",brand:"manual",categorySlug:"qa-leaf",description:"[원본] "+source(1225),basePrice:100,status:"ACTIVE"}]});
 },30000);
 afterAll(async()=>await db?.$disconnect());
 it("preview 1228 exact matching including >1218 rows, 1219 eligible and 9 exclusions including valid older receipts, read-only; filters/search/individual exact",async()=>{
  const p=await preview(all());
  expect(p.selected).toBe(1228);expect(p.eligible).toHaveLength(1219);expect(p.excluded).toHaveLength(9);expect(p.batches).toHaveLength(25);
  expect(p.excluded.find(x=>x.id===id(1220))?.reasons.join()).toContain("품절");
  expect(p.eligible.map(x=>x.id)).toContain(id(1221));
  expect(p.excluded.find(x=>x.id===id(1222))?.reasons.join()).toContain("동일 상품명");
  expect(p.excluded.find(x=>x.id===id(1223))?.reasons.join()).toContain("카테고리");
  expect(p.excluded.find(x=>x.id===id(1224))?.reasons.join()).toContain("도매가");
  expect(p.excluded.find(x=>x.id===id(1225))?.reasons.join()).toContain("원본번호 중복");
  expect((await preview(all("VERIFIED_HIDDEN"))).selected).toBe(1219);
  expect((await preview(all("RESTOCKED"))).eligible.map(x=>x.id)).toEqual([id(1)]);
  expect((await preview(all("RESTOCKED","QA1223"))).selected).toBe(0);
  expect((await preview(all("HOLD"))).eligible).toHaveLength(0);
  expect((await preview(all("ALL","QA1225"))).eligible).toHaveLength(0);
  expect((await preview(selected([id(1),id(1220)]))).eligible.map(x=>x.id)).toEqual([id(1)]);
  await expect(preview(selected(["missing"]))).rejects.toThrow();
  expect(await db.product.count({where:{status:"ACTIVE"}})).toBe(3);
  expect(await db.auditLog.count()).toBe(0);
 },30000);
 it("signed token bound actor, no tampering or expiry; stale changed product held; replay never reactivates hidden",async()=>{
  const p=await preview(selected([id(1),id(2),id(3)])),token=p.batches[0].token;
  expect(()=>decode(token,"another")).toThrow();
  expect(()=>decode(token+"x",actor.id)).toThrow();
  await expect(apply(token,p.expires)).rejects.toThrow("시간");
  await db.product.update({where:{id:id(2)},data:{image:"/new.png"}});
  const before=await db.product.findUniqueOrThrow({where:{id:id(1)},include:{priceTiers:true,options:true,assets:true,categories:true}});
  const result=await apply(token);
  expect(result.published.sort()).toEqual([id(1),id(3)]);
  expect(result.excluded[0].id).toBe(id(2));
  const after=await db.product.findUniqueOrThrow({where:{id:id(1)},include:{priceTiers:true,options:true,assets:true,categories:true}});
  expect(after).toEqual({...before,status:"ACTIVE"});
  await db.product.update({where:{id:id(1)},data:{status:"HIDDEN"}});
  expect(await apply(token)).toEqual(result);
  expect((await db.product.findUniqueOrThrow({where:{id:id(1)}})).status).toBe("HIDDEN");
  expect(await db.auditLog.count()).toBe(1);
 },30000);
 it("new soldout proof and duplicate appearing after preview remain hidden, valid peer succeeds",async()=>{
  const p=await preview(selected([id(4),id(5),id(6)]));
  await db.setting.update({where:{key:supplierAvailabilityKey(id(4))},data:{value:JSON.stringify({v:1,productId:id(4),supplierNo:"980004",checkedAt:checked,state:"SOLD_OUT"})}});
  await db.product.create({data:{id:"qa-late-alias",name:"QA late alias",sku:"QALATE",brand:"manual",categorySlug:"qa-leaf",description:"[원본] "+source(5),basePrice:100,status:"ACTIVE"}});
  const r=await apply(p.batches[0].token);
  expect(r.published).toEqual([id(6)]);expect(r.excluded.map(x=>x.id)).toEqual([id(4),id(5)]);
 });
 it("batch rollback leaves both status and audit unchanged; concurrent replay cannot duplicate writes",async()=>{
  const p=await preview(selected([id(7)])), token=p.batches[0].token;
  const count=await db.auditLog.count();
  await expect(db.$transaction(async tx=>{await applyBulkBatch(tx,token,actor,Date.now());throw Error("rollback QA");},{isolationLevel:"Serializable"})).rejects.toThrow("rollback QA");
  expect((await db.product.findUniqueOrThrow({where:{id:id(7)}})).status).toBe("HIDDEN");expect(await db.auditLog.count()).toBe(count);
  const attempts=await Promise.allSettled([apply(token),apply(token)]);
  expect(attempts.some(x=>x.status==="fulfilled")).toBe(true);
  expect((await apply(token)).published).toEqual([id(7)]);
  expect(await db.auditLog.count()).toBe(count+1);
 });
 it("actual large selection across all bounded batches, exact preservation and no writes to excluded",async()=>{
  const p=await preview(all("HIDDEN"));
  const before=await db.product.findMany({orderBy:{id:"asc"},include:{priceTiers:true,options:true,assets:true,categories:true}});
  const published:string[]=[];
  for(const b of p.batches){
   const r=await apply(b.token);expect(r.excluded).toEqual([]);published.push(...r.published);
  }
  expect(published.sort()).toEqual(p.eligible.map(x=>x.id).sort());
  const after=await db.product.findMany({orderBy:{id:"asc"},include:{priceTiers:true,options:true,assets:true,categories:true}});
  const set=new Set(published);expect(after).toEqual(before.map(x=>set.has(x.id)?{...x,status:"ACTIVE"}:x));
  expect(await db.product.count({where:{status:"HIDDEN"}})).toBe(p.excluded.length);
 },120000);

 it("bulk hide only ACTIVE, stale/pending state held, target tamper rejected and replay never re-hides",async()=>{
  const initial=await preview(selected([id(8),id(9),id(1220)],"HIDDEN"));
  expect(initial.target).toBe("HIDDEN");expect(initial.eligible.map(x=>x.id)).toEqual([id(8),id(9)]);
  expect(initial.excluded[0].reasons).toEqual(["이미 숨김"]);
  const token=initial.batches[0].token;
  const [body,mac]=token.split(".");
  const tampered=Buffer.from(JSON.stringify({...JSON.parse(Buffer.from(body,"base64url").toString()),target:"ACTIVE"})).toString("base64url")+"."+mac;
  expect(()=>decode(tampered,actor.id)).toThrow();
  await db.product.update({where:{id:id(9)},data:{name:"QA changed"}});
  const before=await db.product.findUniqueOrThrow({where:{id:id(8)},include:{priceTiers:true,options:true,assets:true,categories:true}});
  const result=await apply(token);
  expect(result.target).toBe("HIDDEN");expect(result.published).toEqual([id(8)]);expect(result.excluded[0].id).toBe(id(9));
  expect(await db.product.findUniqueOrThrow({where:{id:id(8)},include:{priceTiers:true,options:true,assets:true,categories:true}})).toEqual({...before,status:"HIDDEN"});
  await db.product.update({where:{id:id(8)},data:{status:"ACTIVE"}});
  expect(await apply(token)).toEqual(result);
  expect((await db.product.findUniqueOrThrow({where:{id:id(8)}})).status).toBe("ACTIVE");
  await db.product.update({where:{id:id(10)},data:{publishRequestedAt:new Date()}});
  const pending=await preview(selected([id(10)],"HIDDEN"));expect(pending.eligible).toHaveLength(0);expect(pending.excluded[0].reasons.join()).toContain("판매 요청");
  expect(await db.auditLog.count({where:{action:"PRODUCT_BULK_HIDE"}})).toBe(1);
 });
 it("actual 1200+ active bulk hide across bounded batches, only status updates; no source proof needed",async()=>{
  const p=await preview(all("ALL","","HIDDEN"));
  expect(p.eligible.length).toBeGreaterThan(1200);
  const before=await db.product.findMany({orderBy:{id:"asc"},include:{priceTiers:true,options:true,assets:true,categories:true}});
  const ids:string[]=[];
  for(const b of p.batches){const r=await apply(b.token);expect(r.target).toBe("HIDDEN");expect(r.excluded).toEqual([]);ids.push(...r.published);}
  expect(ids.sort()).toEqual(p.eligible.map(x=>x.id).sort());
  const set=new Set(ids);
  expect(await db.product.findMany({orderBy:{id:"asc"},include:{priceTiers:true,options:true,assets:true,categories:true}})).toEqual(before.map(x=>set.has(x.id)?{...x,status:"HIDDEN"}:x));
  const soldout=await preview(selected([id(1220)]));expect(soldout.eligible).toHaveLength(0);
  expect(soldout.excluded[0].reasons.join()).toContain("품절");
 },120000);
});
