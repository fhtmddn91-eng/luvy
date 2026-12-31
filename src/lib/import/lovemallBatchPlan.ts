import "server-only";
import { assertCompleteCatalog, ADMIN_CATALOG_MAX_ROWS } from "@/lib/catalogCapacity";
import { exactLovemallLink, designateLovemall, lovemallSourceClaims } from "@/lib/lovemallPublishGuard";
import { validCheckedAt, validSupplierNo } from "@/lib/adminSupplierAvailability";
import { calculateLovemallPricing, isRestrictedLovemallExceptionName, type LovemallPricing } from "@/lib/lovemallPricing";
import { calculateLovemallSizes, type SizeProof, type LovemallSizePricing } from "@/lib/lovemallSizePricing";
import { sourceById } from "./sources";
import { MISC_ROOT, hasMiscSourceEvidence, makeLovemallCategoryGate } from "@/lib/lovemallCategory";

export const MAX_VERIFIED_IMPORT_BATCH = 20;
const STANDARD = new Map([["남성용품","77"],["여성용품","78"],["SM","79"],["러브젤","80"],["콘돔","81"],["코스튬","82"],["기타용품","83"]]);
const matchesCategory=(raw:unknown, category:string) => {
  try { const u=new URL(String(raw)); const path=u.pathname.match(/\/category\/(\d+)(?:\/|$)/)?.[1]; const queries=u.searchParams.getAll("cate_no"); return (!path||path===STANDARD.get(category))&&queries.every(q=>q===STANDARD.get(category))&&!u.hash; } catch {return false;}
};
const day = 24 * 60 * 60 * 1000;
const normal = (v:string) => v.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const compactName = (v:string) => normal(v).replace(/[\p{P}\p{S}\s]/gu,"");
const money = (n:unknown):n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= 90_000_000;
const clean = (v:unknown):v is string => typeof v === "string" && v === v.trim() && v.length > 0 && v.length <= 300 && !/[\r\n\x00-\x1f]/.test(v);
const allowedImage = (v:unknown) => {
  if (typeof v !== "string" || v.length > 2048) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password && !u.port &&
      !!sourceById("lovemall")?.imageHost.test(u.hostname) && !u.hash;
  } catch { return false; }
};
const validImages = (v:unknown):v is string[] => Array.isArray(v) && v.length > 0 && v.length <= 40 && new Set(v).size === v.length && v.every(allowedImage);
export type VerifiedLovemallInput = {
  sourceNo:string; sourceUrl:string; name:string; rawSupply:number; recommendedRetail:number;
  sourceCategory:string; categorySlug:string;
  checkedAt:string; available:true; rightsConfirmed:true; mainImages:string[]; detailImages:string[];
} & ({optionPolicy:"NONE"|"GENERAL_ONLY"} | {optionPolicy:"SIZE";sizeProof:SizeProof});
export type BatchCatalogRow = {id:string;name:string;sku:string|null;sourceId:string|null;sourceUrl:string;description:string};
export type BatchCategory = {slug:string;parentSlug:string|null;active:boolean};
type Entry = {sourceNo:string;reasons:string[]} & ({ready:false}|{ready:true;input:VerifiedLovemallInput;sku:string;wholesale:number;paidCost:number;net:number;margin:number;pricePolicy:LovemallPricing["policy"];targetWholesale:number;retailEqual:boolean;sizePricing:LovemallSizePricing|null});
const requestedKeys = ["sourceNo","sourceUrl","name","rawSupply","recommendedRetail","sourceCategory","categorySlug","optionPolicy","checkedAt","available","rightsConfirmed","mainImages","detailImages"].sort();

/**
 * Read-only planning. The planned SKU and collision result are advisory; a transactional
 * commit must recompute against a fresh complete catalog before writing any record.
 * No product, setting, or asset is created by this module and no input can choose a status.
 */
