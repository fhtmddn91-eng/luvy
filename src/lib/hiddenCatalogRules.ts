import { detailProductName } from "./productNameCorrection";
import { hasSupplierLinkPilot, pilotSupplierLink, SUPPLIER_LINK_PILOT_MARKER } from "./supplierLinkPilot";

export const HIDDEN_BRAND = "기타 브랜드";
export const RULESET = "LUVY-11-2026-12-27-v1";
type Tier = {id:string; minQty:number; unitPrice:number};
export type RuleRow = {
 id:string; name:string; brand:string; sku:string|null; status:string; publishRequestedAt:string|null;
 categorySlug:string; description:string; image:string; basePrice:number; stock:number; trackStock:boolean;
 sourceUrl:string; sourceId:string|null; priceTiers:Tier[];
 options:{id:string;name:string;unitPrice:number;trackStock:boolean;stock:number;active:boolean}[];
 categories:{categorySlug:string}[];
 assets:{id:string;kind:string;url:string;translateStatus:string|null}[];
};
export type RuleCategory = {slug:string;parentSlug:string|null;active:boolean};
export type RulePlan = {
 id:string; name:string; nextName:string; oldBrand:string; nextBrand:string; oldSku:string|null; nextSku:string|null;
 status:string; pending:string|null; category:string; categoryMemberships:string[]; assetCount:number; optionCount:number;
 sourceNo:string|null; sourceUrl:string|null; rawCost:number|null; paidCost:number|null; recommended:number|null;
 oldRetail:number; oldTiers:Tier[]; nextRetail:number; nextWholesale:number|null; net:number|null; margin:number|null;
 addLink:boolean; oldStock:number; oldTrackStock:boolean; holds:string[]; changed:boolean;
};
const rawNumber=(d:string,rx:RegExp)=>{
 const m=[...d.matchAll(rx)].map(x=>Number(x[1].replaceAll(",","")));
 return m.length&&new Set(m).size===1&&Number.isSafeInteger(m[0])&&m[0]>0&&m[0]<=100_000_000?m[0]:null;
};
export function marginAt(paid:number,sale:number){
 const pg=Math.round(sale*0.033),vat=Math.round((sale-paid)/11),pre=sale-paid-pg-vat,reserve=Math.round(pre*0.1),net=pre-reserve;
 return {net,margin:net/sale,pg,vat,reserve};
}
export function suggestedWholesale(paid:number){
 if(!Number.isSafeInteger(paid)||paid<=0||paid>100_000_000)return null;
 // LUVY domestic workbook: tax-invoice VAT credit, zero packing/shipping/other, PG 3.3%, income reserve 10%, target 15%, no safety buffer, ceil 100.
 const min=Math.ceil((paid-paid/11)/((1-.033-1/11)-.15/.9));
 let sale=Math.ceil(min/100)*100;
 while(marginAt(paid,sale).margin<.15) sale+=100;
 return {sale,...marginAt(paid,sale)};
}
const candidateLink=(p:RuleRow)=>pilotSupplierLink({...p,description:hasSupplierLinkPilot(p.description)?p.description:p.description+"\n"+SUPPLIER_LINK_PILOT_MARKER});
export function planHiddenCatalog(rows:RuleRow[],cats:RuleCategory[]):RulePlan[]{
 const sourceCounts=new Map<string,number>(), skuCounts=new Map<string,number>();
 const links=new Map(rows.map(r=>[r.id,candidateLink(r)]));
 for(const r of rows){
  const no=links.get(r.id)?.productNo;
  if(no)sourceCounts.set(no,(sourceCounts.get(no)??0)+1);
  if(r.sku)skuCounts.set(r.sku.toUpperCase(),(skuCounts.get(r.sku.toUpperCase())??0)+1);
 }
 let skuNext=1+Math.max(0,...rows.map(r=>/^A(\d+)$/i.test(r.sku??"")?Number(r.sku!.slice(1)):0).filter(n=>Number.isSafeInteger(n)&&n<1_000_000));
 const catMap=new Map(cats.map(c=>[c.slug,c]));
 return rows.filter(r=>r.status==="HIDDEN").map(r=>{
  const holds:string[]=[];
  const linked=links.get(r.id)??null, sourceValid=!!linked&&(sourceCounts.get(linked.productNo)??0)===1;
  if(!sourceValid)holds.push(linked?"도매처 원본번호 중복":"도매처 주소/번호 확인 필요");
  const actualName=sourceValid?detailProductName(r.description):null;
  if(!actualName)holds.push("원본 실제 상품명 확인 필요");
  let nextSku=r.sku;
  if(r.sku && (skuCounts.get(r.sku.toUpperCase())??0)>1)holds.push("기존 품번 중복 확인 필요");
  if(!r.sku && sourceValid){
   while(skuCounts.has("A"+skuNext))skuNext++;
   if(skuNext<1_000_000){nextSku="A"+skuNext++;skuCounts.set(nextSku,1);}
   else holds.push("신규 품번 범위 확인 필요");
  }else if(!r.sku)holds.push("신규 품번 원본 확인 필요");
  const cat=catMap.get(r.categorySlug);
  if(!cat?.active||cat.parentSlug&&catMap.get(cat.parentSlug)?.active!==true||cats.some(c=>c.active&&c.parentSlug===r.categorySlug)||!r.categories.some(c=>c.categorySlug===r.categorySlug))
   holds.push("세부 카테고리 확인 필요");
  if(!r.image&&!r.assets.some(a=>a.kind==="MAIN"&&a.url))holds.push("대표 이미지 확인 필요");
  if(!r.assets.some(a=>a.kind==="DETAIL"&&a.url))holds.push("상세 이미지 확인 필요");
  if(r.assets.some(a=>a.translateStatus&&!["VERIFIED","NO_FOREIGN_TEXT"].includes(a.translateStatus)))holds.push("이미지 검수 상태 확인 필요");
  // Do not infer source options from an empty local option list. Existing option rows and extra prices are never written.
  if(r.options.length)holds.push("옵션/추가금 개별 확인 필요");
  else holds.push("원본 무옵션 여부 최종 대조 필요");
  if(r.stock!==0||r.trackStock)holds.push("자체재고/추적 상태 확인 필요");
  const rawCost=sourceValid?linked!.listedSupply:null,paidCost=sourceValid?linked!.estimatedPaid:null;
  const rec=sourceValid?rawNumber(r.description,/^\s*권장판매가[ \t]*[:：][ \t]*([\d,]+)원[ \t]*$/gm):null;
  const proposed=paidCost?suggestedWholesale(paidCost):null;
  const singleTier=r.priceTiers.length===0||r.priceTiers.length===1&&r.priceTiers[0].minQty===1;
  const canPrice=!!(sourceValid&&actualName&&rawCost&&paidCost&&rec&&proposed&&proposed.sale<=rec&&singleTier&&!r.options.length);
  if(!rawCost||!rec)holds.push("원본 공급가/권장가 불명확");
  if(proposed&&rec&&proposed.sale>rec)holds.push("목표 마진 도매가가 권장가 초과");
  if(!singleTier)holds.push("기존 수량별 도매가 확인 필요");
  if(canPrice)holds.push("VAT증빙·실지급액/배송비 및 원본 최신가격 최종 확인");
  if(r.publishRequestedAt)holds.push("이전 판매전환 예약 제거 대상");
  const nextRetail=canPrice?rec!:r.basePrice;
  const nextWholesale=canPrice?proposed!.sale:null;
  const nextName=actualName??r.name;
  const addLink=sourceValid&&!hasSupplierLinkPilot(r.description);
  const changed=!!(r.brand!==HIDDEN_BRAND||r.name!==nextName||r.sku!==nextSku||r.basePrice!==nextRetail||nextWholesale!==null&&(r.priceTiers.length===0||r.priceTiers[0].unitPrice!==nextWholesale)||addLink||r.publishRequestedAt);
  return {id:r.id,name:r.name,nextName,oldBrand:r.brand,nextBrand:HIDDEN_BRAND,oldSku:r.sku,nextSku,status:r.status,pending:r.publishRequestedAt,category:r.categorySlug,categoryMemberships:r.categories.map(c=>c.categorySlug),assetCount:r.assets.length,optionCount:r.options.length,sourceNo:sourceValid?linked!.productNo:null,sourceUrl:sourceValid?linked!.url:null,rawCost,paidCost,recommended:rec,oldRetail:r.basePrice,oldTiers:r.priceTiers,nextRetail,nextWholesale,net:canPrice?proposed!.net:null,margin:canPrice?proposed!.margin:null,addLink,oldStock:r.stock,oldTrackStock:r.trackStock,holds,changed};
 });
}
