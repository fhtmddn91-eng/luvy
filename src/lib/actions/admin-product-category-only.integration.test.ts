import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
const authorized = vi.hoisted(()=>vi.fn().mockResolvedValue({id:"qa-admin",companyName:"QA",email:"qa@example.invalid",role:"ADMIN"}));
vi.mock("@/lib/auth",()=>({requireAdmin:authorized}));
vi.mock("next/cache",()=>({revalidatePath:vi.fn()}));
import { db } from "@/lib/db";
import {previewProductCategory,applyProductCategory,previewProductCategories,applyProductCategories} from "./admin-product-category-only";

// Hard guard: tests only run on the explicitly initialized loopback-only scratch database.
const enabled=process.env.LUVY_CATEGORY_LOCAL_TEST==="1" &&
  process.env.DATABASE_URL==="postgresql://category_test@127.0.0.1:55439/postgres?schema=public";
const prefix="qa-cat-1227-";
const old=prefix+"old", extra=prefix+"extra", target=prefix+"new", other=prefix+"other", hidden=prefix+"hidden";
const ids=Array.from({length:40},(_,i)=>prefix+String(i).padStart(2,"0"));
const includes={categories:{orderBy:{categorySlug:"asc" as const}},priceTiers:true,options:true,assets:true};
const read=(id:string)=>db.product.findUniqueOrThrow({where:{id},include:includes});
const readMany=()=>db.product.findMany({where:{id:{startsWith:prefix}},orderBy:{id:"asc"},include:includes});
const auditCount=()=>db.auditLog.count({where:{actorId:"qa-admin",targetId:{startsWith:prefix}}});
const request=(id:string,newPrimary=target)=>({productId:id,expectedOldPrimary:old,newPrimary});
const plan=async(id:string,newPrimary=target)=>{
  const r=await previewProductCategory(id,newPrimary); if(!("preview" in r))throw Error(JSON.stringify(r));return r.preview;
};
const batch=async(rows:ReturnType<typeof request>[])=>{
  const r=await previewProductCategories(rows);if(!("previews" in r))throw Error(JSON.stringify(r));return r.previews;
};
describe.skipIf(!enabled)("category-only actual local PostgreSQL",()=>{
  beforeAll(async()=>{
    // All generated records have an explicit QA prefix in a dedicated temporary DB.
    await db.auditLog.deleteMany({where:{actorId:"qa-admin",targetId:{startsWith:prefix}}});
    await db.product.deleteMany({where:{id:{startsWith:prefix}}});
    await db.category.deleteMany({where:{slug:{startsWith:prefix}}});
    await db.category.createMany({data:[old,extra,target,other,hidden].map(slug=>({slug,name:slug,active:slug!==hidden}))});
    for(const id of ids) await db.product.create({data:{id,name:"Synthetic fixture "+id,brand:"QA",sku:id,
      description:"Preserve description",image:"/qa-fixture.png",basePrice:0,status:"HIDDEN",
      trackStock:false,stock:0,sourceUrl:"https://example.invalid/qa",sourceId:id,
      publishRequestedAt:null,categorySlug:old,categories:{create:[{categorySlug:old},{categorySlug:extra}]},
      priceTiers:{create:{minQty:2,unitPrice:500}},
      options:{create:{name:"QA option",unitPrice:17,stock:0,active:false}},
      assets:{create:{kind:"MAIN",url:"/qa-fixture.png",bytes:5,translateStatus:"NEEDS_REVIEW"}}
    }});
  });
  afterAll(async()=>{
    await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS qa_category_audit_fail ON "AuditLog"');
    await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS qa_category_audit_fail()');
    await db.$disconnect();
  });
  it("actual DB preview writes nothing; zero price/state/tier/option/asset unchanged and exact audit recorded",async()=>{
    const before=await read(ids[0]);const logCount=await auditCount();
    const p=await plan(ids[0]);expect(await read(ids[0])).toEqual(before);expect(await auditCount()).toBe(logCount);
    expect(await applyProductCategory(p)).toEqual({saved:true});
    const after=await read(ids[0]);const {categories:bc,categorySlug:bp,...rest}=before;
    const {categories:ac,categorySlug:ap,...preserved}=after;
    expect(preserved).toEqual(rest);expect(ap).toBe(target);
    expect(ac.map(x=>x.categorySlug)).toEqual([extra,target].sort());expect(await auditCount()).toBe(logCount+1);
    const audit=await db.auditLog.findFirstOrThrow({where:{targetId:ids[0]}});expect(JSON.parse(audit.meta)).toEqual(p);
    expect(await applyProductCategory(p)).toHaveProperty("error");expect(await auditCount()).toBe(logCount+1);
  });
  it("actual stale membership and unavailable category blocked",async()=>{
    const p=await plan(ids[1]);await db.productCategory.create({data:{productId:ids[1],categorySlug:other}});
    const before=await read(ids[1]);const count=await auditCount();
    expect(await applyProductCategory(p)).toHaveProperty("error");
    expect(await previewProductCategory(ids[1],hidden)).toHaveProperty("error");
    expect(await read(ids[1])).toEqual(before);expect(await auditCount()).toBe(count);
  });
  it("audit trigger failure rolls back actual primary/join mutation",async()=>{
    const p=await plan(ids[2]);const before=await read(ids[2]);const count=await auditCount();
    await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION qa_category_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."targetId" = '${ids[2]}' THEN RAISE EXCEPTION 'QA audit failure'; END IF; RETURN NEW; END; $$`);
    await db.$executeRawUnsafe('CREATE TRIGGER qa_category_audit_fail BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION qa_category_audit_fail()');
    try {
      expect(await applyProductCategory(p)).toHaveProperty("error");expect(await read(ids[2])).toEqual(before);expect(await auditCount()).toBe(count);
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER qa_category_audit_fail ON "AuditLog"');
    }
  });
  it("real 30-row batch atomic commit across all fixtures; no accidental fields",async()=>{
    const selected=ids.slice(3,33);const before=await readMany();const count=await auditCount();
    const p=await batch(selected.map(id=>request(id)));expect(await readMany()).toEqual(before);expect(await auditCount()).toBe(count);
    expect(await applyProductCategories(p)).toEqual({savedCount:30});expect(await auditCount()).toBe(count+30);
    const after=await readMany();
    for(let i=0;i<before.length;i++){
      const {categories:bcat,categorySlug:bprimary,...b}=before[i];
      const {categories:acat,categorySlug:aprimary,...a}=after[i];
      expect(a).toEqual(b);
      if(selected.includes(b.id)){expect(aprimary).toBe(target);expect(acat.map(x=>x.categorySlug)).toEqual([extra,target].sort());}
      else {expect(acat).toEqual(bcat);expect(aprimary).toBe(bprimary);}
    }
    expect(await applyProductCategories(p)).toHaveProperty("error");expect(await auditCount()).toBe(count+30);
  });
  it("real batch later stale row rolls back already attempted earlier product",async()=>{
    const p=await batch(ids.slice(33,35).map(id=>request(id)));
    await db.productCategory.create({data:{productId:ids[34],categorySlug:other}});
    const before=await readMany();const count=await auditCount();
    expect(await applyProductCategories(p)).toHaveProperty("error");
    expect(await readMany()).toEqual(before);expect(await auditCount()).toBe(count);
  });
  it("duplicate, >30, stale expected primary and forged membership rejected",async()=>{
    const before=await readMany(),count=await auditCount();
    expect(await previewProductCategories([request(ids[35]),request(ids[35])])).toHaveProperty("error");
    expect(await previewProductCategories(ids.slice(0,31).map(id=>request(id)))).toHaveProperty("error");
    expect(await previewProductCategories([{...request(ids[35]),expectedOldPrimary:other}])).toHaveProperty("error");
    const p=await batch(ids.slice(35,37).map(id=>request(id)));p[1].newMemberships=[target];
    expect(await applyProductCategories(p)).toHaveProperty("error");
    expect(await readMany()).toEqual(before);expect(await auditCount()).toBe(count);
  });
  it("bulk preview holds an active, priced, or publish-requested product; single preview remains available",async()=>{
    const id=ids[37], logCount=await auditCount();
    for(const changes of [{status:"ACTIVE"},{basePrice:100},{publishRequestedAt:new Date()}]){
      await db.product.update({where:{id},data:{status:"HIDDEN",basePrice:0,publishRequestedAt:null,...changes}});
      const before=await readMany();
      expect(await previewProductCategories([request(id)])).toMatchObject({error:expect.stringContaining("숨김")});
      expect(await previewProductCategory(id,target)).toHaveProperty("preview");
      expect(await readMany()).toEqual(before);expect(await auditCount()).toBe(logCount);
    }
    await db.product.update({where:{id},data:{status:"HIDDEN",basePrice:0,publishRequestedAt:null}});
  });
  it("bulk commit rechecks eligibility and rolls back earlier row if later row changed price/status/publish request after preview",async()=>{
    const selected=ids.slice(38,40),logCount=await auditCount();
    for(const changes of [{status:"ACTIVE"},{basePrice:100},{publishRequestedAt:new Date()}]){
      const p=await batch(selected.map(id=>request(id)));
      await db.product.update({where:{id:selected[1]},data:changes});
      const before=await readMany();
      expect(await applyProductCategories(p)).toMatchObject({error:expect.stringContaining("숨김")});
      expect(await readMany()).toEqual(before);expect(await auditCount()).toBe(logCount);
      await db.product.update({where:{id:selected[1]},data:{status:"HIDDEN",basePrice:0,publishRequestedAt:null}});
    }
  });
  it("auth denied on both bulk entry points",async()=>{
    authorized.mockRejectedValueOnce(Error("DENIED"));await expect(previewProductCategories([request(ids[37])])).rejects.toThrow("DENIED");
    authorized.mockRejectedValueOnce(Error("DENIED"));await expect(applyProductCategories([])).rejects.toThrow("DENIED");
  });
});