export function planVerifiedLovemallBatch(input:unknown, rows:BatchCatalogRow[], cats:BatchCategory[], now:number, highWaterFloor=0):Entry[]{
  assertCompleteCatalog(rows);
  if (!Array.isArray(input)||input.length<1||input.length>MAX_VERIFIED_IMPORT_BATCH) throw Error("한 번에 1~20개 상품만 검수할 수 있습니다.");
  if (!Number.isSafeInteger(highWaterFloor)||highWaterFloor<0||highWaterFloor>=999_999||!Number.isFinite(now)) throw Error("품번 기준 또는 현재 시각 오류");
  const sourceClaims=new Set<string>(), names=new Set<string>(), compactNames=new Set<string>(), skuClaims=new Set<string>();
  let next=highWaterFloor;
  for(const row of rows){
    for(const no of lovemallSourceClaims(row)) sourceClaims.add(no);
    names.add(normal(row.name)); compactNames.add(compactName(row.name));
    if(row.sku){
      const sku=row.sku.trim().toUpperCase(); skuClaims.add(sku);
      if(/^A\d+$/.test(sku)){const n=Number(sku.slice(1)); if(!Number.isSafeInteger(n)||n>=999_999)throw Error("품번 범위 확인 필요"); next=Math.max(next,n);}
    }
  }
  const sourceCounts=new Map<string,number>(), nameCounts=new Map<string,number>(), compactCounts=new Map<string,number>();
  for(const r of input){
    if(r&&typeof r==="object"&&validSupplierNo(r.sourceNo))sourceCounts.set(r.sourceNo,(sourceCounts.get(r.sourceNo)??0)+1);
    if(r&&typeof r==="object"&&clean(r.name)){nameCounts.set(normal(r.name),(nameCounts.get(normal(r.name))??0)+1); const k=compactName(r.name);compactCounts.set(k,(compactCounts.get(k)??0)+1);}
  }
  const categoryGate=makeLovemallCategoryGate(cats);
  let planned=0;
  return input.map((value):Entry=>{
    const r=value as VerifiedLovemallInput;
    const sourceNo=typeof r?.sourceNo==="string"?r.sourceNo:"";
    const reasons:string[]=[];
    const blocked=():Entry=>({sourceNo,ready:false,reasons});
    if(!r||typeof r!=="object"||Array.isArray(r)||JSON.stringify(Object.keys(r).sort())!==JSON.stringify(r.optionPolicy==="SIZE"?[...requestedKeys,"sizeProof"].sort():requestedKeys)){reasons.push("입력 형식/허용 필드 오류");return blocked();}
    if(!validSupplierNo(sourceNo)||typeof r.sourceUrl!=="string"||r.sourceUrl.length>2048||
      exactLovemallLink({sourceUrl:r.sourceUrl,sourceId:"lovemall:"+sourceNo,description:designateLovemall("")})?.productNo!==sourceNo)reasons.push("원본 주소/번호 불일치");
    if(sourceClaims.has(sourceNo)||(sourceCounts.get(sourceNo)??0)>1)reasons.push("기존/배치 원본번호 중복");
    if(!clean(r.name))reasons.push("원본 상품명 불명확");
    else if(names.has(normal(r.name))||(nameCounts.get(normal(r.name))??0)>1)reasons.push("동일 상품명 원본 대조 필요");
    else if(!compactName(r.name)||compactNames.has(compactName(r.name))||(compactCounts.get(compactName(r.name))??0)>1)reasons.push("유사 표기 상품명 원본 대조 필요");
    if(clean(r.name)&&isRestrictedLovemallExceptionName(r.name))reasons.push("러브몰 제한 브랜드 제외");
    if(!STANDARD.has(r.sourceCategory)||!matchesCategory(r.sourceUrl,r.sourceCategory))reasons.push("특별공급/원본 카테고리 제외");
    const allowMisc=r.categorySlug===MISC_ROOT&&hasMiscSourceEvidence(r.sourceCategory,r.sourceUrl,sourceNo);
    if(!categoryGate(r.categorySlug,allowMisc))reasons.push(r.categorySlug===MISC_ROOT?"기타용품 대분류·원본 분류 확인 필요":"활성 세부 카테고리 확인 필요");
    if(r.available!==true||r.rightsConfirmed!==true)reasons.push("공급가능/이미지 권리 확인 필요");
    if(!validCheckedAt(r.checkedAt)||Date.parse(r.checkedAt)>now+60_000||Date.parse(r.checkedAt)<now-day)reasons.push("원본 검수시각 재확인 필요");
    if(r.optionPolicy!=="NONE"&&r.optionPolicy!=="GENERAL_ONLY"&&r.optionPolicy!=="SIZE")reasons.push("일반포장·실제 무옵션 또는 단일 사이즈 확인 필요");
    if(!validImages(r.mainImages)||!validImages(r.detailImages))reasons.push("대표/상세 이미지 URL 확인 필요");
    const sizePricing=r.optionPolicy==="SIZE"&&money(r.rawSupply)&&money(r.recommendedRetail)?calculateLovemallSizes(r.rawSupply,r.recommendedRetail,r.sizeProof):null;
    if(r.optionPolicy==="SIZE"&&!sizePricing)reasons.push("사이즈·구성·추가금·실제 선택 공급가·공급가능 또는 옵션별 양의 순이익 확인 필요");
    const paid=sizePricing?.representative.paidCost??(money(r.rawSupply)?Math.ceil(r.rawSupply*11/10):0);
    const price=r.optionPolicy==="SIZE"?(sizePricing?.representative.price??null):paid&&money(r.recommendedRetail)?calculateLovemallPricing(paid,r.recommendedRetail):null;
    if(!price)reasons.push("원본 가격 또는 권장가 이내 양의 순이익 확인 필요");
    if(rows.length+planned>=ADMIN_CATALOG_MAX_ROWS)reasons.push("카탈로그 한도 초과");
    if(reasons.length)return blocked();
    let sku:string;
    do { if(++next>=999_999){reasons.push("품번 한도 확인 필요");return blocked();} sku="A"+next; } while(skuClaims.has(sku));
    skuClaims.add(sku);planned++;
    return {sourceNo,ready:true,reasons,input:r,sku,wholesale:price!.sale,paidCost:paid,net:price!.net,margin:price!.margin,pricePolicy:price!.policy,targetWholesale:price!.targetSale,retailEqual:price!.retailEqual,sizePricing};
  });
}
