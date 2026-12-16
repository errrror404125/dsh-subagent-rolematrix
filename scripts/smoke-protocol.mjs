// Verifies the team workflow section + runtime context follow the per-session switch.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOME = mkdtempSync(join(tmpdir(), "team-smoke-"));
process.env.USERPROFILE = HOME;
process.env.HOME = HOME;

const { apply, TEAM_PROTOCOL, TEAM_CONTEXT, setSessionOn } = await import("../lib/index.js");
const SESSION = "session-smoke-1";

function run(enabled) {
  setSessionOn(SESSION, enabled);
  const sections = [], contexts = [];
  const scoped = {
    tools: { register: () => () => {} },
    systemPrompt: {
      getSectionOrder: () => 600,
      getContextOrder: () => 120,
      section: (s) => { sections.push(s); return () => {}; },
      context: (c) => { contexts.push(c); return () => {}; },
    },
    settings: { configure: () => {} },
    fiber: {},
    effect: () => {},
  };
  scoped.get = (name) => (name === "llm" ? { listProviders: () => [] } : undefined);
  scoped.inject = (_deps, cb) => cb(scoped);
  apply({ ...scoped, effect: () => {} }, { roles: {}, holidays: [] });
  const sec = sections.find((s) => s.name === "team:roles-workflow");
  const ctx = contexts.find((c) => c.name === "team:mode");
  if (!sec || !ctx) throw new Error("registration missing");
  const assemble = { agent: { id: SESSION } };
  const child = { agent: { id: SESSION, session: { header: { id: SESSION, parentSession: "lead-root" } } } };
  const toolSec = sections.find((s) => s.name === "team:tool-workers");
  return { sec: sec.text(assemble), ctx: ctx.text(assemble), order: sec.order, childSec: sec.text(child), childCtx: ctx.text(child), childTools: toolSec ? toolSec.text(child) : "" };
}

const on = run(true), off = run(false);
if (!on.sec.includes("team_role") || !on.sec.includes("team_spawn")) throw new Error("enabled protocol missing");
if (!on.sec.includes("显式授权")) throw new Error("authorization clause missing");
if (!on.sec.includes("team_review")) throw new Error("review contract missing");
if (off.sec !== "" || off.ctx !== "") throw new Error("disabled text should be empty");
if (on.childSec !== "" || on.childCtx !== "" || on.childTools !== "") throw new Error("child sessions must get empty team text");
console.log(JSON.stringify({ ok: true, order: on.order, protoChars: on.sec.length, ctxChars: on.ctx.length, disabledEmpty: true, childStripped: true, protoLen: TEAM_PROTOCOL.length, ctxLen: TEAM_CONTEXT.length }));
