"use server";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { revalidatePath } from "next/cache";
import { createBulkPreview, applyBulkBatch } from "@/lib/adminBulkPublish";
export async function previewAdminBulkPublish(selection: unknown) {
  const admin=await requireAdmin();
  try {
    const preview=await db.$transaction(tx=>createBulkPreview(tx,selection,admin.id,Date.now()),{isolationLevel:"RepeatableRead",timeout:30000});
    return {preview};
  } catch { return {error:"선택 상품을 검수하지 못했습니다. 목록을 새로고침하여 다시 확인해주세요."}; }
}
export async function commitAdminBulkPublish(token: unknown) {
  const admin=await requireAdmin();
  try {
    const result=await db.$transaction(tx=>applyBulkBatch(tx,token,admin,Date.now()),{isolationLevel:"Serializable",timeout:30000});
    try { revalidatePath("/admin/products"); revalidatePath("/products"); } catch {}
    return {result};
  } catch { return {error:"이번 묶음의 결과를 확인하지 못했습니다. 같은 묶음을 다시 확인하거나 새로고침 후 재검수해주세요."}; }
}
