import {beforeAll,afterAll,describe,it,expect,vi} from "vitest";
import {PrismaClient} from "@prisma/client";
import {parseSameNameInput,previewSameNameImport,commitSameNameImport,loadSameNameReview,SAME_NAME_REVIEW_KEY} from "./adminSameNameReview";
import {designateLovemall} from "./lovemallPublishGuard";
vi.mock("@/lib/db",()=>({db:{}}));
const url=process.env.SAME_NAME_REVIEW_QA_URL;
const allowed=url==="postgresql://guard_qa@127.0.0.1:55498/postgres?schema=same_name_qa";
const db=allowed?new PrismaClient({datasourceUrl:url}):null!;
const actor={id:"same-name-qa",companyName:"QA",email:"qa@example.invalid",role:"ADMIN"};
const id=(n:number)=>"same-name-qa-"+String(n).padStart(4,"0"),sku=(n:number)=>"QA"+String(n).padStart(4,"0"),no=(n:number)=>String(970000+n);
const src=(n:number)=>"https://0625.co.kr/product/detail.html?product_no="+no(n);
const rows=Array.from({length:429},(_,i)=>{const n=i+1;return {sourceNo:no(n),sku:n===428?"":sku(n),status:n<=291?"exact_source_and_order_link_match":"original_missing",...(n<=291?{actualOriginal:no(n),actualLinkSource:no(n)}:{}),...(n===426||n===427?{ownerDuplicateExclusion:true}:{})};});
const raw=JSON.stringify({rows,unrelatedPrivateMetadata:"never store"});
const preview=(value:unknown=raw)=>db.$transaction(t=>previewSameNameImport(t,value,actor.id),{isolationLevel:"RepeatableRead"});
const commit=(token:unknown,value:unknown=raw)=>db.$transaction(t=>commitSameNameImport(t,value,token,actor),{isolationLevel:"Serializable"});
const load=()=>db.$transaction(loadSameNameReview,{isolationLevel:"RepeatableRead"});
const product=(n:number)=>({id:id(n),sku:sku(n),name:"QA Neutral "+n,brand:"QA",categorySlug:"qa",basePrice:100,status:n%2===0?"ACTIVE":"HIDDEN",
 description:n<=291?designateLovemall("[원본] "+src(n)):"manual",sourceId:n<=291?"lovemall:"+no(n):null,sourceUrl:n<=291?src(n):""});
describe("strict evidence format",()=>{
 it("accepts exact 429 split and ignores unrelated survey metadata, never trusts supplied ID",()=>{
   const r=parseSameNameInput(raw);expect(r).toHaveLength(429);expect(r.filter(x=>x.status==="exact_source_and_order_link_match")).toHaveLength(291);
   expect(r.filter(x=>x.ownerDuplicateExclusion)).toHaveLength(2);
   expect(JSON.stringify(r)).not.toContain("unrelated");
   for(const invalid of [null,{},JSON.stringify({rows:[{...rows[0],productId:"forged"}]}),JSON.stringify({rows:[rows[0],rows[0]]}),JSON.stringify({rows:[{...rows[0],actualOriginal:"123"}]}),JSON.stringify({rows:[{...rows[292],actualOriginal:"123"}]}),JSON.stringify({rows:[{...rows[0],sourceNo:"https://example.com"}]})])
    expect(()=>parseSameNameInput(invalid)).toThrow();
 });
});
describe.skipIf(!allowed)("actual isolated PostgreSQL historical same-name review",()=>{
 beforeAll(async()=>{
  expect(await db.product.count()).toBe(0);await db.category.create({data:{slug:"qa",name:"QA"}});
  await db.product.createMany({data:Array.from({length:428},(_,i)=>product(i+1))});
  await db.product.create({data:{id:"qa-unrelated",sku:"OTHER",name:"QA Neutral 429",brand:"QA",categorySlug:"qa",description:"manual",basePrice:100,status:"ACTIVE"}});
 });
 afterAll(async()=>await db?.$disconnect());
 it("preview exact 429/291/138 and exact SKU bindings, no writes",async()=>{
  const p=await preview();expect(p).toMatchObject({selected:429,matched:291,missing:138,bound:425,excluded:2,unresolved:2,already:false});
  expect(p.rows.find(r=>r.sourceNo===no(429))?.productId).toBeNull(); // same name but no exact SKU
  expect(p.rows.find(r=>r.sourceNo===no(426))?.productId).toBeNull(); // user exclusion even if SKU exists
  expect(await db.setting.count()).toBe(0);expect(await db.auditLog.count()).toBe(0);
 });
 it("stale SKU identity/token rejected and no setting; then exact import preserves product rows, history-only metadata",async()=>{
  const p=await preview();
  await db.product.update({where:{id:id(1)},data:{sku:"TEMP"}});
  await expect(commit(p.token)).rejects.toThrow("미리보기");
  expect(await db.setting.count()).toBe(0);
  await db.product.update({where:{id:id(1)},data:{sku:sku(1)}});
  const fresh=await preview(),before=await db.product.findMany({orderBy:{id:"asc"}});
  expect(await commit(fresh.token)).toEqual({saved:429,already:false,total:429});
  expect(await db.product.findMany({orderBy:{id:"asc"}})).toEqual(before);
  const saved=await db.setting.findUniqueOrThrow({where:{key:SAME_NAME_REVIEW_KEY}});
  expect(saved.value).not.toContain("unrelatedPrivateMetadata");
  expect(await db.auditLog.count()).toBe(1);
  const view=await load();expect(view.counts).toEqual({total:429,match:291,missing:138});
  expect(view.rows.filter(r=>r.state==="MATCH")).toHaveLength(291);
  expect(view.rows.find(r=>r.sourceNo===no(292))?.state).toBe("MISSING");
 });
 it("current original edits recompute, duplicate aliases held, deleted/reused SKU never linked again; immutable evidence",async()=>{
  await db.product.update({where:{id:id(292)},data:{sourceId:"lovemall:"+no(292),sourceUrl:src(292),description:designateLovemall("[원본] "+src(292))}});
  await db.product.create({data:{id:"qa-alias",sku:"ALIAS",name:"Different",brand:"QA",categorySlug:"qa",description:"[원본] "+src(2),basePrice:100,status:"ACTIVE"}});
  await db.product.delete({where:{id:id(3)}});
  await db.product.create({data:{...product(3),id:"replacement",sourceId:null,sourceUrl:"",description:"manual"}});
  await db.product.create({data:product(429)});
  await db.product.update({where:{id:id(4)},data:{sku:"CHANGED"}});
  const p=await load();expect(p.counts).toEqual({total:429,match:291,missing:138});
  const by=(n:number)=>p.rows.find(r=>r.sourceNo===no(n));
  expect(by(292)).toMatchObject({state:"MATCH",historical:"original_missing",productId:id(292)});
  expect(by(2)?.state).toBe("CHECK");
  expect(by(3)).toMatchObject({state:"DELETED",productId:null});
  expect(by(4)).toMatchObject({state:"CHECK",productId:id(4),currentSku:"CHANGED"});
  expect(by(426)).toMatchObject({state:"EXCLUDED",productId:null});
  expect(by(429)).toMatchObject({state:"UNRESOLVED",productId:null});
  expect(await commit(null)).toEqual({saved:0,already:true,total:429});
  expect(await db.auditLog.count()).toBe(1);
  await expect(preview(JSON.stringify({rows:rows.slice(0,428)}))).rejects.toThrow("이미 다른");
  expect((await load()).rows.find(r=>r.sourceNo===no(429))?.productId).toBeNull();
 });
});
