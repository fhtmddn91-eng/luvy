import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect } from "vitest";
import { SupplierLinkPilot } from "../components/admin/SupplierLinkPilot";
import { pilotSupplierLink, SUPPLIER_LINK_PILOT_MARKER } from "./supplierLinkPilot";

const source = pilotSupplierLink({ id: "qa-pilot", sourceId: "lovemall:999999991", sourceUrl: "https://0625.co.kr/product/detail.html?product_no=999999991", description: SUPPLIER_LINK_PILOT_MARKER+"\n공급가: 12,345원\n[러브몰 참고가] 12,345원 (매입가 — 도매가 산정용)" });

describe("rendered admin only supplier panel", () => {
  it("renders one safe actionable link, explicit raw/estimated prices, no order submit", () => {
    const html = renderToStaticMarkup(React.createElement(SupplierLinkPilot, {source}));
    expect(html).toContain("관리자 전용");
    expect(html).toContain('href="https://0625.co.kr/product/detail.html?product_no=999999991"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain("12,345원");
    expect(html).toContain("13,580원");
    expect(html).not.toContain("<form");
  });
  it("shows order quantity and presents options as needing confirmation", () => {
    const html = renderToStaticMarkup(React.createElement(SupplierLinkPilot, {source,quantity:2,optionName:"일반포장"}));
    expect(html).toContain("일반포장");
    expect(html).toContain("2개");
    expect(html).toContain("직접 확인");
  });
  it("when source identity is absent it renders review instead of any anchor", () => {
    const html = renderToStaticMarkup(React.createElement(SupplierLinkPilot, {source:null}));
    expect(html).toContain("확인 필요");
    expect(html).not.toContain("href=");
  });
});
