import { describe,it,expect,vi } from "vitest";
const qa=vi.hoisted(()=>({auth:vi.fn(),tx:vi.fn()}));
vi.mock("@/lib/auth",()=>({requireAdmin:qa.auth}));
vi.mock("@/lib/db",()=>({db:{$transaction:qa.tx}}));
vi.mock("next/cache",()=>({revalidatePath:vi.fn()}));
import {previewAdminBulkPublish,commitAdminBulkPublish} from "./admin-bulk-publish";
describe("bulk server action permission",()=>{
 it("both preview and commit reject non-admin before any database reads/writes",async()=>{
   qa.auth.mockRejectedValue(Error("DENIED"));
   await expect(previewAdminBulkPublish({mode:"all",q:"",status:"ALL"})).rejects.toThrow("DENIED");
   await expect(commitAdminBulkPublish("forged")).rejects.toThrow("DENIED");
   expect(qa.tx).not.toHaveBeenCalled();
 });
});
