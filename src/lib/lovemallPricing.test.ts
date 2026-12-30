import { describe, expect, it } from "vitest";
import { calculateLovemallPricing } from "./lovemallPricing";
import { marginAt, suggestedWholesale } from "./hiddenCatalogRules";
const price=(raw:number,retail:number)=>calculateLovemallPricing(Math.ceil(raw*11/10),retail);
describe("LoveMall verified new import price exception",()=>{
  it("keeps existing 15% target estimate and 100-won rounding exactly; retail equality is always disclosed",()=>{
    expect(price(9500,27900)).toEqual({...suggestedWholesale(10450),targetSale:13400,policy:"TARGET_15",retailEqual:false});
    expect(price(9500,13400)).toMatchObject({sale:13400,policy:"TARGET_15",retailEqual:true,net:2016});
  });
  it.each([[800,1000,1000,68,1200],[11500,15900,15900,2187,16300],[35000,49000,49000,7135,49400]] as const)(
    "caps raw %i retail %i with exact existing positive net", (raw,retail,sale,net,targetSale)=>{
      expect(price(raw,retail)).toEqual({sale,...marginAt(Math.ceil(raw*11/10),sale),targetSale,policy:"RETAIL_CAP",retailEqual:true});
      expect(price(raw,retail)?.net).toBe(net);
      expect(price(raw,retail)?.margin).toBeGreaterThan(0);
      expect(price(raw,retail)?.margin).toBeLessThan(.15);
    });
  it("uses highest 100-won multiple <= actual non-round retail; never alters retail",()=>{
    expect(price(800,1049)).toMatchObject({sale:1000,net:68,margin:.068,policy:"RETAIL_CAP",retailEqual:false,targetSale:1200});
  });
  it("holds no-profit, losses, sub-100 caps, invalid or out-of-range inputs",()=>{
    expect(marginAt(964,1000).net).toBe(0);
    for(const [raw,retail] of [[876,1000],[800,900],[800,99],[0,1000],[-1,1000],[800,1000.5],[800,NaN],[800,100_000_001],[100_000_000,100_000_000]])
      expect(price(raw,retail)).toBeNull();
    expect(calculateLovemallPricing(880.5,1000)).toBeNull();
  });
});
