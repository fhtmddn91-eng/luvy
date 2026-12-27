import { describe, expect, it } from "vitest";
import { detailProductName, IMPORTED_GENERIC_NAME,isCorrectedName } from "./productNameCorrection";
describe("exact imported name extraction",()=>{
  it.each([
    ["[상품 정보]\n상품명: QA 테스트 의류\n사이즈: free","QA 테스트 의류"],
    ["\r\n  상품명:   QA 이름  \r\n소재: 표준","QA 이름"],
    ["상품명: QA, 테스트: A\n[원본] https://example.invalid","QA, 테스트: A"],
    ["상품명: QA\n상품명: QA","QA"],
  ])("literal source title", (description,expected)=>expect(detailProductName(description)).toBe(expected));
  it.each(["", "제조상품명: QA", "설명 상품명: QA", "상품명:\n상품명: QA","상품명: A\n상품명: B","상품명: <script>","상품명: "+IMPORTED_GENERIC_NAME,"상품명：QA","상품명: A\u0000B"])
    ("rejects absent/ambiguous/invalid source",value=>expect(detailProductName(value)).toBeNull());
  it.each(["", " QA","QA ","A\nB","A\u007fB","<b>",IMPORTED_GENERIC_NAME,"a".repeat(301),null])
    ("rejects invalid proposed name",name=>expect(isCorrectedName(name)).toBe(false));
});
