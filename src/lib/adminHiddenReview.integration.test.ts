import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { hiddenReviewSnapshot } from "./adminHiddenReview";
import { productListWhere } from "./adminProductList";
import { suggestedWholesale } from "./hiddenCatalogRules";
import { supplierAvailabilityKey } from "./adminSupplierAvailability";
import { designateLovemall, lovemallVerificationKey, readLovemallReview } from "./lovemallPublishGuard";
const url=process.env.HIDDEN_REVIEW_TEST_URL;
const allowed=url==="postgresql://guard_qa@127.0.0.1:55498/postgres?schema=hold_split_qa";
const tx=allowed?new PrismaClient({datasourceUrl:url}):null!;
vi.mock("@/lib/db",()=>({ db: {} }));
const now=Date.now();
const checkedAt=new Date(now-60000).toISOString(), stale=new Date(now-25*3600*1000).toISOString();
const raw=2345,retail=9900,wholesale=suggestedWholesale(Math.ceil(raw*11/10))!.sale;
const source=(n:number)=>"https://0625.co.kr/product/detail.html?product_no="+n;
const id=(n:number)=>"hold-split-"+n;
const category="qa-leaf";
async function add(n:number,config:{proof?:boolean;age?:string;stock?:number;status?:string;general?:boolean;soldout?:boolean;url?:string;category?:string;withoutDetail?:boolean;name?:string;aliasNo?:number;brokenPrice?:boolean;pending?:boolean;invalidProof?:boolean;badAvailability?:boolean;unscoped?:boolean}={}){
 const name=config.name??"Synthetic item "+n;
 const src=config.url??source(n);
 const supplierNo=String(n);
 const row=await tx.product.create({data:{
  id:id(n),name,brand:"기타 브랜드",sku:"QA-"+n,categorySlug:config.category??category,
  description:config.unscoped?"manual":designateLovemall("상품명: "+name+"\n권장판매가: "+retail+"원\n공급가: "+raw+"원\n[원본] "+(config.aliasNo?source(config.aliasNo):src)+"\n[러브몰 참고가] "+raw+"원 (매입가)"),
  sourceUrl:config.unscoped?"":src,sourceId:config.unscoped?null:"lovemall:"+n,
  image:"/qa.png",basePrice:retail,status:config.status??"HIDDEN",stock:config.stock??0,trackStock:false,
  publishRequestedAt:config.pending?new Date():null,priceTiers:{create:{minQty:1,unitPrice:wholesale+(config.brokenPrice?100:0)}},
  categories:{create:{categorySlug:config.category??category}},
  options:config.general?{create:{name:"일반포장",unitPrice:0,stock:0,trackStock:false,sortOrder:0,active:true}}:undefined,
  assets:{create:[{kind:"MAIN",url:"/qa.png"},...(!config.withoutDetail?[{kind:"DETAIL",url:"/qa-detail.png"}]:[])]},
 }});
 if(config.proof)await tx.setting.create({data:{key:lovemallVerificationKey(row.id),value:config.invalidProof?"broken":JSON.stringify({v:1,productId:row.id,supplierNo,checkedAt:config.age??checkedAt,actualName:name,rawSupply:raw,recommendedRetail:retail,optionPolicy:config.general?"GENERAL_ONLY":"NONE",nameReview:[]})}});
 if(config.soldout||config.proof||config.badAvailability)await tx.setting.create({data:{key:supplierAvailabilityKey(row.id),value:config.badAvailability?"broken":JSON.stringify({v:1,productId:row.id,supplierNo,checkedAt,state:config.soldout?"SOLD_OUT":"CLEAR"})}});
 return row;
}
const snapshot=async(q="")=>tx.$transaction(async t=>hiddenReviewSnapshot(t,q,await t.category.findMany(),now),{isolationLevel:"RepeatableRead"});
const full=()=>Promise.all([tx.product.findMany({orderBy:{id:"asc"},include:{priceTiers:true,categories:true,assets:true,options:true}}),tx.setting.findMany({orderBy:{key:"asc"}}),tx.auditLog.count()]);
describe.skipIf(!allowed)("isolated PostgreSQL verified hidden classification",()=>{
 beforeAll(async()=>{
  expect(await tx.product.count()).toBe(0);
  await tx.category.create({data:{slug:"qa-parent",name:"QA parent"}});
  await tx.category.create({data:{slug:category,name:"QA leaf",parentSlug:"qa-parent"}});
  await tx.category.create({data:{slug:"qa-inactive",name:"QA hidden category",parentSlug:"qa-parent",active:false}});
  for(let n=101;n<=125;n++) await add(n,{proof:true,general:n%2===0});
  await add(126,{proof:true,status:"ACTIVE"});
  await add(127,{proof:false});
  await add(128,{proof:true,soldout:true});
  await add(129,{proof:true,url:"https://0625.co.kr/intro/member.html?product_no=129"});
  await add(130,{proof:true,category:"qa-parent"});
  await add(131,{proof:true,category:"qa-inactive"});
  await add(132,{proof:true,age:stale});
  await add(133,{proof:true,brokenPrice:true});
  await add(134,{proof:true,withoutDetail:true});
  await add(135,{proof:true,name:"Same name"});
  await add(136,{unscoped:true,name:"Same name",status:"ACTIVE"});
  await add(137,{proof:true,pending:true});
  await add(138,{proof:true,invalidProof:true});
  await add(139,{proof:true,badAvailability:true});
  await add(140,{unscoped:true});
  await add(141,{proof:true,stock:5});
  await add(142,{proof:true});
  // Same old receipt, later actual supplier restock: eligible only when all other rules still pass.
  for (const n of [151,152,153]) {
    await add(n,{proof:true,age:stale,brokenPrice:n===152,withoutDetail:n===153});
    await tx.setting.update({where:{key:supplierAvailabilityKey(id(n))},data:{value:JSON.stringify({
      v:2,productId:id(n),supplierNo:String(n),state:"CLEAR",checkedAt,priorSoldOutAt:stale,
      restockedAt:new Date(now-3600000).toISOString()
    })}});
  }
  // A different sourceId claim with an original note pointing at the exact supplier number.
  await tx.product.create({data:{id:id(143),name:"Conflict alias",brand:"manual",categorySlug:category,sku:"QA-143",sourceId:null,sourceUrl:"",description:"[원본] "+source(142),basePrice:100,status:"ACTIVE"}});
 });
 afterAll(async()=>await tx?.$disconnect());
 it("partitions every HIDDEN row; old valid receipts remain ready while actual evidence problems still block",async()=>{
  const a=await snapshot();
  expect(a.verifiedIds.slice().sort()).toEqual([...Array.from({length:25},(_,i)=>id(101+i)),id(132),id(151)].sort());
  expect(a.restockedIds).toEqual([id(151)]);
  expect(a.reviews.get(id(152))?.reasons.join(" ")).toContain("도매가");
  expect(a.reviews.get(id(153))?.reasons.join(" ")).toContain("이미지");
  expect(a.reviews.get(id(128))?.reasons.join(" ")).toContain("품절");
  expect(a.reviews.get(id(129))?.reasons.join(" ")).toContain("원본번호");
  expect(a.reviews.get(id(130))?.reasons.join(" ")).toContain("카테고리");
  expect(a.reviews.get(id(131))?.reasons.join(" ")).toContain("카테고리");
  expect(a.reviews.get(id(132))?.ready).toBe(true);
  expect(a.reviews.get(id(132))?.checkedAt).toBe(stale);
  expect(a.reviews.get(id(133))?.reasons.join(" ")).toContain("도매가");
  expect(a.reviews.get(id(134))?.reasons.join(" ")).toContain("이미지");
  expect(a.reviews.get(id(135))?.reasons.join(" ")).toContain("동일 상품명");
  expect(a.reviews.get(id(137))?.reasons.join(" ")).toContain("판매 요청");
  expect(a.reviews.get(id(138))?.reasons.join(" ")).toContain("기존");
  expect(a.reviews.get(id(139))?.reasons.join(" ")).toContain("품절 확인 기록");
  expect(a.reviews.get(id(141))?.reasons.join(" ")).toContain("재고");
  expect(a.reviews.get(id(142))?.reasons.join(" ")).toContain("중복");
  const hidden=await tx.product.count({where:productListWhere("","HIDDEN")});
  expect((await tx.product.count({where:productListWhere("","HOLD",a.verifiedIds)}))+a.verifiedIds.length).toBe(hidden);
  expect(a.reviews.size).toBe(hidden);
  for(const i of [126,136,143])expect(a.reviews.has(id(i))).toBe(false);
 });
 it("query is applied to hidden candidates but duplicate universe is unfiltered; real SQL pagination and counts agree",async()=>{
  const a=await snapshot("qa-14");expect(a.verifiedIds).toEqual([]);expect(a.reviews.get(id(142))?.reasons.join(" ")).toContain("중복");
  const b=await snapshot("qa-10");expect(b.verifiedIds).toHaveLength(9);
  const c=await snapshot("QA-135");expect(c.verifiedIds).toEqual([]);expect(c.reviews.get(id(135))?.reasons.join(" ")).toContain("동일 상품명");
  const all=await snapshot();const where=productListWhere("","VERIFIED_HIDDEN",all.verifiedIds);
  const pages=await Promise.all([tx.product.findMany({where,orderBy:{id:"asc"},take:20}),tx.product.findMany({where,orderBy:{id:"asc"},skip:20,take:20})]);
  expect(pages.map(p=>p.length)).toEqual([20,7]);expect(new Set(pages.flat().map(p=>p.id)).size).toBe(27);
  expect(await tx.product.count({where:productListWhere("","RESTOCKED",all.verifiedIds,all.restockedIds)})).toBe(1);
  expect((await snapshot("QA-152")).restockedIds).toEqual([]);
  expect((await snapshot("QA-151")).restockedIds).toEqual([id(151)]);
 });
 it("new conflicting identity invalidates previous classification without mutating catalog or receipt; existing gate unchanged",async()=>{
  const before=await full();await snapshot();await snapshot("qa-10");expect(await full()).toEqual(before);
  await tx.product.create({data:{id:"qa-late-alias",name:"Alias after prior evidence",brand:"manual",categorySlug:category,sku:"QA-late",sourceId:null,sourceUrl:"",description:"[원본] "+source(101),basePrice:100,status:"ACTIVE"}});
  const changed=await full();const a=await snapshot("qa-101");
  expect(a.verifiedIds).toEqual([]);expect(a.reviews.get(id(101))?.reasons.join(" ")).toContain("중복");
  expect(await full()).toEqual(changed);
  const actual=await readLovemallReview(tx,id(101));expect(actual?.review.ready).toBe(false);
 });
});
