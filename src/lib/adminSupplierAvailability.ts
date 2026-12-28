import "server-only";
import { pilotSupplierLink, type PilotProduct } from "@/lib/supplierLinkPilot";

const PREFIX = "admin:supplier-availability:v1:";
export type SupplierAvailabilityState = "SOLD_OUT" | "CLEAR";
export type SupplierAvailabilityReceipt = {
  v: 1;
  productId: string;
  supplierNo: string;
  checkedAt: string;
  state: SupplierAvailabilityState;
};

export const supplierAvailabilityKey = (id: string) => PREFIX + id;
export const validProductId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(id);
export const validSupplierNo = (no: unknown): no is string => typeof no === "string" && /^\d{1,15}$/.test(no);
export const validAvailabilityState = (state: unknown): state is SupplierAvailabilityState => state === "SOLD_OUT" || state === "CLEAR";
export const validCheckedAt = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) return false;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) && new Date(stamp).toISOString() === value && stamp >= Date.UTC(2020, 0, 1);
};

export function parseSupplierAvailability(value: string | null | undefined): SupplierAvailabilityReceipt | null {
  if (!value) return null;
  try {
    const r = JSON.parse(value);
    if (!r || r.v !== 1 || Object.keys(r).length !== 5 || !validProductId(r.productId) ||
      !validSupplierNo(r.supplierNo) || !validCheckedAt(r.checkedAt) || !validAvailabilityState(r.state)) return null;
    return r;
  } catch { return null; }
}

/** Admin list proof only. Old receipts do not follow a product whose verified supplier mapping changed. */
export function supplierSoldOutReceipt(product: PilotProduct, value: string | undefined): SupplierAvailabilityReceipt | null {
  const r = parseSupplierAvailability(value);
  if (!r || r.state !== "SOLD_OUT" || r.productId !== product.id || pilotSupplierLink(product)?.productNo !== r.supplierNo ||
    // A future-dated or corrupt receipt must never create a visible badge.
    Date.parse(r.checkedAt) > Date.now() + 60_000) return null;
  return r;
}

export const formatSupplierCheckedAt = (s: string): string => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(s));
  const part = (type: string) => parts.find(p => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")} KST`;
};
