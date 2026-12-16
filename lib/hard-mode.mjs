export function decideHardMode({ mode = "NORMAL", rounds = 0, repeatedFindings = false, escalated = false, userSaidStuck = false, planSpawnsUsed = 0, planSpawnsCap = 1, soloRounds = 0, findingsUnchangedRounds = 0, maxSoloRounds = 6 } = {}) {
	const result = (nextMode, action, roleId, why) => ({ mode: nextMode, action, roleId, why });
	if (mode === "NORMAL") {
		if (userSaidStuck || escalated || (repeatedFindings && rounds >= 2)) return result("HARD_PLAN", "enter_hard_plan", "planner-astra", "任务已卡住或问题重复，进入困难任务规划。");
		return result("NORMAL", "stay", null, "任务未触发困难模式，继续常规流程。");
	}
	if (mode === "HARD_PLAN") {
		if (planSpawnsCap === 0) return result("HARD_SOLO", "enter_hard_solo", "aesthetic-executor", "突围规划配额为零，跳过规划，由 aesthetic-executor 全权接管。");
		if (planSpawnsUsed < planSpawnsCap) return result("HARD_PLAN", "stay", "planner-astra", "仍有突围规划配额，先完成困难任务规划。");
		return result("HARD_EXEC", "enter_hard_exec", "aesthetic-executor", "突围规划配额已用完，转入强力执行。");
	}
	if (mode === "HARD_EXEC") {
		if (findingsUnchangedRounds >= 2) return result("HARD_SOLO", "enter_hard_solo", "aesthetic-executor", "连续两轮问题未变化，由 aesthetic-executor 全权接管。");
		if (soloRounds >= maxSoloRounds) return result("HARD_EXEC", "halt", null, "已达到单线轮数上限，强制停止并交由用户决策。");
		return result("HARD_EXEC", "stay", "aesthetic-executor", "困难执行仍在推进，继续检查下一轮结果。");
	}
	if (mode === "HARD_SOLO") {
		if (findingsUnchangedRounds >= 2 || soloRounds >= maxSoloRounds) return result("HARD_SOLO", "halt", null, "困难任务达到强停条件，停止自动循环并交由用户决策。");
		return result("HARD_SOLO", "stay", "aesthetic-executor", "Astra 全权接管该任务（不受单任务预算闸限制），尚未触发强停条件。");
	}
	return result(mode, "halt", null, "未知困难模式状态，强制停止以避免错误循环。");
}
