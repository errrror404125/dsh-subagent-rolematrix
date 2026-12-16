import test from "node:test";
import assert from "node:assert/strict";
import { isAestheticReviewer, isVisualVerifier, pickVisualReviewer } from "../lib/index.js";

test("aesthetic judge qualification is explicit", () => {
	assert.equal(isAestheticReviewer({ tags: { "ui-visual": 5 } }), false);
	assert.equal(isAestheticReviewer({ aestheticJudge: true }), true);
});

test("visual verifier requires visual weight or visual-plus-implementation", () => {
	assert.equal(isVisualVerifier({ tags: { "ui-visual": 3, "ui-impl": 0 } }), true);
	assert.equal(isVisualVerifier({ tags: { "ui-impl": 5, "ui-visual": 0 } }), false);
	assert.equal(isVisualVerifier({ tags: { "ui-impl": 5, "ui-visual": 2 } }), true);
	assert.equal(isVisualVerifier({ tags: { "ui-visual": 2, "ui-impl": 4 } }), false);
});

test("visual chain skips implementer, disabled role and insufficient weight", () => {
	const roles = {
		executor: { enabled: true, tags: { "ui-visual": 4 } },
		disabled: { enabled: false, tags: { "ui-visual": 4 } },
		weak: { enabled: true, tags: { "ui-visual": 2 } },
		verifier: { enabled: true, name: "Verifier", provider: "x", model: "y", costTier: 1, tags: { "ui-visual": 3 } }
	};
	const picked = pickVisualReviewer(roles, { executedBy: "executor", chain: ["executor", "disabled", "weak", "verifier"] });
	assert.equal(picked.roleId, "verifier");
	assert.equal(picked.skipped.length, 3);
});
