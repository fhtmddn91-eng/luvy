import { describe, expect, it, vi } from "vitest";
vi.mock("server-only",()=>({}));
vi.mock("@/lib/db",()=>({db:{}}));
import { planVerifiedLovemallBatch, type BatchCatalogRow, type VerifiedLovemallInput } from "./lovemallBatchPlan";
const now=Date.parse("2026-12-28T10:40:00.000Z");
const cats=[{slug:"costume",active:true,parentSlug:null},{slug:"maid",active:true,parentSlug:"costume"},{slug:"off",active:false,parentSlug:"costume"}];
function item(no="2000", name="테스트 제품"):VerifiedLovemallInput{return {sourceNo:no,sourceUrl:"https://0625.co.kr/product/detail.html?product_no="+no,name,rawSupply:9500,recommendedRetail:27900,sourceCategory:"코스튬",categorySlug:"maid",optionPolicy:"GENERAL_ONLY",checkedAt:new Date(now).toISOString(),available:true,rightsConfirmed:true,mainImages:["https://ecimg.cafe24img.com/test-main.jpg"],detailImages:["https://ecimg.cafe24img.com/test-detail.jpg"]}}
function row(sku:string|null="A522",sourceId:string|null=null,description="",name="다른 상품"):BatchCatalogRow{return {id:"old",name,sku,sourceId,sourceUrl:"",description}}
const plan=(items:unknown,rows:BatchCatalogRow[]=[],floor=0)=>planVerifiedLovemallBatch(items,rows,cats,now,floor);
describe("verified Lovemall batch plan — read only",()=>{
 it("uses VAT margin, ascending never-recycled SKU, and leaves input unchanged",()=>{
  const x=[item(),item("2001","새 상품")],rows=[row("A522"),row("A510")],before=JSON.stringify({x,rows});
  const p=plan(x,rows,530);expect(p[0]).toMatchObject({ready:true,sku:"A531",paidCost:10450,wholesale:13400});expect(p[1]).toMatchObject({ready:true,sku:"A532"});expect(JSON.stringify({x,rows})).toBe(before);
 });
 it("blocks note-only duplicate even if hidden or different name",()=>expect(plan([item()],[row(null,null,"[원본] https://0625.co.kr/product/detail.html?product_no=2000")])[0]).toMatchObject({ready:false,reasons:["기존/배치 원본번호 중복"]}));
 it("blocks all duplicate source IDs in import batch",()=>expect(plan([item(),item("2000","다른 상품")]).every(r=>!r.ready)).toBe(true));
 it("blocks same-name normalization matches",()=>expect(plan([item()],[row(null,null,""," 테스트  제품 " )])[0].ready).toBe(false));
 it("holds whitespace/punctuation-only near-name variants, preserves true size distinctions",()=>{expect(plan([item("2000","테스트-제품")],[row(null,null,"","테스트 제품")])[0].ready).toBe(false);expect(plan([item("2000","테스트 10P")],[row(null,null,"","테스트 3P")])[0].ready).toBe(true)});
 it("blocks source URL mismatch and non-supplier URL",()=>{for(const url of ["https://0625.co.kr/product/detail.html?product_no=9999","https://evil.example/product/detail.html?product_no=2000"])expect(plan([{...item(),sourceUrl:url}])[0].ready).toBe(false)});
 it("blocks special and unexpected categories, inactive and nonleaf destination",()=>{for(const patch of [{sourceCategory:"특별공급"},{sourceCategory:""},{sourceUrl:"https://0625.co.kr/product/qa/2000/category/73/display/1/"},{categorySlug:"costume"},{categorySlug:"off"}])expect(plan([{...item(),...patch}])[0].ready).toBe(false)});
 it("blocks unavailable, unconfirmed rights, non-general options and old/future receipts",()=>{for(const patch of [{available:false},{rightsConfirmed:false},{optionPolicy:"COLOR"},{checkedAt:new Date(now-86400001).toISOString()},{checkedAt:new Date(now+61000).toISOString()}])expect(plan([{...item(),...patch}])[0].ready).toBe(false)});
 it("blocks missing and non-whitelisted, credentialed, non-HTTPS images",()=>{for(const patch of [{detailImages:[]},{mainImages:["https://evil.com/x"]},{mainImages:["http://ecimg.cafe24img.com/a"]},{detailImages:["https://x@y.cafe24img.com/a"]}])expect(plan([{...item(),...patch}])[0].ready).toBe(false)});
 it("only caps new verified imports with positive net, exact original retail, and no hidden override input",()=>{
   const input={...item(),rawSupply:800,recommendedRetail:1000};
   expect(plan([input])[0]).toMatchObject({ready:true,paidCost:880,wholesale:1000,pricePolicy:"RETAIL_CAP",margin:.068,net:68,retailEqual:true,targetWholesale:1200,input});
   expect(plan([{...input,recommendedRetail:1049}])[0]).toMatchObject({ready:true,wholesale:1000,retailEqual:false});
   for(const patch of [{rawSupply:876},{recommendedRetail:900},{recommendedRetail:99},{rawSupply:-1},{status:"ACTIVE"},{wholesale:50},{pricePolicy:"RETAIL_CAP"},{rightsConfirmed:false},{available:false},{categorySlug:"off"},{optionPolicy:"COLOR"},{name:"TENGA QA"},{name:"텐가 QA"}])
      expect(plan([{...input,...patch}])[0].ready).toBe(false);
   expect(plan([input],[row(null,"lovemall:2000")])[0].ready).toBe(false);
   expect(plan([{...input,sourceUrl:"https://0625.co.kr/product/detail.html?product_no=9999"}])[0].ready).toBe(false);
 });
 it("rejects oversized or empty batch and complete-catalog overflow",()=>{expect(()=>plan([])).toThrow();expect(()=>plan(Array(21).fill(item()))).toThrow();expect(()=>plan([item()],Array(5001).fill(row()))).toThrow()});
 it("permits actual no-option item and computes over 3000",()=>{const rows=Array.from({length:3000},(_,i)=>({...row("A"+(i+1)),id:"p"+i}));expect(plan([{...item(),optionPolicy:"NONE"}],rows)[0]).toMatchObject({ready:true,sku:"A3001"})});
 it("holds next row at bounded capacity rather than truncating identities",()=>{const rows=Array.from({length:4999},(_,i)=>({...row("A"+(i+1)),id:"p"+i}));const p=plan([item(),item("2001","새 상품")],rows);expect(p[0].ready).toBe(true);expect(p[1]).toMatchObject({ready:false,reasons:["카탈로그 한도 초과"]})});
});

