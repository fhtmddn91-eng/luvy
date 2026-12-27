/** One-product pilot only. Existing product/order IDs and data remain unchanged. */
export const SUPPLIER_LINK_PILOT_MARKER = "[도매처 링크 관리 TEST]";
export const hasSupplierLinkPilot = (description: string): boolean => description.split(/\r?\n/).some(l => l.trim() === SUPPLIER_LINK_PILOT_MARKER);

export type PilotProduct = { id: string; sourceUrl: string; sourceId: string | null; description: string };
export type PilotSupplierLink = { supplier: string; productNo: string; url: string; listedSupply: number | null; estimatedPaid: number | null };

function productNo(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" || !["0625.co.kr", "www.0625.co.kr"].includes(u.hostname) || u.username || u.password || u.port) return null;
    const pathMatch = u.pathname.match(/^\/product\/[^/]+\/(\d+)(?:\/|$)/);
    const queryNos = u.searchParams.getAll("product_no");
    if (queryNos.length > 1) return null;
    const query = queryNos[0];
    if (pathMatch && query && pathMatch[1] !== query) return null;
    if (pathMatch) return pathMatch[1];
    if (u.pathname === "/product/detail.html" && query && /^\d+$/.test(query)) return query;
    return null;
  } catch { return null; }
}

function uniqueMoney(description: string, rx: RegExp): number | null {
  const rows = [...description.matchAll(rx)].map(m => Number(m[1].replaceAll(",", "")));
  if (!rows.length || rows.some(n => !Number.isSafeInteger(n) || n <= 0 || n > 100_000_000) || new Set(rows).size !== 1) return null;
  return rows[0];
}

export function pilotSupplierLink(p: PilotProduct | null | undefined): PilotSupplierLink | null {
  if (!p || !hasSupplierLinkPilot(p.description)) return null;
  const notes = [...p.description.matchAll(/^\s*\[원본\][ \t]+([^\r\n]+)$/gm)].map(m => m[1].trim());
  const urls = [p.sourceUrl.trim(), ...notes].filter(Boolean);
  if (!urls.length) return null;
  const sourceNumber = productNo(urls[0]);
  if (!sourceNumber || urls.some(u => productNo(u) !== sourceNumber) || (p.sourceId && p.sourceId !== `lovemall:${sourceNumber}`)) return null;
  const raw = uniqueMoney(p.description, /^\s*공급가[ \t]*[:：][ \t]*([\d,]+)원[ \t]*$/gm);
  const reference = uniqueMoney(p.description, /^\s*\[러브몰 참고가\][ \t]*([\d,]+)원[ \t]*(?:\(매입가[^\r\n]*\))?[ \t]*$/gm);
  const listedSupply = raw !== null && raw === reference ? raw : null;
  return {
    supplier: "러브몰", productNo: sourceNumber,
    // Always render the validated canonical product-detail address, not raw query parameters.
    url: `https://0625.co.kr/product/detail.html?product_no=${sourceNumber}`,
    listedSupply,
    estimatedPaid: listedSupply === null ? null : Math.ceil(listedSupply * 11 / 10),
  };
}
