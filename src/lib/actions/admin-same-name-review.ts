"use server";
import {db} from "@/lib/db";
import {requireAdmin} from "@/lib/auth";
import {revalidatePath} from "next/cache";
import {previewSameNameImport,commitSameNameImport} from "@/lib/adminSameNameReview";
export async function previewAdminSameNameImport(raw:unknown){
 const admin=await requireAdmin();
 try{
  const p=await db.$transaction(tx=>previewSameNameImport(tx,raw,admin.id),{isolationLevel:"RepeatableRead",timeout:30000});
  const {rows:_rows,sourceDigest:_digest,...preview}=p;return {preview};
 }catch{return {error:"검토 파일을 확인하지 못했습니다. 형식·중복·기존 등록 여부를 확인해주세요."};}
}
export async function commitAdminSameNameImport(raw:unknown,token:unknown){
 const admin=await requireAdmin();
 try{
  const result=await db.$transaction(tx=>commitSameNameImport(tx,raw,token,admin),{isolationLevel:"Serializable",timeout:30000});
  try{revalidatePath("/admin/products/same-name-review");}catch{}
  return {result};
 }catch{return {error:"검토 기록 등록을 확인하지 못했습니다. 목록을 새로고침하고 다시 미리보기해주세요."};}
}
