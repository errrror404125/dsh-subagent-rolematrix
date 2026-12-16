import test from "node:test";
import assert from "node:assert/strict";
import { createSubagentsPresetBridge } from "../lib/host-bridge.mjs";

function makeSubagents() {
	const calls = [];
	const original = async function startActivation(spec, ...rest) {
		calls.push({ self: this, spec, rest });
		return { accepted: true };
	};
	return { svc: { startActivation: original }, calls, original };
}

test("host-bridge: stock host receives agentPreset/agentOptions by promptBlocks reference", async () => {
	const bridge = createSubagentsPresetBridge();
	const promptBlocks = [{ type: "text", text: "task" }];
	assert.equal(bridge.register(promptBlocks, { agentPreset: "role-x", agentOptions: { model: "m", reasoningEffort: "high" } }), true);
	const { svc, calls, original } = makeSubagents();
	assert.equal(bridge.attach(svc), true);
	assert.notEqual(svc.startActivation, original);
	const spec = { provider: "spawn", label: "t", delivery: "caller", request: { prompt: promptBlocks, parent: {} } };
	const out = await svc.startActivation(spec);
	assert.deepEqual(out, { accepted: true });
	assert.equal(calls.length, 1);
	assert.equal(calls[0].self, svc);
	assert.equal(calls[0].spec.provider, "spawn");
	assert.equal(calls[0].spec.request.prompt, promptBlocks);
	assert.equal(calls[0].spec.request.agentPreset, "role-x");
	assert.deepEqual(calls[0].spec.request.agentOptions, { model: "m", reasoningEffort: "high" });
	// Original spec/request objects are never mutated.
	assert.equal(spec.request.agentPreset, undefined);
	assert.equal(spec.request.agentOptions, undefined);
	bridge.detach();
});

test("host-bridge: unrelated activations pass through untouched", async () => {
	const bridge = createSubagentsPresetBridge();
	const registered = [{ type: "text", text: "mine" }];
	bridge.register(registered, { agentPreset: "role-x", agentOptions: { model: "m" } });
	const { svc, calls } = makeSubagents();
	bridge.attach(svc);
	const unrelated = { provider: "spawn", label: "other", delivery: "caller", request: { prompt: [{ type: "text", text: "other" }], parent: {} } };
	await svc.startActivation(unrelated);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].spec, unrelated);
	assert.equal(calls[0].spec.request.agentPreset, undefined);
	assert.equal(calls[0].spec.request.agentOptions, undefined);
	bridge.detach();
});

test("host-bridge: native agentPreset/agentOptions are never overwritten", async () => {
	const bridge = createSubagentsPresetBridge();
	const blocks = [{ type: "text", text: "both" }];
	bridge.register(blocks, { agentPreset: "role-new", agentOptions: { model: "new" } });
	const { svc, calls } = makeSubagents();
	bridge.attach(svc);
	const nativeSpec = { request: { prompt: blocks, parent: {}, agentPreset: "native", agentOptions: { model: "native" } } };
	await svc.startActivation(nativeSpec);
	assert.equal(calls[0].spec, nativeSpec);
	assert.equal(calls[0].spec.request.agentPreset, "native");
	assert.deepEqual(calls[0].spec.request.agentOptions, { model: "native" });
	// Only the missing field is injected.
	const partial = { request: { prompt: blocks, parent: {}, agentPreset: "native" } };
	await svc.startActivation(partial);
	assert.equal(calls[1].spec.request.agentPreset, "native");
	assert.deepEqual(calls[1].spec.request.agentOptions, { model: "new" });
	assert.equal(partial.request.agentOptions, undefined);
	bridge.detach();
});

test("host-bridge: attach failure degrades without throwing and records a reason", () => {
	const reasons = [];
	const bridge = createSubagentsPresetBridge({ warn: (r) => reasons.push(r) });
	assert.equal(bridge.attach(undefined), false);
	assert.equal(bridge.attach({}), false);
	const frozen = Object.freeze({ startActivation: async () => ({}) });
	assert.equal(bridge.attach(frozen), false);
	assert.equal(bridge.status().attached, false);
	assert.equal(bridge.status().wrapped, false);
	assert.match(String(bridge.status().reason), /attach failed/);
	assert.ok(reasons.length >= 2);
});

test("host-bridge: attach is idempotent and detach restores the original method", async () => {
	const bridge = createSubagentsPresetBridge();
	const blocks = [{ type: "text", text: "idem" }];
	bridge.register(blocks, { agentPreset: "role-i" });
	const { svc, calls, original } = makeSubagents();
	assert.equal(bridge.attach(svc), true);
	const wrapped = svc.startActivation;
	assert.equal(bridge.attach(svc), true);
	assert.equal(svc.startActivation, wrapped);
	assert.equal(bridge.status().attached, true);
	assert.equal(bridge.status().wrapped, true);
	const spec = { request: { prompt: blocks, parent: {} } };
	await svc.startActivation(spec);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].spec.request.agentPreset, "role-i");
	bridge.detach();
	assert.equal(svc.startActivation, original);
	assert.equal(bridge.status().attached, false);
	assert.equal(bridge.status().registrations, 0);
	// After detach the original is called with the untouched spec.
	await svc.startActivation(spec);
	assert.equal(calls[1].spec, spec);
	assert.equal(spec.request.agentPreset, undefined);
});

test("host-bridge: release removes only the released promptBlocks registration", async () => {
	const bridge = createSubagentsPresetBridge();
	const a = [{ type: "text", text: "a" }];
	const b = [{ type: "text", text: "b" }];
	bridge.register(a, { agentPreset: "role-a" });
	bridge.register(b, { agentPreset: "role-b" });
	const { svc, calls } = makeSubagents();
	bridge.attach(svc);
	bridge.release(a);
	await svc.startActivation({ request: { prompt: a, parent: {} } });
	await svc.startActivation({ request: { prompt: b, parent: {} } });
	assert.equal(calls[0].spec.request.agentPreset, undefined);
	assert.equal(calls[1].spec.request.agentPreset, "role-b");
	bridge.detach();
});

test("host-bridge: two bridge instances share one wrapper and restore only after the last detach", async () => {
	const first = createSubagentsPresetBridge();
	const second = createSubagentsPresetBridge();
	const { svc, original } = makeSubagents();
	assert.equal(first.attach(svc), true);
	const wrapper = svc.startActivation;
	assert.equal(second.attach(svc), true);
	assert.equal(svc.startActivation, wrapper);
	assert.equal(second.status().attached, true);
	assert.equal(second.status().wrapped, false);
	first.detach();
	assert.equal(svc.startActivation, wrapper);
	assert.equal(first.status().attached, false);
	second.detach();
	assert.equal(svc.startActivation, original);
	assert.equal(second.status().attached, false);
});
