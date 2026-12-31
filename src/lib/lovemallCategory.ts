/** The operator approved exactly one direct-root destination, and only for the
 * corresponding LoveMall source category. All other destinations remain leaves. */
export const MISC_ROOT = "miscellaneous";
export const MISC_SOURCE = "기타용품";
export type LovemallCategory = {slug:string;parentSlug:string|null;active:boolean};
export const miscRootProofKey = (id:string) => "admin:lovemall-misc-root:v1:"+id;
type Identity = { productId:string; supplierNo:string; actualName:string };
const exactRootSource = (sourceUrl:string, supplierNo:string) => {
  try {
    const u=new URL(sourceUrl);
    const m=u.pathname.match(/^\/product\/[^/]+\/(\d{1,15})\/category\/83\/display\/1\/$/);
    return u.protocol==="https:" && ["0625.co.kr","www.0625.co.kr"].includes(u.hostname) &&
      !u.username && !u.password && !u.port && !u.search && !u.hash && !!m && m[1]===supplierNo;
  } catch { return false; }
};
export function hasMiscSourceEvidence(sourceCategory:unknown, sourceUrl:unknown, supplierNo:unknown) {
  return sourceCategory===MISC_SOURCE && typeof sourceUrl==="string" && sourceUrl.length<=2048 &&
    typeof supplierNo==="string" && /^\d{1,15}$/.test(supplierNo) && exactRootSource(sourceUrl,supplierNo);
}
export function makeMiscRootProof(identity:Identity,sourceCategory:string,sourceUrl:string) {
  if(!hasMiscSourceEvidence(sourceCategory,sourceUrl,identity.supplierNo)) throw Error("MISC_SOURCE");
  return JSON.stringify({v:1,productId:identity.productId,supplierNo:identity.supplierNo,actualName:identity.actualName,
    categorySlug:MISC_ROOT,sourceCategory,sourceUrl});
}
/** Bound to exact original, product ID and current verification receipt; a
 * manual recategorization or a copied receipt cannot silently enable the root. */
export function validMiscRootProof(raw:string|undefined|null,identity:Identity|null,sourceId:string|null) {
  if(!raw||!identity||sourceId!=="lovemall:"+identity.supplierNo) return false;
  try {
    const x=JSON.parse(raw);
    return !!x && Object.keys(x).sort().join(",")==="actualName,categorySlug,productId,sourceCategory,sourceUrl,supplierNo,v" &&
      x.v===1 && x.productId===identity.productId && x.supplierNo===identity.supplierNo && x.actualName===identity.actualName &&
      x.categorySlug===MISC_ROOT && hasMiscSourceEvidence(x.sourceCategory,x.sourceUrl,x.supplierNo);
  } catch { return false; }
}
export function makeLovemallCategoryGate(categories:LovemallCategory[]) {
  const map=new Map(categories.map(c=>[c.slug,c]));
  const allParents=new Set(categories.filter(c=>c.parentSlug!==null).map(c=>c.parentSlug));
  const activeParents=new Set(categories.filter(c=>c.active&&c.parentSlug).map(c=>c.parentSlug));
  return (slug:string,allowMiscRoot=false) => {
    const c=map.get(slug);
    if(!c?.active) return false;
    if(slug===MISC_ROOT) return allowMiscRoot && c.parentSlug===null && !allParents.has(slug);
    return !!c.parentSlug && map.get(c.parentSlug)?.active===true && !activeParents.has(slug);
  };
}
export function validLovemallMembership(primary:string,memberships:{categorySlug:string}[],gate:ReturnType<typeof makeLovemallCategoryGate>,allowMiscRoot:boolean) {
  if(primary===MISC_ROOT) return allowMiscRoot && memberships.length===1 && memberships[0]?.categorySlug===primary && gate(primary,true);
  return gate(primary) && memberships.some(c=>c.categorySlug===primary) && memberships.every(c=>gate(c.categorySlug));
}
