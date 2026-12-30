import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { verdictGate, readOnlyGate } from "../lib/verdict-gate.mjs";
import { decideHardMode } from "../lib/hard-mode.mjs";

const source = readFileSync(new URL("../lib/index.js", import.meta.url), "utf8");
function executeTool(name, deps, args, exec = {}) {
 const part = source.slice(source.indexOf('name: "' + name + '"'));
 const body = part.slice(part.indexOf("async execute("), part.indexOf(String.fromCharCode(10,9) + "};"));
 const membership = typeof deps.ctx?.agentTeams?.membership === "function" ? deps.ctx.agentTeams.membership() : undefined;
 const on = deps.isSessionOn ? deps.isSessionOn() === true : false;
 const serviceAvailable = typeof deps.ctx?.agentTeams?.membership === "function";
 const facts = { membership, role: membership?.role, callerRole: membership?.role, callerSessionId: exec?.agent?.id, callerParentSession: exec?.agent?.session?.header?.parentSession, leadSessionId: membership?.root?.id ?? "root", ownSwitchOn: on, leadSwitchOn: on, serviceAvailable };
 const sandbox = { ...deps, gateFacts: () => facts, membershipFor: () => membership, teamOnFor: () => on, agentTeamsService: () => (serviceAvailable ? deps.ctx.agentTeams : undefined) };
 return vm.runInNewContext("({" + body + "})", sandbox).execute(args, exec);
}
const noop = () => {};
function base(rows, membership = { role: "teammate", root: { id: "root" } }) {
 return {
  ctx: { agentTeams: { membership: () => membership } },
  readLive: () => ({ roles: { judge: { aestheticJudge: true } }, warnings: [], visualReviewChain: [], aestheticJudgeChain: ["judge"] }),
  isSessionOn: () => true, readReviewRounds: () => rows,
  reviewLedgerPath: () => "ledger", mkdirSync: noop, dirname: () => ".", appendFileSync: noop,
  normalizeFindings: () => ({ problems: [], findings: [] }), isSelfReview: ({reviewer, executedBy, leadSessionId}) => reviewer === executedBy && reviewer !== "lead" && reviewer !== leadSessionId,
  isAestheticReviewer: (role) => role?.aestheticJudge === true, isVisualVerifier: () => true,
  pickAestheticReviewer: () => null, pickVisualReviewer: () => null, decideHardMode,
  roleReadGate: () => readOnlyGate({ serviceAvailable: false, role: "teammate", callerParentSession: "root", leadSwitchOn: true }),
  verdictGate,
 };
}
const exec = { agent: { id: "child", session: { header: { id: "child", parentSession: "root" } } } };

test("missing executedBy reverse-looks up implementer and rejects self-review", async () => {
 const deps = base([{kind:"engineering",executedBy:"executor",verdict:"needs_revision"}]);
 const membership = deps.ctx.agentTeams.membership;
 deps.ctx.agentTeams.membership = () => ({role:"teammate",root:{id:"root"}});
 const result = await executeTool("team_review/verdict", deps, {taskId:"t",reviewer:"executor",verdict:"reject"}, exec);
 assert.equal(result.ok, false);
 assert.match(result.error, /独立 reviewer/);
});

test("teammate-supplied astra_2_rounds does not promote visual plan", async () => {
 const deps = base([]);
 const result = await executeTool("team_review/visual", deps, {taskId:"t",triggers:["astra_2_rounds"]}, exec);
 assert.equal(result.tier, "V1");
 assert.deepEqual(Array.from(result.triggers), []);
});

test("six HARD_SOLO ledger rows cannot be lowered by soloRounds zero", async () => {
 const rows = Array.from({length:6}, (_,i)=>({kind:"hard",mode:"HARD_SOLO",action:"report",seq:i}));
 const deps = base(rows);
 const result = await executeTool("team_review/hard", deps, {taskId:"t",mode:"HARD_SOLO",hard_action:"status",soloRounds:0,maxSoloRounds:6}, exec);
 assert.equal(result.action, "halt");
});

test("unavailable service denies hard-mode writes but permits status", async () => {
 const deps = base([]);
 deps.ctx.agentTeams.membership = undefined;
 deps.isSessionOn = () => false;
 const denied = await executeTool("team_review/hard", deps, {taskId:"t",hard_action:"enter"}, exec);
 assert.equal(denied.ok, false);
 assert.match(denied.error, /团队/);
 const status = await executeTool("team_review/hard", deps, {taskId:"t",hard_action:"status"}, exec);
 assert.equal(status.ok, true);
 assert.equal(status.written, false);
});
