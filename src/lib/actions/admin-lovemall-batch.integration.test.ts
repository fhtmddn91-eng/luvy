import {beforeAll,afterAll,afterEach,describe,expect,it,vi} from "vitest";
const config=vi.hoisted(()=>{const url=process.env.LOVEMALL_BATCH_TEST_URL;return {url,ok:url==="postgresql://guard_qa@127.0.0.1:55498/postgres?schema=batch_qa"};});
const state=vi.hoisted(()=>({allowed:true,actor:"QA"}));
vi.mock("@/lib/auth",()=>({requireAdmin:async()=>{if(!state.allowed)throw Error("DENIED");return{id:state.actor,role:"ADMIN",email:"qa@example.invalid",companyName:"QA"};}}));
vi.mock("next/cache",()=>({revalidatePath:()=>{}}));
vi.mock("@/lib/db",async()=>{const{PrismaClient}=await import("@prisma/client");return{db:config.ok?new PrismaClient({datasourceUrl:config.url}):null};});
import {db} from "@/lib/db";
import {previewVerifiedLovemallImport,commitVerifiedLovemallImport} from "./admin-lovemall-batch";
import {readLovemallReview,lovemallVerificationKey} from "@/lib/lovemallPublishGuard";
import {hiddenReviewSnapshot} from "@/lib/adminHiddenReview";
import {publicDescription} from "@/lib/productDescription";
import {loadVerifiedLovemallImage,verifiedLovemallImageUrl} from "@/lib/import/lovemallBatchImages";
import type {VerifiedLovemallInput} from "@/lib/import/lovemallBatchPlan";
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
