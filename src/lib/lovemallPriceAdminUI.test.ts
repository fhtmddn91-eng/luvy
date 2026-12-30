import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/actions/admin-lovemall-batch",()=>({previewVerifiedLovemallImport:vi.fn(),commitVerifiedLovemallImport:vi.fn()}));
vi.mock("@/lib/actions/admin-lovemall-verification",()=>({saveLovemallVerification:vi.fn()}));
vi.mock("next/navigation",()=>({useRouter:()=>({refresh:vi.fn()})}));
import { VerifiedLovemallPreviewTable } from "@/components/admin/VerifiedLovemallImport";
import { LovemallVerificationPanel } from "@/components/admin/LovemallVerificationPanel";
import { calculateLovemallPricing } from "./lovemallPricing";
import { calculateLovemallSizes } from "./lovemallSizePricing";
const cap=calculateLovemallPricing(880,1000)!;
describe("admin price exception disclosure",()=>{
 it("actual preview table displays cap, positive margin/net, retail-equality warning and preserves source retail",()=>{
  const plan=[{sourceNo:"2000",ready:true,reasons:[],sku:"A901",input:{sourceNo:"2000",sourceUrl:"https://0625.co.kr/product/detail.html?product_no=2000",name:"QA",rawSupply:800,recommendedRetail:1000,sourceCategory:"코스튬",categorySlug:"maid",optionPolicy:"NONE",checkedAt:new Date().toISOString(),available:true,rightsConfirmed:true,mainImages:["a"],detailImages:["b"]},wholesale:1000,paidCost:880,net:68,margin:.068,pricePolicy:"RETAIL_CAP",retailEqual:true,targetWholesale:1200}] as const;
  const html=renderToStaticMarkup(React.createElement(VerifiedLovemallPreviewTable,{plan:JSON.parse(JSON.stringify(plan))}));
  expect(html).toContain("저마진 예외");expect(html).toContain("순이익 68원");expect(html).toContain("6.80%");expect(html).toContain("거래처 판매차익 0원");expect(html).toContain("1000 / 1000");
 });
 it("actual admin verification form displays same deterministic amounts and recorded vs unrecorded exception",()=>{
  const review={ready:true,reasons:[],supplierNo:"2000",actualName:"QA",rawSupply:800,recommendedRetail:1000,expectedWholesale:1000,price:cap,exceptionRecorded:true,record:null,nameMatches:[]};
  const html=renderToStaticMarkup(React.createElement(LovemallVerificationPanel,{productId:"qa",review}));
  expect(html).toContain("저마진 예외 기록 확인");expect(html).toContain("계산 순이익: 68원");expect(html).toContain("6.80%");expect(html).toContain("거래처 판매차익 0원");
  const held=renderToStaticMarkup(React.createElement(LovemallVerificationPanel,{productId:"qa",review:{...review,ready:false,exceptionRecorded:false}}));
  expect(held).toContain("기존 상품 임의 적용 불가");
 });
});

it("size preview and admin verification show each exact variant and explicit selected price evidence",()=>{
 const sizeProof={axis:"사이즈",singleAxisConfirmed:true as const,packageCompositionConfirmed:true as const,options:[{label:"S",additionalSupply:0,selectedRawSupply:800,available:true as const},{label:"M",additionalSupply:20,selectedRawSupply:820,available:true as const}]};
 const sizePricing=calculateLovemallSizes(800,1000,sizeProof)!;
 const p=sizePricing.representative.price;
 const plan=[{sourceNo:"2000",ready:true,reasons:[],sku:"A901",input:{sourceNo:"2000",name:"QA",recommendedRetail:1000,mainImages:["a"],detailImages:["b"]},wholesale:1000,paidCost:902,net:p.net,margin:p.margin,pricePolicy:p.policy,retailEqual:true,targetWholesale:p.targetSale,sizePricing}];
 const html=renderToStaticMarkup(React.createElement(VerifiedLovemallPreviewTable,{plan:JSON.parse(JSON.stringify(plan))}));
 for(const expected of ["S · 원본 추가 0원","M · 원본 추가 20원","선택 공급가 820원","도매가 1,000원","저마진 예외","도매가 = 권장가"])expect(html).toContain(expected);
 const review={ready:true,reasons:[],supplierNo:"2000",actualName:"QA",rawSupply:800,recommendedRetail:1000,expectedWholesale:1000,price:p,exceptionRecorded:true,record:{checkedAt:new Date().toISOString(),optionPolicy:"SIZE" as const,sizeProof},sizePricing,sizeRecorded:true,nameMatches:[]};
 const edit=renderToStaticMarkup(React.createElement(LovemallVerificationPanel,{productId:"qa",review}));
 for(const expected of ["사이즈 2개","M · 선택 공급가 820원","name=\"sizeProof\"","name=\"sizeConfirmed\"","검증된 신규 사이즈 옵션 재확인"])expect(edit).toContain(expected);
});
