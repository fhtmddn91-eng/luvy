import "server-only";
import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import { sniffImage } from "@/lib/imageSniff";

export const MAX_BATCH_IMAGE_BYTES = 40 * 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MIME:Record<string,string>={jpg:"image/jpeg",png:"image/png",webp:"image/webp",gif:"image/gif",avif:"image/avif"};
export type VerifiedImage={sourceUrl:string; name:string; mime:string; data:Buffer; bytes:number; sha256:string};
/** Explicit supplier tenant and upload paths only. Never follow external redirects,
 * do not send credentials and do not write anything before complete image verification. */
export function verifiedLovemallImageUrl(raw:string):boolean {
  try {
    const u=new URL(raw);
    return u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&!u.hash&&!u.search&&
      ((u.hostname==="0625.co.kr"||u.hostname==="www.0625.co.kr")&&/^\/web\/(?:product|upload)\//.test(u.pathname)||
       u.hostname==="ecimg.cafe24img.com"&&/^\/pg128b78942755025\/lc0625\/web\/(?:product|upload)\//.test(u.pathname))&&
      /\.(?:jpe?g|png|gif|webp|avif)$/i.test(u.pathname);
  } catch {return false;}
}
export async function loadVerifiedLovemallImage(raw:string, remaining:number):Promise<VerifiedImage>{
  if(!verifiedLovemallImageUrl(raw)||remaining<=0)throw Error("IMAGE_URL");
  const max=Math.min(MAX_IMAGE_BYTES,remaining);
  const ctrl=new AbortController(), timer=setTimeout(()=>ctrl.abort(),12000);
  try{
    const r=await fetch(raw,{signal:ctrl.signal,redirect:"error",cache:"no-store",headers:{Referer:"https://0625.co.kr/"}});
    if(!r.ok||!r.body||r.redirected||(r.url&&r.url!==raw))throw Error("IMAGE_HTTP");
    const length=r.headers.get("content-length");
    if(length&&(!/^\d+$/.test(length)||Number(length)>max))throw Error("IMAGE_SIZE");
    const reader=r.body.getReader(), parts:Uint8Array[]=[];let size=0;
    try{while(true){const result=await reader.read();if(result.done)break;size+=result.value.length;if(size>max)throw Error("IMAGE_SIZE");parts.push(result.value);} }
    finally{await reader.cancel().catch(()=>{});}
    const data=Buffer.concat(parts,size),kind=sniffImage(data),mime=kind&&MIME[kind];
    if(!mime)throw Error("IMAGE_CONTENT");
    const meta=await sharp(data,{limitInputPixels:100_000_000}).metadata().catch(()=>null);
    if(!meta?.width||!meta.height)throw Error("IMAGE_CONTENT");
    // SHA records exact verified bytes; the stored image and asset must match this evidence.
    return {sourceUrl:raw,name:randomUUID()+"."+kind,mime,data,bytes:size,sha256:createHash("sha256").update(data).digest("hex")};
  }finally{clearTimeout(timer);}
}