describe("miscellaneous direct root only",()=>{
 const misc={slug:"miscellaneous",active:true,parentSlug:null};
 const src="https://0625.co.kr/product/qa/2000/category/83/display/1/";
 const r={...item(),sourceCategory:"기타용품",sourceUrl:src,categorySlug:misc.slug,optionPolicy:"NONE"};
 const pc=(patch:Record<string,unknown>={},c=[...cats,misc],rows:BatchCatalogRow[]=[])=>planVerifiedLovemallBatch([{...r,...patch}],rows,c,now,530)[0];
 it("only exact misc proof registers and preserves original retail",()=>{expect(pc()).toMatchObject({ready:true,sku:"A531",input:{recommendedRetail:27900,categorySlug:"miscellaneous"}})});
 it("no generic root bypass and all existing guards still run",()=>{
  for(const p of [{sourceCategory:"SM"},{sourceUrl:item().sourceUrl},{sourceUrl:src.replace("/83/","/73/")},{categorySlug:"costume"},{rightsConfirmed:false},{available:false},{optionPolicy:"COLOR"},{mainImages:[]},{recommendedRetail:1},{name:"TENGA QA"}])expect(pc(p).ready).toBe(false);
  expect(pc({},[...cats,misc,{slug:"sub",active:false,parentSlug:misc.slug}]).ready).toBe(false);
  expect(pc({},[...cats,{...misc,active:false}]).ready).toBe(false);
  expect(pc({},[...cats,misc],[row(null,"lovemall:2000")]).ready).toBe(false);
 });
});
