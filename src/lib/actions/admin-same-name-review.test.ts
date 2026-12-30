import {describe,it,expect,vi} from "vitest";
const qa=vi.hoisted(()=>({auth:vi.fn(),tx:vi.fn()}));
vi.mock("@/lib/auth",()=>({requireAdmin:qa.auth}));
vi.mock("@/lib/db",()=>({db:{$transaction:qa.tx}}));
vi.mock("next/cache",()=>({revalidatePath:vi.fn()}));
import {previewAdminSameNameImport,commitAdminSameNameImport} from "./admin-same-name-review";
describe("admin-only same-name review writes",()=>{
 it("rejects non-admin preview and commit before data access",async()=>{
  qa.auth.mockRejectedValue(Error("DENIED"));
  await expect(previewAdminSameNameImport("[]")).rejects.toThrow("DENIED");
  await expect(commitAdminSameNameImport("[]","forged")).rejects.toThrow("DENIED");
  expect(qa.tx).not.toHaveBeenCalled();
 });
});
