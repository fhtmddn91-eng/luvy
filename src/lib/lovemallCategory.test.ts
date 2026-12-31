import { describe, expect, it } from "vitest";
import { hasMiscSourceEvidence, makeMiscRootProof, validMiscRootProof, makeLovemallCategoryGate, validLovemallMembership, MISC_ROOT, MISC_SOURCE } from "./lovemallCategory";
const source="https://0625.co.kr/product/qa-example/987/category/83/display/1/";
const identity={productId:"p987",supplierNo:"987",actualName:"Synthetic QA"};
const proof=()=>makeMiscRootProof(identity,MISC_SOURCE,source);
const root={slug:MISC_ROOT,parentSlug:null,active:true};
const main={slug:"other",parentSlug:null,active:true};
const leaf={slug:"leaf",parentSlug:"other",active:true};
describe("explicit miscellaneous direct-root proof",()=>{
 it("allows only exact ordinary source listing path and exact source ID",()=>{
  expect(hasMiscSourceEvidence(MISC_SOURCE,source,"987")).toBe(true);
  for(const x of ["https://0625.co.kr/product/detail.html?product_no=987","https://0625.co.kr/product/qa/987/category/73/display/1/","https://0625.co.kr/product/qa/987/category/79/display/1/","https://0625.co.kr/product/qa/988/category/83/display/1/","https://0625.co.kr/product/qa/987/category/83/display/1/?product_no=123","https://evil.example/product/qa/987/category/83/display/1/","http://0625.co.kr/product/qa/987/category/83/display/1/"]) expect(hasMiscSourceEvidence(MISC_SOURCE,x,"987")).toBe(false);
  expect(hasMiscSourceEvidence("SM",source,"987")).toBe(false);
  expect(()=>makeMiscRootProof(identity,"SM",source)).toThrow();
 });
 it("valid proof is product, original number and name bound; malformed/copied proof fails",()=>{
  expect(validMiscRootProof(proof(),identity,"lovemall:987")).toBe(true);
  for(const bad of [null,"bad","{}",JSON.stringify({...JSON.parse(proof()),extra:true}),JSON.stringify({...JSON.parse(proof()),categorySlug:"other"}),JSON.stringify({...JSON.parse(proof()),sourceCategory:"SM"})]) expect(validMiscRootProof(bad,identity,"lovemall:987")).toBe(false);
  for(const other of [{...identity,productId:"x"},{...identity,supplierNo:"988"},{...identity,actualName:"changed"},null]) expect(validMiscRootProof(proof(),other,"lovemall:987")).toBe(false);
  expect(validMiscRootProof(proof(),identity,"lovemall:988")).toBe(false);
 });
 it("only active and childless actual root allowed; unrelated leaves unchanged",()=>{
  const gate=makeLovemallCategoryGate([root,main,leaf]);
  expect(gate(MISC_ROOT,true)).toBe(true); expect(gate(MISC_ROOT)).toBe(false);
  expect(gate("other",true)).toBe(false);expect(gate("leaf")).toBe(true);
  for(const cats of [[{...root,active:false},main,leaf],[{...root,parentSlug:"other"},main,leaf],[root,main,leaf,{slug:"child",parentSlug:MISC_ROOT,active:true}],[root,main,leaf,{slug:"child",parentSlug:MISC_ROOT,active:false}]]) expect(makeLovemallCategoryGate(cats)(MISC_ROOT,true)).toBe(false);
  expect(makeLovemallCategoryGate([root,{...main,active:false},leaf])("leaf")).toBe(false);
 });
 it("root must be sole membership; other leaves cannot smuggle root membership",()=>{
  const gate=makeLovemallCategoryGate([root,main,leaf]);
  const r={categorySlug:MISC_ROOT}, l={categorySlug:"leaf"};
  expect(validLovemallMembership(MISC_ROOT,[r],gate,true)).toBe(true);
  expect(validLovemallMembership(MISC_ROOT,[r],gate,false)).toBe(false);
  expect(validLovemallMembership(MISC_ROOT,[r,l],gate,true)).toBe(false);
  expect(validLovemallMembership(MISC_ROOT,[],gate,true)).toBe(false);
  expect(validLovemallMembership("leaf",[l,r],gate,true)).toBe(false);
  expect(validLovemallMembership("leaf",[l],gate,false)).toBe(true);
 });
});
