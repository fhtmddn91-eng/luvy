import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db",()=>({db:{}}));
import { designateLovemall, evaluateLovemallPublication, parseLovemallVerification, validLovemallVerification, type LovemallProduct, type LovemallVerification } from "./lovemallPublishGuard";
const link="https://0625.co.kr/product/detail.html?product_no=2000";
const source=(raw=800,retail=1000,name="QA neutral item")=>designateLovemall("상품명: "+name+"\n공급가: "+raw+"원\n권장판매가: "+retail+"원\n[러브몰 참고가] "+raw+"원 (매입가)\n[원본] "+link);
const p:LovemallProduct={id:"qa",status:"HIDDEN",publishRequestedAt:null,name:"QA neutral item",brand:"기타 브랜드",sku:"A901",description:source(),sourceId:"lovemall:2000",sourceUrl:link,basePrice:1000,priceTiers:[{minQty:1,unitPrice:1000}],options:[]};
const proof:LovemallVerification={v:2,pricePolicy:"RETAIL_CAP",wholesale:1000,net:68,margin:.068,productId:p.id,checkedAt:new Date(Date.now()-48*3600e3).toISOString(),supplierNo:"2000",actualName:p.name,rawSupply:800,recommendedRetail:1000,optionPolicy:"NONE",nameReview:[]};
const evalGuard=(record:LovemallVerification|null=proof,product:LovemallProduct=p)=>evaluateLovemallPublication(product,[product],record);
describe("publication receipt retains narrow price exception",()=>{
 it("only exact v2 cap is ready and survives static age; v1/absent, arbitrary margin and invalid receipts held",()=>{
  expect(evalGuard()).toMatchObject({ready:true,exceptionRecorded:true,expectedWholesale:1000,price:{policy:"RETAIL_CAP",net:68,margin:.068,retailEqual:true}});
  expect(parseLovemallVerification(JSON.stringify(proof))).toEqual(proof);
  const v1:LovemallVerification={v:1,productId:p.id,checkedAt:proof.checkedAt,supplierNo:"2000",actualName:p.name,rawSupply:800,recommendedRetail:1000,optionPolicy:"NONE",nameReview:[]};
  expect(validLovemallVerification(v1)).toBe(true);
  expect(evalGuard(v1).ready).toBe(false);expect(evalGuard(null).ready).toBe(false);
  for(const patch of [{wholesale:900},{net:69},{margin:.07},{rawSupply:876},{recommendedRetail:900},{actualName:"TENGA QA"},{pricePolicy:"TARGET_15"},{unknown:"x"}]){
   const bad={...proof,...patch} as LovemallVerification;
   expect(validLovemallVerification(bad)).toBe(false);expect(parseLovemallVerification(JSON.stringify(bad))).toBeNull();expect(evalGuard(bad).ready).toBe(false);
  }
 });
 it("mismatch or arbitrary local prices and other existing guards remain held",()=>{
   for(const patch of [{basePrice:1100},{priceTiers:[{minQty:1,unitPrice:900}]},{priceTiers:[{minQty:2,unitPrice:1000}]},{description:source(801)},{sourceId:"lovemall:2010"},{name:"Different"},{brand:"TENGA"},{sku:null},{options:[{name:"추가",unitPrice:0,stock:0,trackStock:false,sortOrder:0,active:true}]}])
      expect(evalGuard(proof,{...p,...patch}).ready).toBe(false);
   const alias={...p,id:"old",sku:"A902",name:"Other",sourceId:null};
   expect(evaluateLovemallPublication(p,[p,alias],proof).reasons.join()).toContain("중복");
   const receipt=JSON.stringify({v:1,productId:p.id,supplierNo:"2000",checkedAt:new Date().toISOString(),state:"SOLD_OUT"});
   expect(evaluateLovemallPublication(p,[p],proof,receipt).ready).toBe(false);
 });
});
