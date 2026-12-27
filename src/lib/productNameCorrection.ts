/** This narrowly scoped recovery only repairs the observed domestic supplier page-title error.
 * Never turn a generic name correction into an unrestricted product-edit endpoint.
 */
export const IMPORTED_GENERIC_NAME = "성인용품 도매 러브몰 Ι 성인용품 도매·수입·창업지원 사업자전용";

export function isCorrectedName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 300 &&
    value === value.trim() && value !== IMPORTED_GENERIC_NAME &&
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029<>]/u.test(value);
}

/** Extract the literal first 상품명: attribute line (plain-text imported description).
 * No inference, translation, HTML interpretation or external request.
 * Multiple conflicting attribute lines are ambiguous and must be reviewed.
 */
export function detailProductName(description: string): string | null {
  if (typeof description !== "string") return null;
  const found = description.split(/\r?\n/).map(line => /^\s*상품명:\s*(.*)$/u.exec(line))
    .filter((value): value is RegExpExecArray => value !== null)
    .map(value => value[1].trim());
  if (!found.length || !isCorrectedName(found[0]) || found.some(name => name !== found[0])) return null;
  return found[0];
}
