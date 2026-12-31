import {beforeAll,afterAll,afterEach,describe,expect,it,vi} from "vitest";
const config=vi.hoisted(()=>{const url=process.env.LOVEMALL_BATCH_TEST_URL;return {url,ok:url==="postgresql://guard_qa@127.0.0.1:55498/postgres?schema=batch_qa"};});
const state=vi.hoisted(()=>({allowed:true,actor:"QA"}));
vi.mock("@/lib/auth",()=>({requireAdmin:async()=>{if(!state.allowed)throw Error("DENIED");return{id:state.actor,role:"ADMIN",email:"qa@example.invalid",companyName:"QA"};}}));
vi.mock("next/cache",()=>({revalidatePath:()=>{}}));
vi.mock("@/lib/db",async()=>{const{PrismaClient}=await import("@prisma/client");return{db:config.ok?new PrismaClient({datasourceUrl:config.url}):null};});
import {db} from "@/lib/db";
import {previewVerifiedLovemallImport,commitVerifiedLovemallImport} from "./admin-lovemall-batch";
import {readLovemallReview,lovemallVerificationKey,requestLovemallPublication,parseLovemallVerification} from "@/lib/lovemallPublishGuard";
import {hiddenReviewSnapshot} from "@/lib/adminHiddenReview";
import {saveLovemallVerification} from "./admin-lovemall-verification";
import {createBulkPreview,applyBulkBatch} from "@/lib/adminBulkPublish";
import {supplierAvailabilityKey} from "@/lib/adminSupplierAvailability";
import {publicDescription} from "@/lib/productDescription";
import {loadVerifiedLovemallImage,verifiedLovemallImageUrl} from "@/lib/import/lovemallBatchImages";
import type {VerifiedLovemallInput} from "@/lib/import/lovemallBatchPlan";
import { optionUnitPrice } from "@/lib/options";
import { miscRootProofKey } from "@/lib/lovemallCategory";
import sharp from "sharp";
const source=(id:string)=>"https://0625.co.kr/product/detail.html?product_no="+id;
const item=(id:string,policy:"NONE"|"GENERAL_ONLY"="GENERAL_ONLY"):VerifiedLovemallInput=>({sourceNo:id,sourceUrl:source(id),name:"QA batch "+id,rawSupply:9500,recommendedRetail:27900,sourceCategory:"코스튬",categorySlug:"batch-leaf",optionPolicy:policy,checkedAt:new Date().toISOString(),available:true,rightsConfirmed:true,mainImages:["https://0625.co.kr/web/product/qa-"+id+".png"],detailImages:["https://ecimg.cafe24img.com/pg128b78942755025/lc0625/web/upload/qa-"+id+".png"]});
const old={id:"batch-old",name:"QA prior",description:"original",brand:"keep",sku:"A550",categorySlug:"batch-leaf",basePrice:9000,status:"ACTIVE",stock:17,trackStock:true};
let png:Buffer;
const mockImages=()=>vi.stubGlobal("fetch",vi.fn(async()=>new Response(new Uint8Array(png),{status:200,headers:{"content-type":"image/png"}})));
async function preview(input:unknown){const r=await previewVerifiedLovemallImport(input);if(!r.token)throw Error(r.error??"no token");return r;}
async function counts(){return Promise.all([db.product.count(),db.storedFile.count(),db.setting.count(),db.auditLog.count(),db.importJob.count()]);}
describe("verified image restrictions",()=>{
 it("strict allowlist blocks non-tenant, query, traversal and non-image endpoints",()=>{
  for(const s of ["https://ecimg.cafe24img.com/other/web/upload/x.png","https://0625.co.kr/admin/x.png","https://0625.co.kr/web/product/../../private.jpg","https://0625.co.kr/web/product/x.png?a=1","https://user@0625.co.kr/web/product/x.png","https://evil.example/x.png"])expect(verifiedLovemallImageUrl(s)).toBe(false);
  expect(verifiedLovemallImageUrl("https://0625.co.kr/web/product/x.png")).toBe(true);
 });
 it("rejects redirect and HTTP failure; never follows external redirect",async()=>{
  const f=vi.fn(async()=>new Response(null,{status:302,headers:{location:"https://evil.example"}}));vi.stubGlobal("fetch",f);
  await expect(loadVerifiedLovemallImage("https://0625.co.kr/web/product/x.png",1000)).rejects.toThrow("IMAGE_HTTP");
  expect(f.mock.calls.length).toBe(1);expect(f).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({redirect:"error"}));vi.unstubAllGlobals();
 });
 it("rejects excess bytes, nonimage and truncated magic",async()=>{
  for(const r of [new Response("too long",{status:200}),new Response("<html>bad</html>"),new Response(new Uint8Array([137,80,78,71,13,10,26,10]))]){
   vi.stubGlobal("fetch",vi.fn(async()=>r));
   await expect(loadVerifiedLovemallImage("https://0625.co.kr/web/product/x.png",r.headers.get("content-type")?.startsWith("text/plain")?5:1024)).rejects.toThrow(/IMAGE_/);
   vi.unstubAllGlobals();
  }
 });
});
describe.skipIf(!config.ok)("isolated PostgreSQL verified hidden import",()=>{
 beforeAll(async()=>{
  expect(await db.product.count()).toBe(0);await db.category.create({data:{slug:"batch-parent",name:"QA parent"}});await db.category.create({data:{slug:"batch-leaf",name:"QA leaf",parentSlug:"batch-parent"}});
  await db.product.create({data:old});png=await sharp({create:{width:2,height:2,channels:3,background:"#ffffff"}}).png().toBuffer();
 });
 afterEach(()=>{state.allowed=true;state.actor="QA";vi.unstubAllGlobals()});
 afterAll(async()=>await db?.$disconnect());
 it("preview read-only and creates two complete hidden products with exact no-option/general, source receipt, audit, files; old unchanged",async()=>{
  mockImages();const existing=await db.product.findUniqueOrThrow({where:{id:old.id}}),before=await counts(),data=[item("810001"),item("810002","NONE")],p=await preview(data);
  expect(await counts()).toEqual(before);expect(p.readyCount).toBe(2);expect(p.plan.map(x=>x.ready&&x.sku)).toEqual(["A551","A552"]);
  const r=await commitVerifiedLovemallImport(data,p.token);expect(r).toMatchObject({saved:2,active:1,hidden:2,total:3});if(!("saved" in r))throw Error(r.error);
  for(let i=0;i<2;i++){const x=await db.product.findUniqueOrThrow({where:{id:r.inserted[i].id},include:{options:true,priceTiers:true,assets:true,categories:true}});expect(x).toMatchObject({status:"HIDDEN",publishRequestedAt:null,stock:0,trackStock:false,name:data[i].name,basePrice:27900,brand:"기타 브랜드",sourceId:"lovemall:"+data[i].sourceNo,priceTiers:[{minQty:1,unitPrice:13400}],categories:[{categorySlug:"batch-leaf"}]});expect(x.assets.length).toBe(2);expect(x.options.length).toBe(i===0?1:0);if(i===0)expect(x.options[0]).toMatchObject({name:"일반포장",unitPrice:0,stock:0,trackStock:false});expect((await readLovemallReview(db,x.id))?.review.ready).toBe(true);expect(publicDescription(x.description,true)).not.toMatch(/공급가|0625\.co\.kr|참고가|TEST/);}
  const listReview=await db.$transaction(async tx=>hiddenReviewSnapshot(tx,"",await tx.category.findMany(),Date.now()),{isolationLevel:"RepeatableRead"});
  expect(listReview.verifiedIds.sort()).toEqual(r.inserted.map(x=>x.id).sort());
  expect(await db.product.findUniqueOrThrow({where:{id:old.id}})).toEqual(existing);expect(await counts()).toEqual([3,4,5,2,2]);
 });
 it("denies unauthenticated or changed admin; stale, replay and malformed requests leave all records unchanged",async()=>{
  const data=[item("810003")],p=await preview(data),before=await counts();mockImages();
  state.allowed=false;await expect(previewVerifiedLovemallImport(data)).rejects.toThrow("DENIED");await expect(commitVerifiedLovemallImport(data,p.token)).rejects.toThrow("DENIED");state.allowed=true;state.actor="OTHER";
  expect(await commitVerifiedLovemallImport(data,p.token)).toHaveProperty("error");state.actor="QA";
  expect(await commitVerifiedLovemallImport([{...data[0],name:"changed"}],p.token)).toHaveProperty("error");
  expect(await commitVerifiedLovemallImport(data,"wrong")).toHaveProperty("error");
  expect(await counts()).toEqual(before);
 });
 it("note-only duplicates, same-name, special category path and price conflict held, no partial commit",async()=>{
  await db.product.create({data:{...old,id:"batch-note",sku:"A559",name:"other",description:"[원본] "+source("810004")}});
  const data=[item("810004"),{...item("810005"),name:old.name},{...item("810006"),sourceUrl:"https://0625.co.kr/product/qa/810006/category/73/display/1/"},{...item("810007"),recommendedRetail:1000},item("810008")];const p=await preview(data);expect(p.readyCount).toBe(1);
  const before=await counts();mockImages();expect(await commitVerifiedLovemallImport(data,p.token)).toHaveProperty("error");expect(fetch).not.toHaveBeenCalled();expect(await counts()).toEqual(before);
 });
 it("later manual source claim inserted during download cancels batch, creates no files or products",async()=>{
  const data=[item("810009")],p=await preview(data);let did=false;vi.stubGlobal("fetch",vi.fn(async()=>{if(!did){did=true;await db.product.create({data:{...old,id:"batch-late",sku:"A560",name:"late",description:"[원본] "+source("810009")}});}return new Response(new Uint8Array(png));}));
  const before=await counts(),r=await commitVerifiedLovemallImport(data,p.token);expect(r).toHaveProperty("error");expect(await counts()).toEqual([before[0]+1,...before.slice(1)]);
 });
 it("one broken image causes no product, files, or receipt; valid retry only with same fresh preview",async()=>{
  const data=[item("810010")],p=await preview(data),before=await counts();let n=0;vi.stubGlobal("fetch",vi.fn(async()=>++n===1?new Response(new Uint8Array(png)):new Response("bad",{status:404})));
  expect(await commitVerifiedLovemallImport(data,p.token)).toHaveProperty("error");expect(await counts()).toEqual(before);
  mockImages();expect(await commitVerifiedLovemallImport(data,p.token)).toMatchObject({saved:1});expect(await commitVerifiedLovemallImport(data,p.token)).toHaveProperty("error");
 });
 it("receipt insert failure rolls back all product, file, price, and audit writes",async()=>{
  const data=[item("810011")],p=await preview(data),before=await counts();mockImages();
  await db.$executeRawUnsafe('CREATE FUNCTION batch_receipt_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.key LIKE \'admin:lovemall-publish-verification:v1:%\' THEN RAISE EXCEPTION \'QA rollback\'; END IF; RETURN NEW; END $$');
  await db.$executeRawUnsafe('CREATE TRIGGER batch_receipt_fail BEFORE INSERT ON "Setting" FOR EACH ROW EXECUTE FUNCTION batch_receipt_fail()');
  try{expect(await commitVerifiedLovemallImport(data,p.token)).toHaveProperty("error");expect(await counts()).toEqual(before);}finally{await db.$executeRawUnsafe('DROP TRIGGER batch_receipt_fail ON "Setting"');await db.$executeRawUnsafe('DROP FUNCTION batch_receipt_fail()');}
 });
 it("concurrent duplicate commit saves exactly one, no duplicate source or files",async()=>{
  const data=[item("810012")],p=await preview(data),before=await counts();mockImages();const result=await Promise.all([commitVerifiedLovemallImport(data,p.token),commitVerifiedLovemallImport(data,p.token)]);
  expect(result.filter(r=>"saved" in r)).toHaveLength(1);expect(await db.product.count({where:{sourceId:"lovemall:810012"}})).toBe(1);const after=await counts();expect(after).toEqual([before[0]+1,before[1]+2,before[2]+2,before[3]+1,before[4]+1]);
 });
 it("watermark retained after deletion (isolated test only); new SKU above previous max",async()=>{
  const created=await db.product.findUniqueOrThrow({where:{sourceId:"lovemall:810012"}});await db.product.delete({where:{id:created.id}});const p=await preview([item("810013")]);expect(p.plan[0]).toMatchObject({sku:"A"+(Number(created.sku!.slice(1))+1)});
 });
 it("new lower-margin verified batch preserves original retail and v2 receipt; guards single/bulk/reverify and legacy remain exact",async()=>{
  const initial=await db.product.findMany({orderBy:{id:"asc"},include:{priceTiers:true,options:true}});
  const data=[
   {...item("810020","NONE"),rawSupply:800,recommendedRetail:1000},
   {...item("810021"),rawSupply:11500,recommendedRetail:15900},
   {...item("810022"),rawSupply:35000,recommendedRetail:49000},
   {...item("810023","NONE"),rawSupply:800,recommendedRetail:1049},
  ].map(r=>({...r,checkedAt:new Date(Date.now()-2*3600e3).toISOString()}));
  const p=await preview(data);
  expect(p.readyCount).toBe(4);expect(p.plan.map(x=>x.ready&&[x.pricePolicy,x.wholesale,x.net,x.retailEqual])).toEqual([["RETAIL_CAP",1000,68,true],["RETAIL_CAP",15900,2187,true],["RETAIL_CAP",49000,7135,true],["RETAIL_CAP",1000,68,false]]);
  mockImages();const result=await commitVerifiedLovemallImport(data,p.token);
  expect(result).toMatchObject({saved:4});if(!("saved" in result))throw Error(result.error);
  const ids=result.inserted.map(x=>x.id), newSet=new Set(ids);
  const after=await db.product.findMany({orderBy:{id:"asc"},include:{priceTiers:true,options:true}});
  expect(after.filter(x=>!newSet.has(x.id))).toEqual(initial);
  for (const [i,id] of ids.entries()){
   const product=after.find(x=>x.id===id)!;
   expect(product).toMatchObject({status:"HIDDEN",basePrice:data[i].recommendedRetail,priceTiers:[{minQty:1,unitPrice:Math.floor(data[i].recommendedRetail/100)*100}],stock:0,trackStock:false});
   const rec=await db.setting.findUniqueOrThrow({where:{key:lovemallVerificationKey(id)}}),parsed=parseLovemallVerification(rec.value);
   expect(parsed).toMatchObject({v:2,pricePolicy:"RETAIL_CAP",wholesale:product.priceTiers[0].unitPrice,net:i===0||i===3?68:i===1?2187:7135});
   expect((await readLovemallReview(db,id))?.review).toMatchObject({ready:true,exceptionRecorded:true});
   expect(publicDescription(product.description,true)).not.toMatch(/저마진|RETAIL_CAP|순이익|공급가|0625\.co\.kr|참고가/);
   const audit=await db.auditLog.findFirstOrThrow({where:{targetId:id,action:"PRODUCT_IMPORT"}});
   expect(JSON.parse(audit.meta)).toMatchObject({pricePolicy:"RETAIL_CAP",wholesale:product.priceTiers[0].unitPrice,net:(parsed as {net:number}).net,retailEqual:i!==3});
  }
  const current=await db.product.findUniqueOrThrow({where:{id:ids[0]}});
  const form=new FormData();
  const local=new Date(Date.now()+9*3600e3).toISOString().slice(0,16);
  for(const [k,v] of Object.entries({supplierNo:data[0].sourceNo,actualName:data[0].name,rawSupply:"800",recommendedRetail:"1000",checkedAt:local,optionPolicy:"NONE",confirmed:"yes",nameReview:"[]"}))form.set(k,v);
  expect(await saveLovemallVerification(ids[0],{},form)).toHaveProperty("saved");
  expect(await db.product.findUniqueOrThrow({where:{id:ids[0]}})).toEqual(current);
  expect((await readLovemallReview(db,ids[0]))?.previous).toMatchObject({v:2,pricePolicy:"RETAIL_CAP",wholesale:1000,net:68});
  form.set("rawSupply","799");expect(await saveLovemallVerification(ids[0],{},form)).toHaveProperty("error");
  expect(await db.product.findUniqueOrThrow({where:{id:ids[0]}})).toEqual(current);
  // Existing v1/manual low-price record cannot claim the new-import exception, even with matching capped price.
  const good=await db.setting.findUniqueOrThrow({where:{key:lovemallVerificationKey(ids[1])}}),r:Record<string,unknown>=JSON.parse(good.value);
  const legacy={v:1,productId:r.productId,supplierNo:r.supplierNo,checkedAt:r.checkedAt,actualName:r.actualName,rawSupply:r.rawSupply,recommendedRetail:r.recommendedRetail,optionPolicy:r.optionPolicy,nameReview:r.nameReview};
  await db.setting.update({where:{key:good.key},data:{value:JSON.stringify(legacy)}});
  expect((await readLovemallReview(db,ids[1]))?.review.ready).toBe(false);
  expect(await requestLovemallPublication(ids[1])).toMatchObject({state:"pending"});
  expect((await db.product.findUniqueOrThrow({where:{id:ids[1]}})).status).toBe("HIDDEN");
  await db.setting.update({where:{key:good.key},data:{value:good.value}});
  // A modified price tier or actual supplier SOLD_OUT still prevents publication.
  const tier=await db.priceTier.findFirstOrThrow({where:{productId:ids[2]}});
  await db.priceTier.update({where:{id:tier.id},data:{unitPrice:tier.unitPrice-100}});
  expect(await requestLovemallPublication(ids[2])).toMatchObject({state:"pending"});
  await db.priceTier.update({where:{id:tier.id},data:{unitPrice:tier.unitPrice}});
  const avail=await db.setting.findUniqueOrThrow({where:{key:supplierAvailabilityKey(ids[2])}});
  await db.setting.update({where:{key:avail.key},data:{value:JSON.stringify({...JSON.parse(avail.value),state:"SOLD_OUT"})}});
  expect(await requestLovemallPublication(ids[2])).toMatchObject({state:"pending"});
  await db.setting.update({where:{key:avail.key},data:{value:avail.value}});
  // Correct old v2 record remains ready even beyond 24h; bulk and single must agree.
  const expired=await db.setting.findUniqueOrThrow({where:{key:lovemallVerificationKey(ids[3])}});
  await db.setting.update({where:{key:expired.key},data:{value:JSON.stringify({...JSON.parse(expired.value),checkedAt:new Date(Date.now()-48*3600e3).toISOString()})}});
  const list=await db.$transaction(async tx=>hiddenReviewSnapshot(tx,"",await tx.category.findMany(),Date.now()),{isolationLevel:"RepeatableRead"});
  expect(ids.every(id=>list.verifiedIds.includes(id))).toBe(true);
  const original=await db.product.findUniqueOrThrow({where:{id:ids[3]}});
  const pub=await db.$transaction(tx=>createBulkPreview(tx,{q:"",status:"ALL",mode:"ids",ids:[ids[3]],target:"ACTIVE"},"QA",Date.now()),{isolationLevel:"RepeatableRead"});
  expect(pub.eligible.map(x=>x.id)).toEqual([ids[3]]);
  const bulk=await db.$transaction(tx=>applyBulkBatch(tx,pub.batches[0].token,{id:"QA",role:"ADMIN",companyName:"QA",email:"qa@example.invalid"},Date.now()),{isolationLevel:"Serializable"});
  expect(bulk.published).toEqual([ids[3]]);
  expect(await db.product.findUniqueOrThrow({where:{id:ids[3]}})).toEqual({...original,status:"ACTIVE"});
  expect(await requestLovemallPublication(ids[0])).toMatchObject({state:"active"});
  expect(await db.product.findUniqueOrThrow({where:{id:ids[0]}})).toEqual({...current,status:"ACTIVE"});
  const blocked=[{...item("810024"),rawSupply:876,recommendedRetail:1000},{...item("810025"),name:"TENGA QA",rawSupply:5000,recommendedRetail:7000}];
  const rejected=await preview(blocked);expect(rejected.readyCount).toBe(0);const countsBefore=await counts();
  expect(await commitVerifiedLovemallImport(blocked,rejected.token)).toHaveProperty("error");expect(await counts()).toEqual(countsBefore);
 });
 it("single native size-axis import: preserves old rows, creates exact options/absolute prices, v3 receipt and single/bulk gates",async()=>{
  const oldRows=await db.product.findMany({orderBy:{id:"asc"},include:{priceTiers:true,options:true}});
  const sizeProof={axis:"사이즈",singleAxisConfirmed:true,packageCompositionConfirmed:true,options:[
   {label:"S",additionalSupply:0,selectedRawSupply:9500,available:true},
   {label:"M",additionalSupply:1000,selectedRawSupply:10500,available:true},
   {label:"L",additionalSupply:2000,selectedRawSupply:11500,available:true},
  ]};
  const data={...item("810090"),optionPolicy:"SIZE",sizeProof,checkedAt:new Date(Date.now()-2*3600e3).toISOString()};
  for(const invalid of [
   {...data,sizeProof:{...sizeProof,options:[{...sizeProof.options[0],selectedRawSupply:0}]}},
   {...data,sizeProof:{...sizeProof,options:[sizeProof.options[0],{...sizeProof.options[1],label:"Ｓ"}]}},
   {...data,sizeProof:{...sizeProof,options:[sizeProof.options[0],{...sizeProof.options[1],available:false}]}},
   {...data,sizeProof:{...sizeProof,packageCompositionConfirmed:false}},
   {...data,rightsConfirmed:false},{...data,available:false},{...data,optionPolicy:"NONE"},
   {...data,recommendedRetail:1000},{...data,name:"TENGA QA"},
  ])expect((await preview([invalid])).readyCount).toBe(0);
  const p=await preview([data]);expect(p.readyCount).toBe(1);
  const ready=p.plan[0];if(!ready.ready||!ready.sizePricing)throw Error("size");
  const oldCounts=await counts();mockImages();
  expect(await commitVerifiedLovemallImport([{...data,sizeProof:{...sizeProof,options:[...sizeProof.options].reverse()}}],p.token)).toHaveProperty("error");
  expect(await counts()).toEqual(oldCounts);
  const r=await commitVerifiedLovemallImport([data],p.token);if(!("saved" in r))throw Error(r.error);
  expect(r.saved).toBe(1);const id=r.inserted[0].id;
  const product=await db.product.findUniqueOrThrow({where:{id},include:{options:{orderBy:{sortOrder:"asc"}},priceTiers:true}});
  expect(product).toMatchObject({status:"HIDDEN",publishRequestedAt:null,stock:0,trackStock:false,basePrice:27900});
  expect(product.options.map(o=>[o.name,o.stock,o.trackStock,o.active])).toEqual([["S",0,false,true],["M",0,false,true],["L",0,false,true]]);
  expect(product.options.map(o=>optionUnitPrice(o,product.priceTiers,1))).toEqual(ready.sizePricing.variants.map(v=>v.price.sale));
  expect(product.options[0].unitPrice).toBe(0);expect(product.options[1].unitPrice).toBeGreaterThan(product.priceTiers[0].unitPrice);
  expect((await db.product.findMany({where:{id:{not:id}},orderBy:{id:"asc"},include:{priceTiers:true,options:true}}))).toEqual(oldRows);
  const receipt=await db.setting.findUniqueOrThrow({where:{key:lovemallVerificationKey(id)}});
  expect(parseLovemallVerification(receipt.value)).toMatchObject({v:3,optionPolicy:"SIZE",sizeProof,sizePricing:ready.sizePricing});
  expect((await readLovemallReview(db,id))?.review).toMatchObject({ready:true,sizeRecorded:true});
  expect(publicDescription(product.description,true)).not.toMatch(/sizeProof|selectedRawSupply|공급가|0625\.co\.kr|참고가/);
  expect((await preview([data])).readyCount).toBe(0);
  const form=new FormData();for(const [k,v] of Object.entries({supplierNo:data.sourceNo,actualName:data.name,rawSupply:"9500",recommendedRetail:"27900",checkedAt:new Date(Date.now()+9*3600e3).toISOString().slice(0,16),optionPolicy:"SIZE",confirmed:"yes",nameReview:"[]",sizeConfirmed:"yes",sizeProof:JSON.stringify(sizeProof)}))form.set(k,v);
  expect(await saveLovemallVerification(id,{},form)).toHaveProperty("saved");
  form.set("sizeConfirmed","no");expect(await saveLovemallVerification(id,{},form)).toHaveProperty("error");form.set("sizeConfirmed","yes");
  form.set("sizeProof",JSON.stringify({...sizeProof,options:[...sizeProof.options].reverse()}));expect(await saveLovemallVerification(id,{},form)).toHaveProperty("error");form.set("sizeProof",JSON.stringify(sizeProof));
  form.set("optionPolicy","NONE");expect(await saveLovemallVerification(id,{},form)).toHaveProperty("error");form.set("optionPolicy","SIZE");
  const legacy=await db.product.findFirstOrThrow({where:{sourceId:"lovemall:810002"}});form.set("supplierNo","810002");form.set("actualName",legacy.name);expect(await saveLovemallVerification(legacy.id,{},form)).toHaveProperty("error");
  const opt=product.options[1];
  for(const patch of [{unitPrice:opt.unitPrice-100},{name:"X"},{sortOrder:9},{active:false},{stock:1},{trackStock:true}]){
   await db.productOption.update({where:{id:opt.id},data:patch});
   expect(await requestLovemallPublication(id)).toMatchObject({state:"pending"});
   await db.productOption.update({where:{id:opt.id},data:{unitPrice:opt.unitPrice,name:opt.name,sortOrder:opt.sortOrder,active:true,stock:0,trackStock:false}});
  }
  await db.category.update({where:{slug:"batch-leaf"},data:{active:false}});
  expect(await requestLovemallPublication(id)).toMatchObject({state:"pending"});
  const heldBulk=await db.$transaction(tx=>createBulkPreview(tx,{q:"",status:"ALL",mode:"ids",ids:[id],target:"ACTIVE"},"QA",Date.now()),{isolationLevel:"RepeatableRead"});
  expect(heldBulk.eligible).toHaveLength(0);
  await db.category.update({where:{slug:"batch-leaf"},data:{active:true}});
  const avail=await db.setting.findUniqueOrThrow({where:{key:supplierAvailabilityKey(id)}});
  await db.setting.update({where:{key:avail.key},data:{value:JSON.stringify({...JSON.parse(avail.value),state:"SOLD_OUT"})}});
  expect(await requestLovemallPublication(id)).toMatchObject({state:"pending"});
  await db.setting.update({where:{key:avail.key},data:{value:avail.value}});
  const current=await db.setting.findUniqueOrThrow({where:{key:receipt.key}});
  const bad=JSON.parse(current.value);bad.sizePricing.variants[1].price.net++;
  await db.setting.update({where:{key:receipt.key},data:{value:JSON.stringify(bad)}});
  expect(await requestLovemallPublication(id)).toMatchObject({state:"pending"});
  await db.setting.update({where:{key:receipt.key},data:{value:JSON.stringify({...JSON.parse(current.value),checkedAt:new Date(Date.now()-48*3600e3).toISOString()})}});
  expect((await readLovemallReview(db,id))?.review.ready).toBe(true);
  const bulk=await db.$transaction(tx=>createBulkPreview(tx,{q:"",status:"ALL",mode:"ids",ids:[id],target:"ACTIVE"},"QA",Date.now()),{isolationLevel:"RepeatableRead"});
  expect(bulk.eligible.map(x=>x.id)).toEqual([id]);
  expect(await requestLovemallPublication(id)).toMatchObject({state:"active"});
  expect((await db.product.findUniqueOrThrow({where:{id}})).status).toBe("ACTIVE");
 });
 it("size-specific reduced margin is verified; base uses minimum native buyable variant; bulk activation preserves all option data",async()=>{
  const sizeProof={axis:"SIZE",singleAxisConfirmed:true,packageCompositionConfirmed:true,options:[
   {label:"S",additionalSupply:10,selectedRawSupply:810,available:true},
   {label:"M",additionalSupply:20,selectedRawSupply:820,available:true},
  ]};
  const data={...item("810091"),rawSupply:800,recommendedRetail:1049,optionPolicy:"SIZE",sizeProof};
  const p=await preview([data]);const row=p.plan[0];expect(row).toMatchObject({ready:true,wholesale:1000,retailEqual:false});
  if(!row.ready||!row.sizePricing)throw Error("size");
  expect(row.sizePricing.variants.every(v=>v.price.net>0&&v.price.policy==="RETAIL_CAP"&&v.unitPrice===0)).toBe(true);
  mockImages();const r=await commitVerifiedLovemallImport([data],p.token);if(!("saved" in r))throw Error(r.error);
  const id=r.inserted[0].id,before=await db.product.findUniqueOrThrow({where:{id},include:{options:true,priceTiers:true}});
  expect(before.status).toBe("HIDDEN");expect(before.basePrice).toBe(1049);
  expect((await readLovemallReview(db,id))?.review).toMatchObject({ready:true,sizeRecorded:true,exceptionRecorded:true});
  const pub=await db.$transaction(tx=>createBulkPreview(tx,{q:"",status:"ALL",mode:"ids",ids:[id],target:"ACTIVE"},"QA",Date.now()),{isolationLevel:"RepeatableRead"});
  expect(pub.eligible.map(x=>x.id)).toEqual([id]);
  const bulk=await db.$transaction(tx=>applyBulkBatch(tx,pub.batches[0].token,{id:"QA",role:"ADMIN",companyName:"QA",email:"qa@example.invalid"},Date.now()),{isolationLevel:"Serializable"});
  expect(bulk.published).toEqual([id]);expect(await db.product.findUniqueOrThrow({where:{id},include:{options:true,priceTiers:true}})).toEqual({...before,status:"ACTIVE"});
 });
 it("direct miscellaneous root: persisted classification proof, verified hidden, single and bulk gates; no change to old records",async()=>{
  await db.category.create({data:{slug:"miscellaneous",name:"QA misc root"}});
  const data={...item("810095","NONE"),name:"QA direct misc",sourceCategory:"기타용품",categorySlug:"miscellaneous",sourceUrl:"https://0625.co.kr/product/qa/810095/category/83/display/1/"};
  const prior=await db.product.findMany({orderBy:{id:"asc"}});
  const before=await counts();
  const p=await preview([data]);
  expect(p.readyCount).toBe(1);expect(await counts()).toEqual(before);
  for(const patch of [{sourceCategory:"SM"},{sourceUrl:source("810095")},{sourceUrl:data.sourceUrl.replace("/83/","/73/")},{categorySlug:"batch-parent"},{rightsConfirmed:false},{available:false}]){
   const f=await preview([{...data,...patch}]);expect(f.readyCount).toBe(0);
  }
  mockImages();const r=await commitVerifiedLovemallImport([data],p.token);if(!("saved" in r))throw Error(r.error);
  expect(r.saved).toBe(1);const id=r.inserted[0].id;
  const x=await db.product.findUniqueOrThrow({where:{id},include:{categories:true,priceTiers:true,options:true,assets:true}});
  expect(x).toMatchObject({status:"HIDDEN",sourceId:"lovemall:810095",categorySlug:"miscellaneous",basePrice:data.recommendedRetail,stock:0,trackStock:false,categories:[{categorySlug:"miscellaneous"}],options:[]});
  expect(x.assets).toHaveLength(2);
  expect(await db.product.findMany({where:{id:{not:id}},orderBy:{id:"asc"}})).toEqual(prior);
  const root=await db.setting.findUniqueOrThrow({where:{key:miscRootProofKey(id)}});
  expect(JSON.parse(root.value)).toMatchObject({productId:id,supplierNo:"810095",sourceCategory:"기타용품",categorySlug:"miscellaneous",sourceUrl:data.sourceUrl});
  const eligible=async()=>{const q=await db.$transaction(tx=>createBulkPreview(tx,{q:"",status:"ALL",mode:"ids",ids:[id],target:"ACTIVE"},"QA",Date.now()),{isolationLevel:"RepeatableRead"});return q.eligible.length;};
  expect((await readLovemallReview(db,id))?.review.ready).toBe(true);expect(await eligible()).toBe(1);
  const proof=await db.setting.findUniqueOrThrow({where:{key:lovemallVerificationKey(id)}});
  // Missing or copied classification receipt and additional category never permit sale.
  await db.setting.delete({where:{key:root.key}});
  expect((await readLovemallReview(db,id))?.review.ready).toBe(false);expect(await eligible()).toBe(0);
  expect(await requestLovemallPublication(id)).toMatchObject({state:"pending"});
  await db.setting.create({data:{key:root.key,value:JSON.stringify({...JSON.parse(root.value),productId:"other"})}});
  expect((await readLovemallReview(db,id))?.review.ready).toBe(false);expect(await eligible()).toBe(0);
  await db.setting.update({where:{key:root.key},data:{value:root.value}});
  await db.productCategory.create({data:{productId:id,categorySlug:"batch-leaf"}});
  expect((await readLovemallReview(db,id))?.review.ready).toBe(false);expect(await eligible()).toBe(0);
  await db.product.update({where:{id},data:{categorySlug:"batch-leaf"}});
  expect((await readLovemallReview(db,id))?.review.ready).toBe(false);expect(await eligible()).toBe(0);
  await db.product.update({where:{id},data:{categorySlug:"miscellaneous"}});
  await db.productCategory.delete({where:{productId_categorySlug:{productId:id,categorySlug:"batch-leaf"}}});
  await db.category.create({data:{slug:"misc-qa-inactive-child",name:"QA child",parentSlug:"miscellaneous",active:false}});
  expect((await readLovemallReview(db,id))?.review.ready).toBe(false);expect(await eligible()).toBe(0);
  await db.category.delete({where:{slug:"misc-qa-inactive-child"}});
  await db.category.update({where:{slug:"miscellaneous"},data:{active:false}});
  expect((await readLovemallReview(db,id))?.review.ready).toBe(false);expect(await eligible()).toBe(0);
  await db.category.update({where:{slug:"miscellaneous"},data:{active:true}});
  // Ordinary time expiry is still not a hold.
  await db.setting.update({where:{key:proof.key},data:{value:JSON.stringify({...JSON.parse(proof.value),checkedAt:new Date(Date.now()-48*3600e3).toISOString()})}});
  expect((await readLovemallReview(db,id))?.review.ready).toBe(true);expect(await eligible()).toBe(1);
  expect((await db.product.findUniqueOrThrow({where:{id}})).status).toBe("HIDDEN");
  // Explicit synthetic operator action only; no auto publication.
  expect(await requestLovemallPublication(id)).toMatchObject({state:"active"});
  expect((await db.product.findUniqueOrThrow({where:{id}})).status).toBe("ACTIVE");
 });
 it("actual 3,000-row catalogue imports five and preserves all existing identities",async()=>{
   const start=await db.product.count();const rows=Array.from({length:3000-start},(_,i)=>({id:"capacity-"+i,name:"CAPACITY QA "+i,brand:"QA",sku:"C"+i,description:"no source",categorySlug:"batch-leaf",basePrice:0,status:i%2?"HIDDEN":"ACTIVE"}));
   await db.product.createMany({data:rows});
   const before=await db.product.findMany({select:{id:true,name:true,sku:true,status:true},orderBy:{id:"asc"}});
   expect(before.length).toBe(3000);const data=Array.from({length:5},(_,i)=>item("81004"+i));const p=await preview(data);expect(p.readyCount).toBe(5);mockImages();const r=await commitVerifiedLovemallImport(data,p.token);expect(r).toMatchObject({saved:5,total:3005});if(!("saved" in r))throw Error(r.error);
   const ids=new Set(r.inserted.map(x=>x.id));const after=await db.product.findMany({select:{id:true,name:true,sku:true,status:true},orderBy:{id:"asc"}});expect(after.filter(x=>!ids.has(x.id))).toEqual(before);
 });
 it("blocks over-five commit and empty input; image count bound before download",async()=>{
  for(const d of [[],Array.from({length:6},(_,i)=>item("81002"+i)),[{...item("810030"),mainImages:Array.from({length:20},(_,i)=>"https://0625.co.kr/web/product/q"+i+".png")}]])expect(await previewVerifiedLovemallImport(d)).toHaveProperty("error");
 });
});
