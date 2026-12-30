import "server-only";
import { pilotSupplierLink, type PilotProduct } from "@/lib/supplierLinkPilot";

const PREFIX = "admin:supplier-availability:v1:";
export type SupplierAvailabilityState = "SOLD_OUT" | "CLEAR";
type AvailabilityFields = { productId: string; supplierNo: string; checkedAt: string };
export type SupplierRestockReceipt = AvailabilityFields & {
  v: 2;
  state: "CLEAR";
  priorSoldOutAt: string;
  restockedAt: string;
};
// v1 is the existing format. v2 is written only for a previously verified
// SOLD_OUT -> CLEAR transition; a later CLEAR retains the exact event time.
export type SupplierAvailabilityReceipt =
  | (AvailabilityFields & { v: 1; state: SupplierAvailabilityState })
  | SupplierRestockReceipt;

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
    if (!r || !validProductId(r.productId) || !validSupplierNo(r.supplierNo) ||
      !validCheckedAt(r.checkedAt) || !validAvailabilityState(r.state)) return null;
    if (r.v === 1 && Object.keys(r).length === 5) return r;
    if (r.v === 2 && Object.keys(r).length === 7 && r.state === "CLEAR" &&
      validCheckedAt(r.priorSoldOutAt) && validCheckedAt(r.restockedAt) &&
      r.priorSoldOutAt < r.restockedAt && r.restockedAt <= r.checkedAt) return r;
    return null;
  } catch { return null; }
}

/** Only a newer source check on the same exact prior SOLD_OUT can create a restock event. */
export function nextSupplierAvailabilityReceipt(
  fields: AvailabilityFields, state: SupplierAvailabilityState, before: SupplierAvailabilityReceipt | null,
): SupplierAvailabilityReceipt {
  const exact = before?.productId === fields.productId && before.supplierNo === fields.supplierNo;
  if (state === "CLEAR" && exact && before && fields.checkedAt > before.checkedAt) {
    if (before.state === "SOLD_OUT") return {
      v: 2, ...fields, state, priorSoldOutAt: before.checkedAt, restockedAt: fields.checkedAt,
    };
    if (before.v === 2) return { v: 2, ...fields, state, priorSoldOutAt: before.priorSoldOutAt, restockedAt: before.restockedAt };
  }
  return { v: 1, ...fields, state };
}

/** Admin list proof only. Old or future/corrupt receipts cannot follow a changed source mapping. */
export function supplierCurrentAvailabilityReceipt(product: PilotProduct, value: string | undefined, now = Date.now()): SupplierAvailabilityReceipt | null {
  const r = parseSupplierAvailability(value);
  return r && r.productId === product.id && pilotSupplierLink(product)?.productNo === r.supplierNo &&
    Date.parse(r.checkedAt) <= now + 60_000 ? r : null;
}

/** Admin-only restock event; no stock/status mutation or sale eligibility assertion. */
export function supplierRestockReceipt(product: PilotProduct, value: string | undefined, now = Date.now()): SupplierRestockReceipt | null {
  const r = supplierCurrentAvailabilityReceipt(product, value, now);
  return r?.v === 2 ? r : null;
}

export function supplierSoldOutReceipt(product: PilotProduct, value: string | undefined): SupplierAvailabilityReceipt | null {
  const r = supplierCurrentAvailabilityReceipt(product, value);
  return r?.state === "SOLD_OUT" ? r : null;
}

export const formatSupplierCheckedAt = (s: string): string => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(s));
  const part = (type: string) => parts.find(p => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")} KST`;
};
