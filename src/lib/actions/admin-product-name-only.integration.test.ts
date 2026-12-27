import { beforeAll,afterAll,describe,expect,it,vi } from "vitest";
import { IMPORTED_GENERIC_NAME as old } from "@/lib/productNameCorrection";
const auth=vi.hoisted(()=>vi.fn().mockResolvedValue({id:"qa-name-admin",companyName:"QA",email:"qa@example.invalid",role:"ADMIN"}));
vi.mock("@/lib/auth",()=>({requireAdmin:auth}));vi.mock("next/cache",()=>({revalidatePath:vi.fn()}));
import {db} from "@/lib/db";
import {previewProductNames,applyProductNames} from "./admin-product-name-only";
const enabled=process.env.LUVY_NAME_LOCAL_TEST==="1" && process.env.DATABASE_URL==="postgresql://name_test@127.0.0.1:55441/postgres?schema=public";
const prefix="qa-name-1227-",ids=Array.from({length:43},(_,i)=>prefix+String(i).padStart(2,"0"));
const include={categories:{orderBy:{categorySlug:"asc" as const}},priceTiers:true,options:true,assets:true};
const read=(id:string)=>db.product.findUniqueOrThrow({where:{id},include});
const all=()=>db.product.findMany({where:{id:{startsWith:prefix}},orderBy:{id:"asc"},include});
const audits=()=>db.auditLog.count({where:{actorId:"qa-name-admin",targetId:{startsWith:prefix}}});
const row=(id:string)=>({productId:id,expectedOldName:old,newName:"QA "+id});
async function plan(ids:string[]){
 const p=await previewProductNames(ids.map(row));if(!("previews" in p))throw Error(JSON.stringify(p));return p.previews;
}
describe.skipIf(!enabled)("name-only actual local PostgreSQL",()=>{
 beforeAll(async()=>{
  await db.auditLog.deleteMany({where:{actorId:"qa-name-admin",targetId:{startsWith:prefix}}});
  await db.product.deleteMany({where:{id:{startsWith:prefix}}});
  await db.category.deleteMany({where:{slug:{startsWith:prefix}}});
  const primary=prefix+"primary",extra=prefix+"extra";
  await db.category.createMany({data:[primary,extra].map(slug=>({slug,name:slug}))});
  for(const id of ids)await db.product.create({data:{id,name:old,brand:"QA",sku:id,
    description:"[상품 정보]\n상품명: QA "+id+"\n사이즈: FREE\n[원본] https://example.invalid",
    image:"/qa.png",basePrice:0,status:"HIDDEN",trackStock:false,stock:0,publishRequestedAt:null,sourceUrl:"https://example.invalid",sourceId:id,
    categorySlug:primary,categories:{create:[{categorySlug:primary},{categorySlug:extra}]},
    priceTiers:{create:{minQty:1,unitPrice:500}},options:{create:{name:"QA option",unitPrice:3,stock:0,active:false}},
    assets:{create:{kind:"MAIN",url:"/qa.png",bytes:5,translateStatus:"NEEDS_REVIEW"}}
  }});
 });
 afterAll(async()=>{
  await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS qa_name_audit_fail ON "AuditLog"');
  await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS qa_name_audit_fail()');await db.$disconnect();
 });
 it("actual 30-row preview no changes and batch updates only exact names; all relations preserved",async()=>{
  const before=await all(),count=await audits(),selected=ids.slice(0,30),p=await plan(selected);
  expect(await all()).toEqual(before);expect(await audits()).toBe(count);
  expect(await applyProductNames(p)).toEqual({savedCount:30});
  const expected=before.map(x=>selected.includes(x.id)?{...x,name:"QA "+x.id}:x);
  expect(await all()).toEqual(expected);expect(await audits()).toBe(count+30);
  const r=await db.auditLog.findFirstOrThrow({where:{targetId:ids[0]}});expect(r.action).toBe("PRODUCT_NAME_ONLY");
  expect(JSON.parse(r.meta)).toEqual(p[0]);expect(await applyProductNames(p)).toHaveProperty("error");
  expect(await all()).toEqual(expected);expect(await audits()).toBe(count+30);
 });
 it("changed detail even with same title, changed name, price/status/publication request roll back actual earlier row",async()=>{
  const [a,b]=ids.slice(30,32),original=await read(b),count=await audits();
  const variants=[{description:original.description+"\n새 메모"},{description:"상품명: forged"},{name:"already fixed"},{status:"ACTIVE"},{basePrice:10},{publishRequestedAt:new Date()}];
  for(const data of variants){
    const p=await plan([a,b]);await db.product.update({where:{id:b},data});const before=await all();
    expect(await applyProductNames(p)).toMatchObject({error:expect.stringContaining(b)});expect(await all()).toEqual(before);expect(await audits()).toBe(count);
    await db.product.update({where:{id:b},data:{description:original.description,name:old,status:"HIDDEN",basePrice:0,publishRequestedAt:null}});
  }
 });
 it("real SQL trigger audit failure rolls back entire batch",async()=>{
  const [a,b]=ids.slice(32,34),p=await plan([a,b]),before=await all(),count=await audits();
  await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION qa_name_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."targetId" = '${b}' THEN RAISE EXCEPTION 'QA audit failure'; END IF; RETURN NEW; END; $$`);
  await db.$executeRawUnsafe('CREATE TRIGGER qa_name_audit_fail BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION qa_name_audit_fail()');
  try{expect(await applyProductNames(p)).toHaveProperty("error");expect(await all()).toEqual(before);expect(await audits()).toBe(count);}
  finally{await db.$executeRawUnsafe('DROP TRIGGER qa_name_audit_fail ON "AuditLog"');}
 });
 it("forged detail or generic baseline, duplicate, oversize, unknown ID, malformed preview rejected",async()=>{
  const id=ids[34],before=await all(),count=await audits(),p=await plan([id]);
  expect(await previewProductNames([{...row(id),newName:"wrong"}])).toHaveProperty("error");
  expect(await previewProductNames([{...row(id),expectedOldName:"wrong"}])).toHaveProperty("error");
  expect(await previewProductNames([row(id),row(id)])).toHaveProperty("error");
  expect(await previewProductNames(ids.slice(0,31).map(row))).toHaveProperty("error");
  expect(await previewProductNames([row("missing")])).toHaveProperty("error");
  expect(await applyProductNames([{...p[0],detailHash:"0".repeat(64)}])).toHaveProperty("error");
  expect(await all()).toEqual(before);expect(await audits()).toBe(count);
 });
 it("missing/ambiguous/invalid title and ineligible product rejected in preview",async()=>{
  const id=ids[35],original=await read(id),count=await audits();
  for(const data of [{description:"no attribute"},{description:"상품명: QA "+id+"\n상품명: wrong"},{status:"ACTIVE"},{basePrice:1},{publishRequestedAt:new Date()}]){
   await db.product.update({where:{id},data});const prior=await all();
   expect(await previewProductNames([row(id)])).toHaveProperty("error");expect(await all()).toEqual(prior);expect(await audits()).toBe(count);
   await db.product.update({where:{id},data:{description:original.description,status:"HIDDEN",basePrice:0,publishRequestedAt:null}});
  }
 });
 it("admin gate on both actions",async()=>{
  auth.mockRejectedValueOnce(Error("DENIED"));await expect(previewProductNames([row(ids[36])])).rejects.toThrow("DENIED");
  auth.mockRejectedValueOnce(Error("DENIED"));await expect(applyProductNames([])).rejects.toThrow("DENIED");
 });
});
