import test from "node:test";
import assert from "node:assert/strict";
import { verdictGate, readOnlyGate, isSelfReview } from "../lib/verdict-gate.mjs";

test("read-only teammate uses enabled lead switch despite own=false", () => {
 assert.equal(readOnlyGate({role:"teammate",callerParentSession:"root",ownSwitchOn:false,leadSwitchOn:true,serviceAvailable:true}).allowed,true);
});
test("read-only disabled lead rejects with actionable original message", () => {
 const result=readOnlyGate({role:"teammate",callerParentSession:"root",ownSwitchOn:true,leadSwitchOn:false,serviceAvailable:true});
 assert.equal(result.allowed,false);
 assert.match(result.reason,/团队.*开关/);
});
test("read-only unknown root cannot use somebody else's lead switch", () => {
 assert.equal(readOnlyGate({ownSwitchOn:false,leadSwitchOn:true,serviceAvailable:true}).allowed,false);
});
test("read-only absent service degrades open but present service identity failure does not", () => {
 assert.equal(readOnlyGate({serviceAvailable:false}).allowed,true);
 assert.equal(readOnlyGate({serviceAvailable:true}).allowed,false);
});
test("lead role is allowed unconditionally", () => {
 assert.deepEqual(verdictGate({ role: "lead", ownSwitchOn: false, leadSwitchOn: false }), { allowed: true });
});
test("missing membership with parent and enabled lead switch is allowed", () => {
 assert.equal(verdictGate({ callerSessionId: "child", callerParentSession: "root", leadSessionId: "root", ownSwitchOn: false, leadSwitchOn: true, serviceAvailable: false }).allowed, true);
});
test("child with disabled lead switch is denied with diagnostics", () => {
 const result = verdictGate({ callerParentSession: "root", ownSwitchOn: true, leadSwitchOn: false, serviceAvailable: true });
 assert.equal(result.allowed, false);
 assert.match(result.reason, /发给 lead/);
 assert.match(result.reason, /parent=yes/);
 assert.match(result.reason, /leadSwitch=false/);
 assert.match(result.reason, /svc=true/);
});
test("root with disabled own switch is denied", () => {
 const result = verdictGate({ callerSessionId: "stranger", ownSwitchOn: false, leadSwitchOn: true });
 assert.equal(result.allowed, false);
 assert.match(result.reason, /parent=no/);
 assert.match(result.reason, /role=\?/);
 assert.equal(verdictGate({}).allowed, false);
});
test("root with enabled own switch is allowed", () => {
 assert.equal(verdictGate({ callerSessionId: "root", ownSwitchOn: true, leadSwitchOn: false }).allowed, true);
});
test("self-review is blocked except for lead identities", () => {
 assert.equal(isSelfReview({ reviewer: "executor", executedBy: "executor", leadSessionId: "root" }), true);
 assert.equal(isSelfReview({ reviewer: "critic", executedBy: "executor", leadSessionId: "root", callerRole: "lead" }), false);
 assert.equal(isSelfReview({ reviewer: "lead", executedBy: "lead", leadSessionId: "root", callerRole: "lead" }), true);
 assert.equal(isSelfReview({ reviewer: "root", executedBy: "root", leadSessionId: "root", callerRole: "lead" }), true);
 assert.equal(isSelfReview({ reviewer: "lead", executedBy: "lead", callerRole: "teammate" }), true);
 assert.equal(isSelfReview({ reviewer: "root", executedBy: "root", leadSessionId: "root" }), true);
 assert.equal(isSelfReview({}), false);
});
