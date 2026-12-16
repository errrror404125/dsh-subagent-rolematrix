/**
 * v5 plan slicing (progressive disclosure): inject only the Markdown section a
 * worker is responsible for, instead of the whole plan.
 * Pure helpers + one file read; no host imports.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/** Hard cap on characters injected into a spawn prompt. */
export const PLAN_SLICE_MAX_CHARS = 8000;

const HEADING_PATTERN = /^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const FENCE_PATTERN = /^(\s*)(`{3,}|~{3,})(.*)$/;

/** Parse headings: [{ level, title, line, start, end }] with line offsets. */
function scanHeadings(markdown) {
	const lines = markdown.split("\n");
	const headings = [];
	/** Open fenced code block: { char, len } or null. Lines inside a fence are never headings. */
	let fence = null;
	let offset = 0;
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i];
		const fenceMatch = FENCE_PATTERN.exec(line);
		if (fence !== null) {
			// Closing fence: same fence character, at least as long as the opener, no info string.
			if (fenceMatch && fenceMatch[2][0] === fence.char && fenceMatch[2].length >= fence.len && fenceMatch[3].trim() === "") {
				fence = null;
			}
			offset += line.length + 1;
			continue;
		}
		if (fenceMatch) {
			fence = { char: fenceMatch[2][0], len: fenceMatch[2].length };
			offset += line.length + 1;
			continue;
		}
		const match = HEADING_PATTERN.exec(line);
		if (match && match[2].trim() !== "") {
			headings.push({ level: match[1].length, title: match[2].trim(), line: i, start: offset, nextStart: offset + line.length + 1 });
		}
		offset += line.length + 1;
	}
	return { lines, headings };
}

function normalizeSection(section) {
	return String(section ?? "").replace(/^#+\s*/, "").trim();
}

/**
 * Extract the Markdown section whose heading matches `section`.
 * `section` may include leading '#'; matching is exact first, then substring
 * (case-insensitive). Extraction includes the start heading and stops before
 * the next heading of the same or a higher level. Throws readable errors on
 * empty section / no match.
 */
export function extractPlanSlice(markdown, section) {
	const text = (typeof markdown === "string" ? markdown : String(markdown ?? "")).replace(/\r\n?/g, "\n");
	const wanted = normalizeSection(section);
	if (wanted === "") throw new Error("plan_section 不能为空");
	const { headings } = scanHeadings(text);
	if (headings.length === 0) throw new Error("plan 中没有 Markdown 标题，无法切片：" + wanted);
	const needle = wanted.toLowerCase();
	let hit = headings.find((h) => h.title.toLowerCase() === needle);
	if (!hit) hit = headings.find((h) => h.title.toLowerCase().includes(needle));
	if (!hit) throw new Error("plan 中找不到标题节：" + wanted);
	const next = headings.find((h) => h.line > hit.line && h.level <= hit.level);
	const slice = text.slice(hit.start, next ? next.start : text.length).replace(/\s+$/, "");
	return slice;
}

function sha12(value) {
	return createHash("sha256").update(value, "utf8").digest("hex").slice(0, 12);
}

/**
 * Read the plan file, extract `section`, cap at PLAN_SLICE_MAX_CHARS.
 * @returns {{text:string, section:string, path:string, chars:number, sha256:string, truncated:boolean}}
 */
export function loadPlanSlice(planPath, section, options = {}) {
	const rawPath = typeof planPath === "string" ? planPath.trim() : "";
	if (rawPath === "") throw new Error("plan_path 不能为空");
	let markdown;
	try {
		markdown = readFileSync(options.readFile ?? rawPath, "utf8");
	} catch (error) {
		throw new Error("读取 plan 文件失败（" + rawPath + "）：" + String(error?.message ?? error));
	}
	const full = extractPlanSlice(markdown, section);
	const max = Number.isFinite(Number(options.maxChars)) && Number(options.maxChars) > 0 ? Math.trunc(Number(options.maxChars)) : PLAN_SLICE_MAX_CHARS;
	const truncated = full.length > max;
	const text = truncated ? full.slice(0, max) : full;
	return {
		text,
		section: normalizeSection(section),
		path: rawPath,
		chars: text.length,
		sha256: sha12(text),
		truncated
	};
}

/** basename that works for both separators on every platform. */
export function planBasename(planPath) {
	const parts = String(planPath ?? "").split(/[\\/]/);
	return parts[parts.length - 1] || "plan";
}

/**
 * Append a plan slice to a spawn prompt and return its metadata (never the full text).
 * composeSpawnPrompt(prompt, slice) -> { prompt, plan: {path, section, chars, sha256, truncated} | null }
 */
export function composeSpawnPrompt(prompt, slice) {
	const base = typeof prompt === "string" ? prompt : String(prompt ?? "");
	if (!slice || typeof slice !== "object" || typeof slice.text !== "string") return { prompt: base, plan: null };
	const section = String(slice.section ?? "");
	const hash = String(slice.sha256 ?? "");
	const header = "[Plan slice " + planBasename(slice.path) + "#" + section + " sha256:" + hash + "]";
	return {
		prompt: base + "\n\n" + header + "\n" + slice.text,
		plan: {
			path: String(slice.path ?? ""),
			section,
			chars: Number.isFinite(Number(slice.chars)) ? Number(slice.chars) : slice.text.length,
			sha256: hash,
			truncated: slice.truncated === true
		}
	};
}
