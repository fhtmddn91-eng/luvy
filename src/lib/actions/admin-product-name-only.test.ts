import { beforeEach,describe,expect,it,vi } from "vitest";
import { IMPORTED_GENERIC_NAME as old } from "@/lib/productNameCorrection";
const m=vi.hoisted(()=>({
 auth:vi.fn(),transaction:vi.fn(),refresh:vi.fn(),state:{products:[] as any[],logs:[] as any[]},calls:[] as any[],auditFailAt:"",conflictAt:""
}));
vi.mock("@/lib/auth",()=>({requireAdmin:m.auth}));
vi.mock("@/lib/db",()=>({db:{$transaction:m.transaction}}));
vi.mock("next/cache",()=>({revalidatePath:m.refresh}));
import { applyProductNames, previewProductNames,type NamePreview } from "./admin-product-name-only";
const row=(id:string)=>({productId:id,expectedOldName:old,newName:"QA "+id});
const snap=()=>structuredClone(m.state);
async function plan(ids:string[]){
 const r=await previewProductNames(ids.map(row));if(!("previews" in r))throw Error(JSON.stringify(r));return r.previews;
}
beforeEach(()=>{
 m.auth.mockReset().mockResolvedValue({id:"qa-admin",companyName:"QA",email:"qa@example.invalid",role:"ADMIN"});m.refresh.mockReset();
 m.state.products=["p1","p2"].map(id=>({id,name:old,description:"[상품 정보]\n상품명: QA "+id+"\n사이즈: FREE",status:"HIDDEN",basePrice:0,publishRequestedAt:null,
 brand:"QA",sku:id,stock:0,trackStock:false,categorySlug:"qa",assets:[{id:"asset-"+id}],options:[{id:"opt-"+id}],priceTiers:[{unitPrice:100}]}));
 m.state.logs=[];m.calls=[];m.auditFailAt="";m.conflictAt="";
 m.transaction.mockReset().mockImplementation(async(work,opts)=>{
   expect(opts).toEqual({isolationLevel:"Serializable",timeout:20000});
   const draft=snap();
   const tx={
     product:{
       findUnique:async({where}:any)=>draft.products.find(p=>p.id===where.id)||null,
       updateMany:async(args:any)=>{
         m.calls.push(args);
         const p=draft.products.find(p=>Object.entries(args.where).every(([k,v])=>p[k]===v));
         if(!p||p.id===m.conflictAt)return {count:0};
         expect(Object.keys(args.data)).toEqual(["name"]);
         p.name=args.data.name;return {count:1};
       }
     },
     auditLog:{create:async({data}:any)=>{if(data.targetId===m.auditFailAt)throw Error("audit");draft.logs.push(data);}}
   };
   const result=await work(tx);m.state=draft;return result;
 });
});
describe("name correction mock server action",()=>{
 it("preview only; commit writes only name and exact audit",async()=>{
   const before=snap(),p=await plan(["p1","p2"]);expect(m.state).toEqual(before);expect(m.calls).toHaveLength(0);
   expect(p.map(x=>x.detailHash)).toEqual([expect.stringMatching(/^[a-f0-9]{64}$/),expect.stringMatching(/^[a-f0-9]{64}$/)]);
   expect(await applyProductNames(p)).toEqual({savedCount:2});
   expect(m.state.products).toEqual(before.products.map(prod=>({...prod,name:"QA "+prod.id})));
   expect(m.state.logs).toHaveLength(2);expect(m.state.logs[0]).toMatchObject({action:"PRODUCT_NAME_ONLY",actorId:"qa-admin",targetId:"p1",meta:JSON.stringify(p[0])});
   const saved=snap();expect(await applyProductNames(p)).toHaveProperty("error");expect(m.state).toEqual(saved);
 });
 it.each([["newName","forged"],["expectedOldName","different"],["productId","unknown"],["newName","<script>"]])("invalid %s held",async(k,v)=>{
   const prior=snap();expect(await previewProductNames([{...row("p1"),[k]:v}])).toHaveProperty("error");expect(m.state).toEqual(prior);
 });
 it("unexpected fields, duplicate IDs and >30 rejected before DB",async()=>{
   expect(await previewProductNames([{...row("p1"),price:1} as any])).toHaveProperty("error");
   expect(await previewProductNames([row("p1"),row("p1")])).toHaveProperty("error");
   expect(await previewProductNames(Array.from({length:31},(_,i)=>row("p"+i)))).toHaveProperty("error");
   expect(m.transaction).not.toHaveBeenCalled();
 });
 it.each([{status:"ACTIVE"},{basePrice:5},{publishRequestedAt:new Date()}])("eligibility changes before preview",async changes=>{
   Object.assign(m.state.products[0],changes);const before=snap();expect(await previewProductNames([row("p1")])).toMatchObject({error:expect.stringContaining("숨김")});expect(m.state).toEqual(before);
 });
 it.each([{name:"already corrected"},{description:"상품명: QA p2\n상품명: other"},{description:"상품명: QA p2\nchanged detail"}, {status:"ACTIVE"},{basePrice:3},{publishRequestedAt:new Date()}])("stale second row rolls back first",async changes=>{
   const p=await plan(["p1","p2"]);Object.assign(m.state.products[1],changes);const before=snap();
   expect(await applyProductNames(p)).toMatchObject({error:expect.stringContaining("p2")});expect(m.state).toEqual(before);
 });
 it("audit failure and conditional conflict roll back all writes",async()=>{
   const p=await plan(["p1","p2"]),before=snap();m.auditFailAt="p2";
   expect(await applyProductNames(p)).toHaveProperty("error");expect(m.state).toEqual(before);
   m.auditFailAt="";m.conflictAt="p2";expect(await applyProductNames(p)).toHaveProperty("error");expect(m.state).toEqual(before);
 });
 it("forged hash, forged name, extra keys, duplicate preview held",async()=>{
   const p=await plan(["p1","p2"]),before=snap();expect(await applyProductNames([{...p[0],detailHash:"a".repeat(64)}])).toHaveProperty("error");
   expect(await applyProductNames([{...p[0],newName:"forged"}])).toHaveProperty("error");
   expect(await applyProductNames([{...p[0],stock:7} as any])).toHaveProperty("error");
   expect(await applyProductNames([p[0],p[0]])).toHaveProperty("error");expect(m.state).toEqual(before);
 });
 it("admin required for both entries",async()=>{
   m.auth.mockRejectedValue(Error("DENIED"));
   await expect(previewProductNames([row("p1")])).rejects.toThrow("DENIED");
   await expect(applyProductNames([] as NamePreview[])).rejects.toThrow("DENIED");
   expect(m.transaction).not.toHaveBeenCalled();
 });
 it("cache refresh failure does not misreport committed save",async()=>{
   const p=await plan(["p1"]);m.refresh.mockImplementation(()=>{throw Error("cache")});
   expect(await applyProductNames(p)).toEqual({savedCount:1});expect(m.state.logs).toHaveLength(1);
 });
});
