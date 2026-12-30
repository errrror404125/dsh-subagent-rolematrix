import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { isSelfReview, verdictGate, readOnlyGate } from "../lib/verdict-gate.mjs";
const source = readFileSync(new URL("../lib/index.js", import.meta.url), "utf8");
function executeTool(name, deps, args, exec = {}) {
 const part = source.slice(source.indexOf('name: "' + name + '"'));
 const body = part.slice(part.indexOf("async execute("), part.indexOf(String.fromCharCode(10,9) + "};"));
 const membership = deps.ctx?.agentTeams?.membership?.();
 const facts = { membership, role: membership?.role, callerRole: membership?.role, callerSessionId: exec?.agent?.id, callerParentSession: exec?.agent?.session?.header?.parentSession, leadSessionId: membership?.root?.id ?? "root", ownSwitchOn: true, leadSwitchOn: true, serviceAvailable: true };
 const sandbox = { ...deps, gateFacts: () => facts, membershipFor: () => membership, teamOnFor: () => true, agentTeamsService: () => deps.ctx?.agentTeams };
 return vm.runInNewContext("({" + body + "})", sandbox).execute(args, exec);
}
const exec = {agent:{id:"child",session:{header:{id:"child",parentSession:"root"}}}};
function base(rows, role="teammate") {
 const writes=[];
 return {writes, ctx:{agentTeams:{membership:()=>({role,root:{id:"root"}})}},
 readLive:()=>({roles:{},warnings:[],visualReviewChain:[],aestheticJudgeChain:[]}),
 isSessionOn:()=>true,readReviewRounds:()=>rows,reviewLedgerPath:()=>"ledger",mkdirSync:()=>{},dirname:()=>".",
 appendFileSync:(_p,s)=>writes.push(JSON.parse(s)), normalizeFindings:()=>({problems:[],findings:[]}),
 isSelfReview,verdictGate,roleReadGate:()=>readOnlyGate({serviceAvailable:false}),
 pickVisualReviewer:()=>({roleId:null,skipped:[{reason:"missing"}]}),pickAestheticReviewer:()=>({roleId:null,skipped:[]}),
 pickEngineeringFallback:()=>({roleId:"next"}), process:{env:{}},
 decideHardMode:(args)=>({mode:args.mode,action:"hold",why:String(args.findingsUnchangedRounds)})};
}
test("non-lead cannot downgrade persisted hard mode", async()=>{
 const d=base([{kind:"hard",mode:"HARD_SOLO"}]);
 const r=await executeTool("team_review/hard",d,{taskId:"t",mode:"NORMAL",hard_action:"enter"},exec);
 assert.equal(r.ok,false); assert.equal(d.writes.length,0);
});
test("lead downgrade records explicit ledger row", async()=>{
 const d=base([{kind:"hard",mode:"HARD_SOLO"}],"lead");
 const r=await executeTool("team_review/hard",d,{taskId:"t",mode:"NORMAL",hard_action:"enter"},exec);
 assert.equal(r.ok,true); assert.equal(d.writes[0].action,"downgrade"); assert.equal(d.writes[0].mode,"NORMAL");
});
test("finding fingerprints ignore order and other fields", async()=>{
 const a={severity:"SEV2",file:"x",line:1,issue:"broken"}, b={severity:"SEV3",file:"y",line:2,issue:"other"};
 const d=base([{verdict:"needs_revision",findings:[a,b]},{verdict:"needs_revision",findings:[{...b,id:"changed"},a]}]);
 const r=await executeTool("team_review/hard",d,{taskId:"t",hard_action:"status"},exec);
 assert.equal(r.why,"2");
});
test("fallback implementer has precedence for self-review", async()=>{
 const d=base([{kind:"fallback",executedBy:"next"},{kind:"engineering",executedBy:"old"}]);
 const r=await executeTool("team_review/verdict",d,{taskId:"t",reviewer:"next",verdict:"pass"},exec);
 assert.equal(r.ok,false); assert.match(r.error,/独立 reviewer/);
});
test("successful fallback appends implementer handoff", async()=>{
 const d=base([]); const r=await executeTool("team_review/verdict",d,{taskId:"t",reviewer:"critic",verdict:"reject"},exec);
 assert.equal(r.ok,true); assert.equal(d.writes[1].kind,"fallback"); assert.equal(d.writes[1].executedBy,"next");
});
test("teammate cannot sign as lead across all verdict kinds", async()=>{
 for (const kind of ["engineering", "visual", "aesthetic"]) {
  const d=base([]); const r=await executeTool("team_review/verdict",d,{taskId:"t",reviewer:"lead",executedBy:"executor",verdict:"pass",kind},exec);
  assert.equal(r.ok,false); assert.match(r.error,/独立 reviewer/); assert.equal(d.writes.length,0);
 }
});
test("teammate cannot sign with lead session id", async()=>{
 const d=base([]); const r=await executeTool("team_review/verdict",d,{taskId:"t",reviewer:"root",executedBy:"executor",verdict:"pass"},exec);
 assert.equal(r.ok,false); assert.match(r.error,/独立 reviewer/); assert.equal(d.writes.length,0);
});
test("lead signs gate=llm only with an independent reviewer", async()=>{
 const d=base([],"lead");
 const bad=await executeTool("team_review/verdict",d,{taskId:"t",reviewer:"lead",executedBy:"executor",verdict:"pass"},exec);
 assert.equal(bad.ok,false); assert.match(bad.error,/独立 reviewer/); assert.equal(d.writes.length,0);
 const r=await executeTool("team_review/verdict",d,{taskId:"t",reviewer:"critic",executedBy:"executor",verdict:"pass"},exec);
 assert.equal(r.ok,true); assert.equal(d.writes[0].reviewer,"critic");
});
test("visual plan blocks when no reviewer qualifies", async()=>{
 const d=base([]); const r=await executeTool("team_review/visual",d,{taskId:"t"},exec);
 assert.equal(r.blocked,true); assert.equal(r.skipped.length,1); assert.match(r.why,/无可用角色/);
});
