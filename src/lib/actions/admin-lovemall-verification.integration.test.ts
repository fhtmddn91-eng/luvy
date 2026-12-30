import { afterAll,beforeAll,describe,expect,it,vi } from "vitest";
const config=vi.hoisted(()=>{const url=process.env.LOVEMALL_GUARD_TEST_URL;return {url,ok:url==="postgresql://guard_qa@127.0.0.1:55498/postgres?schema=public"};});
const auth=vi.hoisted(()=>({allowed:true}));
const mirrorCalls=vi.hoisted(()=>vi.fn(async()=>({images:[{url:"/qa.png",bytes:3}],failures:[]})));
vi.mock("@/lib/auth",()=>({requireAdmin:async()=>{if(!auth.allowed)throw Error("DENIED");return{id:"qa",role:"ADMIN",email:"qa@example.invalid",companyName:"QA"};}}));
vi.mock("next/cache",()=>({revalidatePath:()=>{}}));
vi.mock("next/navigation",()=>({redirect:(url:string)=>{throw Error("REDIRECT:"+url);}}));
vi.mock("@/lib/audit",()=>({audit:async()=>{}}));
vi.mock("@/lib/storage",()=>({saveImageUpload:async()=>{throw Error("NO_EXTERNAL_UPLOAD");},deleteImageUpload:async()=>{},deleteUploadIfUnused:async()=>{}}));
vi.mock("@/lib/imageTranslate",()=>({hasHanzi:()=>false,IMAGE_MODEL:"qa",translateImageAuto:async()=>{throw Error("NO_EXTERNAL_IMAGE_TRANSLATION");}}));
vi.mock("@/lib/import/mirror",()=>({mirrorImages:mirrorCalls}));
vi.mock("@/lib/import/translate",()=>({retranslateName:async()=>null,asIsDraft:(d:{rawTitle:string;sourceUrl:string})=>({name:d.rawTitle,description:"[원본] "+d.sourceUrl,categorySlug:"qa-guard",translated:true}),translateDraft:async()=>{throw Error("NO_EXTERNAL_TRANSLATION");}}));
vi.mock("@/lib/db",async()=>{const{PrismaClient}=await import("@prisma/client");return{db:config.ok?new PrismaClient({datasourceUrl:config.url}):null};});
import {db} from "@/lib/db";
import {createProduct,setProductStatus,updateProduct} from "./admin-products";
import {saveLovemallVerification} from "./admin-lovemall-verification";
import {readLovemallReview,isLovemallScoped,lovemallSourceClaims,lovemallVerificationKey,lovemallCatalogIdentities,findLovemallSourceConflict} from "@/lib/lovemallPublishGuard";
import {runImport} from "@/lib/import/pipeline";
import {promoteIfReady} from "@/lib/import/translateAssets";
import {suggestedWholesale} from "@/lib/hiddenCatalogRules";
import {supplierAvailabilityKey} from "@/lib/adminSupplierAvailability";
import {SUPPLIER_LINK_PILOT_MARKER as MARKER} from "@/lib/supplierLinkPilot";
import {publicDescription} from "@/lib/productDescription";
import {previewHiddenCatalog} from "./admin-hidden-catalog-rules";
import {previewSupplierAvailability,applySupplierAvailability} from "./admin-supplier-availability";
import {previewVerifiedGeneralPacking} from "./admin-verified-general-packing";
import {ADMIN_CATALOG_MAX_ROWS} from "@/lib/catalogCapacity";

