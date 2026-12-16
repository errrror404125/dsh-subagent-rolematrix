import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeRolesMirror, syncRolesMirror } from "../lib/roles-mirror.mjs";

const roles = { critic: { id: "wrong", name: "Critic", model: "model-a", prompt: "Review" } };
function target() {
 const directory = fs.mkdtempSync(join(tmpdir(), "dsh-roles-mirror-"));
 return join(directory, "roles.json");
}
test("first write includes envelope and dictionary role id", () => {
 const filePath = target();
 assert.deepEqual(syncRolesMirror({ filePath, roles, now: "2026-11-15T00:00:00Z", fsLike: fs }), { written: true, reason: "updated" });
 const value = JSON.parse(fs.readFileSync(filePath, "utf8"));
 assert.equal(value.version, 1);
 assert.equal(value.exportedAt, "2026-11-15T00:00:00.000Z");
 assert.equal(value.roles[0].id, "critic");
 assert.equal(value.roles[0].prompt, "Review");
});
test("same cards do not rewrite even when now changes; changed cards do", () => {
 const filePath = target();
 syncRolesMirror({ filePath, roles, now: "2026-11-15", fsLike: fs });
 const before = fs.readFileSync(filePath, "utf8");
 assert.deepEqual(syncRolesMirror({ filePath, roles, now: "2026-11-16", fsLike: fs }), { written: false, reason: "unchanged" });
 assert.equal(fs.readFileSync(filePath, "utf8"), before);
 assert.equal(syncRolesMirror({ filePath, roles: { critic: { ...roles.critic, model: "model-b" } }, fsLike: fs }).written, true);
 assert.equal(JSON.parse(fs.readFileSync(filePath, "utf8")).roles[0].model, "model-b");
});
test("empty roles never create or overwrite mirror", () => {
 const filePath = target();
 assert.equal(serializeRolesMirror({}), null);
 assert.equal(syncRolesMirror({ filePath, roles: {}, fsLike: fs }).written, false);
 assert.equal(fs.existsSync(filePath), false);
 fs.writeFileSync(filePath, "preserve");
 assert.equal(syncRolesMirror({ filePath, roles: null, fsLike: fs }).written, false);
 assert.equal(fs.readFileSync(filePath, "utf8"), "preserve");
});
test("write and read exceptions return reason without throwing or replacing mirror", () => {
 const filePath = target();
 fs.writeFileSync(filePath, "preserve");
 const broken = { ...fs, writeFileSync() { throw new Error("write denied"); } };
 let result;
 assert.doesNotThrow(() => { result = syncRolesMirror({ filePath, roles, fsLike: broken }); });
 assert.equal(result.written, false);
 assert.match(result.reason, /write denied/);
 assert.equal(fs.readFileSync(filePath, "utf8"), "preserve");
 const unreadable = { ...fs, readFileSync() { throw new Error("read denied"); } };
 assert.match(syncRolesMirror({ filePath, roles, fsLike: unreadable }).reason, /read denied/);
});
