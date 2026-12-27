import { describe, it, expect } from "vitest";
import { pilotSupplierLink, SUPPLIER_LINK_PILOT_MARKER, type PilotProduct } from "./supplierLinkPilot";
import { publicDescription } from "./productDescription";

const url = "https://0625.co.kr/product/qa-example/999999991/category/82/display/1/";
const desc = `${SUPPLIER_LINK_PILOT_MARKER}\n[상품 정보]\n상품명: QA 가상 상품\n권장판매가: 34,567원\n공급가: 12,345원\n\n[원본] ${url}\n\n[러브몰 참고가] 12,345원 (매입가 — 도매가 산정용)`;
const fixture: PilotProduct = { id: "qa-pilot", sourceUrl:url,sourceId:"lovemall:999999991",description:desc };

describe("one-product admin supplier pilot", () => {
  it("resolves exact original product, VAT-included planned cost, and canonical browser link", () => {
    expect(pilotSupplierLink(fixture)).toEqual({supplier:"러브몰", productNo:"999999991", url:"https://0625.co.kr/product/detail.html?product_no=999999991",listedSupply:12345,estimatedPaid:13580});
  });
  it("uses exact description fallback for blank sourceUrl",()=>expect(pilotSupplierLink({...fixture,sourceUrl:""})?.productNo).toBe("999999991"));
  it("accepts the canonical same-product address",()=>expect(pilotSupplierLink({...fixture,sourceUrl:"https://0625.co.kr/product/detail.html?product_no=999999991"})?.productNo).toBe("999999991"));
  it("does not enable a neighboring product",()=>expect(pilotSupplierLink({...fixture,id:"different-product",description:desc.replace(SUPPLIER_LINK_PILOT_MARKER,"")})).toBeNull());
  it("does not guess a deleted or missing product",()=>expect(pilotSupplierLink(null)).toBeNull());
  it("blocks a different original product number",()=>expect(pilotSupplierLink({...fixture,sourceUrl:url.replace("999999991","999999992")})).toBeNull());
  it("blocks a different stored sourceId",()=>expect(pilotSupplierLink({...fixture,sourceId:"lovemall:999999992"})).toBeNull());
  it("blocks conflicting original URL notes",()=>expect(pilotSupplierLink({...fixture,description:desc+"\n[원본] "+url.replace("999999991","999999992")})).toBeNull());
  it.each(["javascript:alert(1)","https://0625.co.kr.evil.invalid/product/detail.html?product_no=999999991","https://evil.invalid@0625.co.kr/product/detail.html?product_no=999999991","http://0625.co.kr/product/detail.html?product_no=999999991","https://0625.co.kr:8443/product/detail.html?product_no=999999991","https://0625.co.kr/product/detail.html?product_no=999999991&product_no=999999992","https://0625.co.kr/","https://0625.co.kr/product/test/999999991/category/82/?product_no=999999992"])("rejects unsafe/ambiguous URL %s",sourceUrl=>expect(pilotSupplierLink({...fixture,sourceUrl})).toBeNull());
  it("shows no cost when original/reference cost conflicts",()=>expect(pilotSupplierLink({...fixture,description:desc.replace("공급가: 12,345원","공급가: 11,111원")})?.estimatedPaid).toBeNull());
  it("shows no cost if a second amount conflicts",()=>expect(pilotSupplierLink({...fixture,description:desc+"\n공급가: 11,111원"})?.estimatedPaid).toBeNull());
});

describe("pilot public description",()=>{
  it("keeps retail recommendation while removing all three internal price/source lines",()=>expect(publicDescription(desc,true)).toBe("[상품 정보]\n상품명: QA 가상 상품\n권장판매가: 34,567원"));
  it("never sends source link or supplier cost in the pilot public text",()=>{const d=publicDescription(desc,true);expect(d).not.toContain("0625");expect(d).not.toContain("12,345원");expect(d).not.toContain("공급가:");});
  it("preserves the legacy default for other products",()=>expect(publicDescription(desc)).toContain("공급가: 12,345원"));
});
