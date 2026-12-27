import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const product = { id: "p1", categorySlug: "old", basePrice: 0, stock: 0,
    name: "fixture", sku: null, status: "HIDDEN", trackStock: false,
    images: ["main","detail"], options: [{id:"o1",price:7}], priceTiers:[{minQty:1,unitPrice:30}],
    memberships: ["old","extra"] };
  const state = { product, logs: [] as any[] };
  return { state, admin: vi.fn(), transaction: vi.fn(), auditFail: false, writeFail: false,
    conflict: false, revalidate: vi.fn(), updateArgs: [] as any[], txOptions: [] as any[] };
});

vi.mock("@/lib/auth", () => ({ requireAdmin: m.admin }));
vi.mock("next/cache", () => ({ revalidatePath: m.revalidate }));
vi.mock("@/lib/db", () => ({ db: { $transaction: m.transaction } }));
import { previewProductCategory, applyProductCategory, type CategoryPreview } from "./admin-product-category-only";

const categories: Record<string,{active:boolean,parent:null|{active:boolean}}> = {
 old:{active:true,parent:null}, extra:{active:true,parent:null},
 new:{active:true,parent:{active:true}}, hidden:{active:false,parent:null},
 "hidden-parent":{active:true,parent:{active:false}}
};
const known = () => structuredClone(m.state.product);
const snapshot = () => structuredClone(m.state);
async function preview(target = "new", id = "p1") {
  const result = await previewProductCategory(id,target);
  if (!("preview" in result)) throw Error(JSON.stringify(result));
  return result.preview;
}
beforeEach(() => {
  m.admin.mockReset().mockResolvedValue({id:"admin-test",role:"ADMIN",companyName:"QA",email:"test"});
  m.revalidate.mockReset();
  m.state.product = { id:"p1",categorySlug:"old",basePrice:0,stock:0,name:"fixture",
    sku:null,status:"HIDDEN",trackStock:false,images:["main","detail"],
    options:[{id:"o1",price:7}],priceTiers:[{minQty:1,unitPrice:30}],memberships:["old","extra"] };
  m.state.logs = []; m.writeFail=false; m.auditFail=false; m.conflict=false; m.updateArgs=[];m.txOptions=[];
  m.transaction.mockReset().mockImplementation(async (work, opts) => {
    m.txOptions.push(opts);
    const draft = structuredClone(m.state);
    const p = draft.product;
    const tx = {
      product:{
        findUnique:async ({where}:any)=>where.id===p.id ? {
          categorySlug:p.categorySlug,categories:p.memberships.map(categorySlug=>({categorySlug}))
        }:null,
        updateMany:async (args:any)=>{
          m.updateArgs.push(args);
          if (m.conflict || args.where.id!==p.id || args.where.categorySlug!==p.categorySlug) return {count:0};
          if (Object.keys(args.data).join()!=="categorySlug") throw Error("unsafe mutation");
          p.categorySlug=args.data.categorySlug;return {count:1};
        }
      },
      category:{findUnique:async ({where}:any)=>categories[where.slug]??null},
      productCategory:{
        deleteMany:async ({where}:any)=>{
          if (where.productId!==p.id)throw Error("wrong product");
          p.memberships=p.memberships.filter(s=>!where.categorySlug.in.includes(s));
        },
        createMany:async ({data}:any)=>{
          if (m.writeFail)throw Error("write fail");
          if (data.some((r:any)=>r.productId!==p.id))throw Error("wrong product");
          p.memberships.push(...data.map((r:any)=>r.categorySlug));
        },
      },
      auditLog:{create:async ({data}:any)=>{if(m.auditFail)throw Error("audit fail");draft.logs.push(data);}},
    };
    const result = await work(tx); m.state.product=draft.product;m.state.logs=draft.logs;return result;
  });
});
describe("admin category-only write path",()=>{
 it("dry-run has no writes and computes exact old/new membership",async()=>{
   const before=snapshot();
   expect(await preview()).toEqual({productId:"p1",oldPrimary:"old",oldMemberships:["extra","old"],newPrimary:"new",newMemberships:["extra","new"]});
   expect(m.state).toEqual(before);expect(m.updateArgs).toEqual([]);expect(m.revalidate).not.toHaveBeenCalled();
 });
 it("zero-price hidden product changes only category and records atomic audit",async()=>{
   const old=known();const p=await preview();
   expect(await applyProductCategory(p)).toEqual({saved:true});
   expect(m.state.product).toEqual({...old,categorySlug:"new",memberships:["extra","new"]});
   expect(m.updateArgs).toEqual([{where:{id:"p1",categorySlug:"old"},data:{categorySlug:"new"}}]);
   expect(m.state.logs).toHaveLength(1);expect(m.state.logs[0]).toMatchObject({actorId:"admin-test",actorRole:"ADMIN",action:"PRODUCT_CATEGORY_ONLY",targetId:"p1",meta:JSON.stringify(p)});
   expect(m.txOptions).toEqual([{isolationLevel:"Serializable"},{isolationLevel:"Serializable"}]);expect(m.revalidate).toHaveBeenCalledOnce();
 });
 it("positive price active status preserved",async()=>{
   m.state.product.basePrice=15000;m.state.product.status="ACTIVE";
   const old=known();await applyProductCategory(await preview());
   expect(m.state.product).toEqual({...old,categorySlug:"new",memberships:["extra","new"]});
 });
 it("selected extra becomes primary without duplicate",async()=>{
   expect(await applyProductCategory(await preview("extra"))).toEqual({saved:true});
   expect(m.state.product.memberships).toEqual(["extra"]);
 });
 it("repairs missing old primary join while preserving extras",async()=>{
   m.state.product.memberships=["extra"];
   expect(await applyProductCategory(await preview("old"))).toEqual({saved:true});
   expect(m.state.product.memberships).toEqual(["extra","old"]);
 });
 it("no-op blocked without audit or writes",async()=>{
   expect(await previewProductCategory("p1","old")).toHaveProperty("error");
   expect(m.updateArgs).toEqual([]);expect(m.state.logs).toEqual([]);
 });
 it.each(["unknown","hidden","hidden-parent"])("rejects unavailable target %s",async(target)=>{
   expect(await previewProductCategory("p1",target)).toHaveProperty("error");
   expect(m.updateArgs).toEqual([]);
 });
 it("rejects missing product",async()=>{
   expect(await previewProductCategory("unknown","new")).toHaveProperty("error");
   expect(m.updateArgs).toEqual([]);
 });
 it("rejects malformed input before DB",async()=>{
   expect(await previewProductCategory("p1"," new")).toHaveProperty("error");
   expect(await applyProductCategory(null as unknown as CategoryPreview)).toHaveProperty("error");
   expect(m.transaction).not.toHaveBeenCalled();
 });
 it("requires admin for preview and apply, before DB",async()=>{
   m.admin.mockRejectedValue(Error("DENIED"));
   await expect(previewProductCategory("p1","new")).rejects.toThrow("DENIED");
   await expect(applyProductCategory({} as CategoryPreview)).rejects.toThrow("DENIED");
   expect(m.transaction).not.toHaveBeenCalled();
 });
 it("stale old primary is rejected",async()=>{
   const p=await preview();m.state.product.categorySlug="extra";const before=snapshot();
   expect(await applyProductCategory(p)).toHaveProperty("error");expect(m.state).toEqual(before);
 });
 it("stale extra category selection rejected",async()=>{
   const p=await preview();m.state.product.memberships.push("hidden");const before=snapshot();
   expect(await applyProductCategory(p)).toHaveProperty("error");expect(m.state).toEqual(before);
 });
 it("tampered new memberships rejected",async()=>{
   const p=await preview();const before=snapshot();p.newMemberships=["new"];
   expect(await applyProductCategory(p)).toHaveProperty("error");expect(m.state).toEqual(before);
 });
 it("conditional update conflict leaves original",async()=>{
   const p=await preview();m.conflict=true;const before=snapshot();
   expect(await applyProductCategory(p)).toHaveProperty("error");expect(m.state).toEqual(before);
 });
 it("join write failure rolls back primary and audit",async()=>{
   const p=await preview();m.writeFail=true;const before=snapshot();
   expect(await applyProductCategory(p)).toHaveProperty("error");expect(m.state).toEqual(before);
 });
 it("audit failure rolls back primary and joins",async()=>{
   const p=await preview();m.auditFail=true;const before=snapshot();
   expect(await applyProductCategory(p)).toHaveProperty("error");expect(m.state).toEqual(before);
 });
 it("replay after successful save rejected and no duplicate audit",async()=>{
   const p=await preview();await applyProductCategory(p);const before=snapshot();
   expect(await applyProductCategory(p)).toHaveProperty("error");expect(m.state).toEqual(before);
 });
 it("cache error neither reports false DB failure nor replays writes",async()=>{
   const p=await preview();m.revalidate.mockImplementation(()=>{throw Error("cache")});
   expect(await applyProductCategory(p)).toEqual({saved:true});expect(m.state.logs).toHaveLength(1);
 });
});