const RAW=2345,RETAIL=9900,WHOLESALE=suggestedWholesale(Math.ceil(RAW*11/10))!.sale;
const src=(n:string)=>"https://0625.co.kr/product/detail.html?product_no="+n;
const notes=(name:string,n:string)=>"상품명: "+name+"\n권장판매가: "+RETAIL+"원\n공급가: "+RAW+"원\n[원본] "+src(n)+"\n[러브몰 참고가] "+RAW+"원 (매입가)\n"+MARKER;
const no=(i:number)=>String(970000000+i),id=(i:number)=>"qa-guard-"+i,title=(i:number)=>"QA-SYNTHETIC-"+i;
const supplier=(i:number)=>({id:id(i),name:title(i),sku:"QA-GUARD-"+i,brand:"기타 브랜드",categorySlug:"qa-guard",status:"HIDDEN",description:notes(title(i),no(i)),sourceId:"lovemall:"+no(i),sourceUrl:src(no(i)),basePrice:RETAIL,stock:0,trackStock:false,priceTiers:{create:{minQty:1,unitPrice:WHOLESALE}}});
const general={name:"일반포장",unitPrice:0,stock:0,trackStock:false,sortOrder:0,active:true};
const row=(i:number)=>db.product.findUniqueOrThrow({where:{id:id(i)},include:{priceTiers:true,options:true}});
const check=async(i:number)=>{const r=await readLovemallReview(db,id(i));if(!r)throw Error("no review");return r.review;};
const form=(i:number,policy="NONE",sameNames:string[]=[],distinct=false)=>{
 const f=new FormData();
 for(const[k,v]of Object.entries({supplierNo:no(i),actualName:title(i),rawSupply:String(RAW),recommendedRetail:String(RETAIL),optionPolicy:policy,checkedAt:"2026-12-28T11:00",confirmed:"yes",nameReview:JSON.stringify([...sameNames].sort())}))f.set(k,v);
 if(distinct)f.set("distinctNameReviewed","yes");return f;
};
const editor=(name:string,sku:string,description:string,scoped=false,status="ACTIVE")=>{
 const f=new FormData();for(const[k,v]of Object.entries({name,sku,description,status,brand:"기타 브랜드",categorySlug:"qa-guard",basePrice:String(RETAIL),tierMinQty:"1",tierUnitPrice:String(WHOLESALE)}))f.set(k,v);
 if(scoped)f.set("lovemall","on");return f;
};
const payload=(n:string,u=n)=>({site:"lovemall",url:src(u),extracted:{productNo:n,title:"QA IMPORT",price:RAW,mainImages:["https://0625.co.kr/qa.png"]}});
describe("scope and private evidence",()=>{
 it("only explicit identity; conflicting claims retained; supplier source/price notes private",()=>{
  expect(isLovemallScoped({description:"일반 수동상품"})).toBe(false);
  expect(isLovemallScoped({sourceUrl:"https://pinkboxb2b.com/product/x"})).toBe(false);
  expect(isLovemallScoped({sourceUrl:src("123")})).toBe(true);
  expect(isLovemallScoped({description:MARKER})).toBe(true);
  expect([...lovemallSourceClaims({sourceUrl:src("123"),description:"[원본] "+src("456")})].sort()).toEqual(["123","456"]);
  const text=publicDescription(notes("QA","123"),true);
  for(const fragment of [src("123"),"공급가:","[러브몰 참고가]",MARKER])expect(text).not.toContain(fragment);
 });
});
describe.skipIf(!config.ok)("actual isolated supplier publication",()=>{
 beforeAll(async()=>{
  expect(await db.product.count()).toBe(0);await db.category.create({data:{slug:"qa-guard",name:"QA"}});
  for(let i=1;i<=10;i++){
   const data=supplier(i);
   if([2,3,6].includes(i))await db.product.create({data:{...data,options:{create:general}}});
   else if(i===4)await db.product.create({data:{...data,priceTiers:{create:{minQty:1,unitPrice:WHOLESALE+100}}}});
   else if(i===5)await db.product.create({data:{...data,sourceUrl:src("123")}});
   else if(i===7)await db.product.create({data:{...data,status:"ACTIVE",description:MARKER,sourceUrl:"",sourceId:null}});
   else if(i===8)await db.product.create({data:{...data,publishRequestedAt:new Date("2026-12-27T10:00:00Z")}});
   else await db.product.create({data});
  }
  await db.product.create({data:{...supplier(11),description:"[원본] "+src(no(9)),sourceId:null,sourceUrl:"",name:"Other previous manual product"}});
  await db.product.create({data:{...supplier(12),name:title(10),description:"일반 수동상품",sourceId:null,sourceUrl:"",status:"ACTIVE"}});
 });
 afterAll(async()=>await db?.$disconnect());
 it("designated manual is hidden and sticky; unrelated manual creation/activation unchanged",async()=>{
  await expect(createProduct({},editor("QA missing source","QA-MISSING","",true))).rejects.toThrow("REDIRECT:");
  const h=await db.product.findUniqueOrThrow({where:{sku:"QA-MISSING"}});
  expect(h.status).toBe("HIDDEN");expect(h.description).toContain(MARKER);
  await setProductStatus(h.id,"ACTIVE");expect((await db.product.findUniqueOrThrow({where:{id:h.id}})).status).toBe("HIDDEN");
  expect((await readLovemallReview(db,h.id))?.review.reasons.join(" ")).toContain("원본번호");
  await expect(updateProduct(h.id,{},editor("QA missing source","QA-MISSING",""))).rejects.toThrow("REDIRECT:");
  const still=await db.product.findUniqueOrThrow({where:{id:h.id}});expect(still.status).toBe("HIDDEN");expect(still.description).toContain(MARKER);
  await expect(createProduct({},editor(title(10),"QA-UNRELATED","일반 수동상품"))).rejects.toThrow("REDIRECT:");
  const u=await db.product.findUniqueOrThrow({where:{sku:"QA-UNRELATED"}});expect(u.status).toBe("ACTIVE");
  await setProductStatus(u.id,"HIDDEN");await setProductStatus(u.id,"ACTIVE");expect((await db.product.findUniqueOrThrow({where:{id:u.id}})).status).toBe("ACTIVE");
 });
 it("explicit no-option/general attestation required; own0 is not soldout, only status moves",async()=>{
  const before=await row(1);await setProductStatus(id(1),"ACTIVE");expect(await row(1)).toEqual(before);
  auth.allowed=false;await expect(saveLovemallVerification(id(1),{},form(1))).rejects.toThrow("DENIED");auth.allowed=true;
  expect(await saveLovemallVerification(id(1),{},form(1))).toHaveProperty("saved");expect(await row(1)).toEqual(before);
  expect((await check(1)).ready).toBe(true);await setProductStatus(id(1),"ACTIVE");expect((await row(1)).status).toBe("ACTIVE");expect((await row(1)).stock).toBe(0);expect((await row(1)).options).toEqual([]);
  expect(await saveLovemallVerification(id(2),{},form(2,"GENERAL_ONLY"))).toHaveProperty("saved");await setProductStatus(id(2),"ACTIVE");expect((await row(2)).status).toBe("ACTIVE");expect((await row(2)).options[0]).toMatchObject(general);
 });
 it("wrong option/price and mismatched source remain hidden",async()=>{
  const before=await row(3);expect(await saveLovemallVerification(id(3),{},form(3))).toMatchObject({error:expect.stringContaining("무옵션")});await setProductStatus(id(3),"ACTIVE");expect(await row(3)).toEqual(before);
  expect(await saveLovemallVerification(id(4),{},form(4))).toMatchObject({error:expect.stringContaining("도매가")});expect(await saveLovemallVerification(id(5),{},form(5))).toMatchObject({error:expect.stringContaining("원본번호")});
  await setProductStatus(id(4),"ACTIVE");await setProductStatus(id(5),"ACTIVE");expect((await row(4)).status).toBe("HIDDEN");expect((await row(5)).status).toBe("HIDDEN");
 });
 it("supplier soldout blocks verified receipt; clear separate; existing ACTIVE unaffected",async()=>{
  expect(await saveLovemallVerification(id(6),{},form(6,"GENERAL_ONLY"))).toHaveProperty("saved");const before=await row(6);
  const key=supplierAvailabilityKey(id(6));const r={v:1,productId:id(6),supplierNo:no(6),checkedAt:"2026-12-28T02:00:00.000Z",state:"SOLD_OUT"};
  await db.setting.create({data:{key,value:JSON.stringify(r)}});await setProductStatus(id(6),"ACTIVE");expect(await row(6)).toEqual(before);expect((await check(6)).reasons.join(" ")).toContain("품절");
  const input=[{id:id(6),sourceNo:no(6)}];
  const time="2026-12-28T03:00:00.000Z";
  const preview=await previewSupplierAvailability(input,"CLEAR",time);
  if(!preview.rows)throw Error(preview.error);
  expect(await applySupplierAvailability(input,"CLEAR",time,preview.token)).toMatchObject({saved:1,restocked:[{id:id(6)}]});
  expect(await row(6)).toEqual(before); // dynamic check cannot auto-activate
  expect((await check(6)).ready).toBe(true); // old original receipt still valid
  await setProductStatus(id(6),"ACTIVE");expect((await row(6)).status).toBe("ACTIVE");
  const existing=await row(7);await setProductStatus(id(7),"ACTIVE");expect(await row(7)).toEqual(existing);
 });
 it("legacy background sell reservation cannot activate, explicit blocked request clears reservation",async()=>{
  const before=await row(8);expect(before.publishRequestedAt).not.toBeNull();expect(await promoteIfReady(id(8))).toBe(false);expect(await row(8)).toEqual(before);
  await setProductStatus(id(8),"ACTIVE");expect((await row(8)).status).toBe("HIDDEN");expect((await row(8)).publishRequestedAt).toBeNull();
 });
 it("exact duplicate source including manual note alias, conflicting payload, unique import hidden",async()=>{
  expect(await saveLovemallVerification(id(9),{},form(9))).toMatchObject({error:expect.stringContaining("중복")});
  expect(await createProduct({},editor("Another QA","QA-DUPE",notes("Another QA",no(9)),true))).toMatchObject({error:expect.stringContaining("이미")});
  mirrorCalls.mockClear();const duplicate=await runImport(payload(no(9)));expect(duplicate.ok).toBe(false);expect(duplicate.productId).toBeTruthy();
  const mismatch=await runImport(payload(no(20),no(21)));expect(mismatch.ok).toBe(false);expect(mismatch.message).toContain("불일치");expect(mirrorCalls).not.toHaveBeenCalled();
  const fresh=await runImport(payload(no(22)));expect(fresh.ok).toBe(true);const imported=await db.product.findUniqueOrThrow({where:{id:fresh.productId!}});expect(imported.status).toBe("HIDDEN");expect(imported.description).toContain(MARKER);
  await setProductStatus(imported.id,"ACTIVE");expect((await db.product.findUniqueOrThrow({where:{id:imported.id}})).status).toBe("HIDDEN");
 });
 it("same-name candidates are warning not identity, exact reviewed list required and new candidate invalidates receipt",async()=>{
  const candidates=(await check(10)).nameMatches.map(r=>r.id).sort();expect(candidates.length).toBeGreaterThanOrEqual(1);
  expect(await saveLovemallVerification(id(10),{},form(10))).toMatchObject({error:expect.stringContaining("동일 상품명")});
  expect(await saveLovemallVerification(id(10),{},form(10,"NONE",candidates))).toMatchObject({error:expect.stringContaining("직접 대조")});
  expect(await saveLovemallVerification(id(10),{},form(10,"NONE",candidates,true))).toHaveProperty("saved");
  await setProductStatus(id(10),"ACTIVE");expect((await row(10)).status).toBe("ACTIVE");expect((await row(12)).status).toBe("ACTIVE");
  await db.product.create({data:{...supplier(13),name:title(10),description:"별도 수동",sourceId:null,sourceUrl:"",status:"ACTIVE"}});
  await setProductStatus(id(10),"HIDDEN");await setProductStatus(id(10),"ACTIVE");
  expect((await row(10)).status).toBe("HIDDEN");expect((await check(10)).reasons.join(" ")).toContain("동일 상품명");expect(await db.setting.findUnique({where:{key:lovemallVerificationKey(id(10))}})).not.toBeNull();
 });

 it("checks the entire 3,000-item catalogue, late manual aliases, and safe previews without writes",async()=>{
  const start=Date.now();
  const target=await db.product.create({data:supplier(31)});
  const original=await row(31);
  const filler=(k:number)=>({id:"zz-qa-scale-"+String(k).padStart(6,"0"),name:"QA scale "+k,sku:"SCALE-QA-"+k,brand:"기타 브랜드",categorySlug:"qa-guard",stock:0,trackStock:false,status:k%2===0?"ACTIVE":"HIDDEN",basePrice:100,description:"QA synthetic unrelated",sourceUrl:"",sourceId:null});
  const n=3000-await db.product.count();
  expect(n).toBeGreaterThan(2000);
  const records=Array.from({length:n},(_,i)=>filler(i));
  records[n-1].description="[원본] "+src(no(31));
  await db.product.createMany({data:records});
  const identities=await lovemallCatalogIdentities(db);
  expect(identities).toHaveLength(3000);
  const last=records[n-1].id;
  expect(identities.at(-1)?.id).toBe(last);
  expect((await findLovemallSourceConflict(db,no(31),target.id))?.id).toBe(last);
  expect((await check(31)).reasons.join(" ")).toContain("중복");
  const input=[{id:target.id,sourceNo:no(31)}];
  const packing=await previewVerifiedGeneralPacking(input);
  expect(packing).toMatchObject({count:0,held:1});
  const stock=await previewSupplierAvailability(input,"SOLD_OUT","2026-12-28T02:00:00.000Z");
  expect(stock).toMatchObject({count:0,held:1});
  expect(await previewHiddenCatalog()).toMatchObject({total:3000});
  expect(await row(31)).toEqual(original);
  await db.product.update({where:{id:last},data:{description:"QA synthetic unrelated"}});
  expect(await findLovemallSourceConflict(db,no(31),target.id)).toBeNull();
  expect(await saveLovemallVerification(id(31),{},form(31))).toHaveProperty("saved");
  expect((await check(31)).ready).toBe(true);
  expect(await row(31)).toEqual(original);
  const before=await db.product.findUniqueOrThrow({where:{id:records[0].id}});
  const overflow=ADMIN_CATALOG_MAX_ROWS+1-await db.product.count();
  await db.product.createMany({data:Array.from({length:overflow},(_,i)=>filler(n+i))});
  expect(await db.product.count()).toBe(5001);
  await expect(lovemallCatalogIdentities(db)).rejects.toThrow("범위를 초과");
  expect(await previewVerifiedGeneralPacking(input)).toHaveProperty("error");
  expect(await previewSupplierAvailability(input,"SOLD_OUT","2026-12-28T02:00:00.000Z")).toHaveProperty("error");
  expect(await previewHiddenCatalog()).toHaveProperty("error");
  expect(await row(31)).toEqual(original);
  expect(await db.product.findUniqueOrThrow({where:{id:records[0].id}})).toEqual(before);
  console.info("QA scale 3000/full previews + 5001 fail closed:",Date.now()-start,"ms");
 },120000);
});
