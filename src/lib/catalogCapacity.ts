/** Complete-catalog safety limit for LUVY administrative supplier checks.
 * Current source expansion can exceed 2,000 records. Keep a bounded fail-closed
 * guard and always inspect every row including hidden/manual records; never truncate.
 */
export const ADMIN_CATALOG_MAX_ROWS = 5000;

export function assertCompleteCatalog(rows: readonly unknown[]): void {
  if (rows.length > ADMIN_CATALOG_MAX_ROWS) throw Error("도매처 중복 검수 범위를 초과했습니다.");
}
