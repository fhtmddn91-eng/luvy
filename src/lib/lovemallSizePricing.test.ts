import { describe, expect, it } from "vitest";
import { calculateLovemallSizes } from "./lovemallSizePricing";
import { calculateLovemallPricing } from "./lovemallPricing";
const o=(label:string,additionalSupply=0,base=9500)=>({label,additionalSupply,selectedRawSupply:base+additionalSupply,available:true});
const proof=(options:unknown[]=[o("S"),o("M",1000),o("L",2000)])=>({axis:"사이즈",singleAxisConfirmed:true,packageCompositionConfirmed:true,options});
describe("verified native single-axis size pricing",()=>{
 it("preserves exact native order, labels, selected supply and absolute sale prices",()=>{
  const p=calculateLovemallSizes(9500,27900,proof([o("L",2000),o("S"),o("M",1000)]))!;
  expect(p.baseWholesale).toBe(13400);expect(p.variants.map(v=>v.label)).toEqual(["L","S","M"]);
  expect(p.variants.map(v=>v.price)).toEqual([11500,9500,10500].map(x=>calculateLovemallPricing(Math.ceil(x*11/10),27900)));
  expect(p.variants.map(v=>v.unitPrice)).toEqual([p.variants[0].price.sale,0,p.variants[2].price.sale]);
 });
 it("no phantom base if each native option costs extra",()=>{
  const p=calculateLovemallSizes(9500,27900,proof([o("S",1000),o("M",2000)]))!;
  expect(p.baseWholesale).toBe(p.variants[0].price.sale);expect(p.baseWholesale).toBeGreaterThan(13400);
 });
 it("supports equal base prices, each positive cap and non-100 source retail",()=>{
  for(const retail of [1000,1049]){
   const p=calculateLovemallSizes(800,retail,proof([o("S",0,800),o("M",20,800)]))!;
   expect(p.baseWholesale).toBe(1000);expect(p.variants.every(v=>v.unitPrice===0&&v.price.policy==="RETAIL_CAP"&&v.price.net>0)).toBe(true);
   expect(p.representative.label).toBe("M");expect(p.representative.price.retailEqual).toBe(retail===1000);
  }
 });
 it.each([
  ["missing", null],["empty",proof([])],["axis", {...proof(),axis:"색상"}],
  ["multi",{...proof(),singleAxisConfirmed:false}],["composition",{...proof(),packageCompositionConfirmed:false}],
  ["duplicate",proof([o("S"),o("Ｓ")])],["placeholder",proof([o("선택")])],["mixed",proof([o("S/Red")])],
  ["missing native",proof([{label:"S",additionalSupply:0,available:true}])],
  ["mismatch",proof([{...o("S"),selectedRawSupply:9499}])],["negative",proof([o("M",-1)])],
  ["unavailable",proof([{...o("S"),available:false}])],["extra key",proof([{...o("M"),unitPrice:1}])],
  ["too many",proof(Array.from({length:21},(_,i)=>o("size"+i)))],
  ["no positive net",proof([o("S"),o("M",30000)])],
 ])("holds entire product for %s",(_label,p)=>expect(calculateLovemallSizes(9500,27900,p)).toBeNull());
});
