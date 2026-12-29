import test from "node:test";
import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { readFile } from "node:fs/promises";
const source = await readFile(new URL("../../lib/clubBillingAccess.ts", import.meta.url), "utf8");
const { checkClubBillingAccess: check } = await import(
  "data:text/javascript," + encodeURIComponent(stripTypeScriptTypes(source))
);
const admin = { userId: "alice", clubId: "a", role: "ADMIN" };
test("billing rejects anonymous users and malformed club IDs before lookup", async () => {
  const unexpected = () => assert.fail("unexpected membership lookup");
  assert.equal((await check(undefined, "a", unexpected)).status, 401);
  for (const id of ["", " a", null, { role: "ADMIN" }, ["a"]])
    assert.equal((await check("alice", id, unexpected)).status, 400);
});
test("billing checks the exact user and club and rechecks after demotion", async () => {
  let role = "ADMIN";
  const lookup = async (userId, clubId) => {
    assert.equal(userId, "alice");
    return clubId === "a" ? { ...admin, role } : null;
  };
  assert.deepEqual(await check("alice", "a", lookup), { allowed:true, userId:"alice", clubId:"a" });
  assert.equal((await check("alice", "b", lookup)).status, 403);
  role = "MEMBER";
  assert.equal((await check("alice", "a", lookup)).status, 403);
});
test("billing refuses mismatched memberships and stops on database errors", async () => {
  for (const row of [{...admin,userId:"bob"}, {...admin,clubId:"b"}, {...admin,role:"UNKNOWN"}])
    assert.equal((await check("alice", "a", async()=>row)).status, 403);
  await assert.rejects(check("alice", "a", async()=>{ throw Error("offline"); }), /offline/);
});
