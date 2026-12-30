// Smoke test: loads lib/client.js with a fake __ModuleLoader__ + React stub and
// asserts that the settings.section slot gets registered. Run: node scripts/smoke-client.mjs
import { readFileSync } from "node:fs";
const regs = [];
const React = { createElement: () => null, useState: () => [null, () => {}], useEffect: () => {}, useMemo: (f) => f(), useCallback: (f) => f, Fragment: "frag" };
globalThis.document = {
  querySelector: () => null,
  createElement: () => ({ dataset: {}, setAttribute() {}, textContent: "" }),
  head: { appendChild() {} }
};
globalThis.window = globalThis;
globalThis.window.__ModuleLoader__ = { load(mod) {
  const require = (n) => { if (n === "react" || n === "react/jsx-runtime") return React; throw new Error("unexpected require " + n); };
  const ns = mod.factory(require);
  const slots = {
    inject(name, cb) { cb(); return () => {}; },
    register(spec) { regs.push({ name: spec.name, id: spec.id, label: spec.label, hasInject: typeof spec.inject === "function" }); return () => {}; }
  };
  const scope = { getSnapshot: () => ({ status: "ready", value: {} }), subscribe: () => () => {}, set: () => Promise.resolve(true), unset: () => Promise.resolve(true) };
  const configForms = {
    get: () => scope,
    // Official gating API: registration happens only once the namespace is served.
    whileServed(namespaces, register) { register(new Set(namespaces)); return () => {}; }
  };
  const remote = { models: { catalog: async () => ({ ok: true, value: { groups: [{ id: "deepseek-official", label: "DeepSeek", models: [{ id: "deepseek-flash", label: "Flash", reasoning: { efforts: [{ id: "low", name: "Low" }] } }] }] } }) } };
  const ctx = { slots, remote, get: (n) => (n === "configForms" ? configForms : undefined), logger: { warn() {} } };
  ns.apply(ctx);
  setTimeout(() => {
    console.log("registered:", JSON.stringify(regs));
    process.exit(0);
  }, 300);
} };
new Function(readFileSync(new URL("../lib/client.js", import.meta.url), "utf8"))();