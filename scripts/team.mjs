#!/usr/bin/env node
// dsh-subagent-rolematrix CLI: doctor / verify / traits / prompts / roles (no external deps).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const VALUE_OPTIONS = new Set(["--file", "--out", "--profile"]);
const BOOL_OPTIONS = new Set(["--json", "--strict", "--dry-run", "--write", "--no-plugin", "--help", "-h"]);

const OLD_NAME = "dsh-subgant-rolematrix";
const NEW_NAME = "dsh-subagent-rolematrix";

function parseArgv(list) {
  const positionals = [];
  const opts = {};
  for (let i = 0; i < list.length; i++) {
    const arg = list[i];
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    let name = arg;
    let value;
    const eq = arg.indexOf("=");
    if (arg.startsWith("--") && eq > 2) {
      name = arg.slice(0, eq);
      value = arg.slice(eq + 1);
    }
    if (VALUE_OPTIONS.has(name)) {
      if (value === undefined) {
        if (i + 1 < list.length) value = list[++i];
        else value = "";
      }
      opts[name] = value;
    } else if (BOOL_OPTIONS.has(name)) {
      opts[name] = value === undefined ? true : !(value === "false" || value === "0");
    } else {
      opts[name] = value === undefined ? true : value;
    }
  }
  return { positionals, opts };
}

const { positionals, opts } = parseArgv(argv);
const command = positionals[0] || "help";
const flags = new Set(Object.keys(opts));
const JSON_OUT = !!opts["--json"];
const STRICT = !!opts["--strict"];
const DRY_RUN = !!opts["--dry-run"];

const home = os.homedir();
const teamsDir = process.env.DSH_TEAMS_DIR || path.join(home, ".dsh", "teams");
const rolesFile = process.env.DSH_TEAM_ROLES_FILE || path.join(teamsDir, "roles.json");

function rel(p) {
  return path.relative(ROOT, p).split(path.sep).join("/");
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    timeout: opts.timeout || 300000,
    env: { ...process.env, ...(opts.env || {}) },
  });
  return {
    code: r.status == null ? 1 : r.status,
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    error: r.error ? String(r.error.message) : "",
  };
}

function tail(text, n = 600) {
  const t = String(text || "").trim();
  return t.length > n ? "..." + t.slice(-n) : t;
}

function finish(checks, { json, extra } = {}) {
  const summary = {
    pass: checks.filter((c) => c.status === "pass").length,
    warn: checks.filter((c) => c.status === "warn").length,
    fail: checks.filter((c) => c.status === "fail").length,
  };
  const ok = summary.fail === 0;
  if (JSON_OUT) {
    console.log(JSON.stringify({ ok, ...(extra || {}), checks, summary }, null, 2));
  } else if (!json) {
    for (const c of checks) {
      const tag = c.status.toUpperCase();
      console.log(`${tag} ${c.name}${c.detail ? " :: " + c.detail : ""}`);
    }
    console.log(`SUMMARY pass=${summary.pass} warn=${summary.warn} fail=${summary.fail}`);
  }
  return ok ? 0 : 1;
}

async function importLib(name) {
  return import(pathToFileURL(path.join(ROOT, "lib", name)).href + `?t=${Date.now()}`);
}

// ---------- verify ----------
async function cmdVerify() {
  const checks = [];
  const add = (name, status, detail = "") => checks.push({ name, status, detail });

  // 1. syntax checks
  const syntaxFiles = [
    "lib/client.js",
    "lib/index.js",
    "lib/prompt-profiles.mjs",
    "lib/traits.mjs",
    "scripts/team.mjs",
  ];
  for (const f of syntaxFiles) {
    const abs = path.join(ROOT, f);
    if (!fs.existsSync(abs)) {
      add(`syntax:${f}`, "fail", "missing file");
      continue;
    }
    const r = run(process.execPath, ["--check", abs]);
    add(`syntax:${f}`, r.code === 0 ? "pass" : "fail", r.code === 0 ? "" : tail(r.stderr || r.error));
  }
  // Retired worker backend: tool-card MCP workers were removed; these modules must stay gone.
  for (const f of ["lib/mcp-servers.mjs", "lib/tool-cards.mjs"]) {
    const gone = !fs.existsSync(path.join(ROOT, f));
    add(`retired:${f}`, gone ? "pass" : "fail", gone ? "removed" : "must stay removed (tool-card/MCP-worker backend)");
  }

  // 2. unit tests (exclude cli.test.mjs to avoid recursion)
  if (process.env.DSH_TEAM_CLI_VERIFY === "1") {
    add("tests", "pass", "skipped nested verify (DSH_TEAM_CLI_VERIFY=1)");
  } else {
    const testDir = path.join(ROOT, "test");
    const files = fs.existsSync(testDir)
      ? fs
          .readdirSync(testDir)
          .filter((n) => n.endsWith(".test.mjs") && n !== "cli.test.mjs")
          .sort()
          .map((n) => path.join(testDir, n))
      : [];
    if (files.length === 0) {
      // Packed tarballs do not ship test/; that is not a failure.
      add("tests", "pass", "skipped: test/ not present (packed tarball or trimmed install)");
    } else {
      const r = run(process.execPath, ["--test", ...files], { timeout: 600000 });
      const out = `${r.stdout}\n${r.stderr}`;
      const m = out.match(/# fail (\d+)/);
      const failCount = m ? Number(m[1]) : r.code === 0 ? 0 : 1;
      add(
        "tests",
        r.code === 0 && failCount === 0 ? "pass" : "fail",
        `${files.length} files (excludes cli.test.mjs); fail=${failCount}` + (r.code === 0 ? "" : " :: " + tail(out)),
      );
    }
  }

  // 3. package.json parse
  let pkg = null;
  try {
    const pkgPath = path.join(ROOT, "package.json");
    pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    const nameOk = pkg.name === NEW_NAME;
    const binOk = !!(pkg.bin && pkg.bin[NEW_NAME] === "./scripts/team.mjs");
    add(
      "package.json",
      nameOk && binOk ? "pass" : "fail",
      `name=${pkg.name} version=${pkg.version}` +
        (nameOk ? "" : ` (expected name=${NEW_NAME})`) +
        (binOk ? "" : ` (bin.${NEW_NAME} missing)`),
    );
  } catch (e) {
    add("package.json", "fail", String(e.message));
  }

  // 4. npm pack --dry-run
  // Prefer running npm-cli.js with the current node (no shell, no .cmd deprecation warning).
  const npmCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  const useNpmCli = fs.existsSync(npmCli);
  const pack = useNpmCli
    ? spawnSync(process.execPath, [npmCli, "pack", "--dry-run", "--json"], { cwd: ROOT, encoding: "utf8", timeout: 120000 })
    : spawnSync("npm", ["pack", "--dry-run", "--json"], { cwd: ROOT, encoding: "utf8", timeout: 120000, shell: true });
  if (pack.status !== 0) {
    add("npm-pack", "fail", tail(pack.stderr || pack.stdout || (pack.error && pack.error.message)));
  } else {
    let paths = [];
    try {
      const jsonText = (pack.stdout || "").trim();
      const start = jsonText.indexOf("[");
      const parsed = JSON.parse(jsonText.slice(start));
      const entry = Array.isArray(parsed) ? parsed[0] : parsed;
      paths = (entry.files || []).map((f) => f.path);
    } catch (e) {
      add("npm-pack", "fail", "cannot parse npm pack --json: " + e.message);
    }
    if (paths.length) {
      const required = [
        "model-allowlist.json",
        "scripts/team.mjs",
        "lib/traits.mjs",
        "lib/prompt-profiles.mjs",
        "team-core.patch.yml",
        "docs/handoff-templates.md",
        "docs/parallel-workflow.md",
      ];
      const missing = required.filter((x) => !paths.includes(x));
      const bak = paths.filter((x) => x.endsWith(".bak") || /\.bak[-.]/.test(x));
      const retired = ["lib/mcp-servers.mjs", "lib/tool-cards.mjs"].filter((x) => paths.includes(x));
      add(
        "npm-pack",
        missing.length === 0 && bak.length === 0 && retired.length === 0 ? "pass" : "fail",
        `${paths.length} files; missing=[${missing.join(",")}]; bak=[${bak.join(",")}]; retired=[${retired.join(",")}]`,
      );
    }
  }

  // 5. import lib/index.js
  try {
    const idx = await importLib("index.js");
    const needed = ["PROMPT_PROFILES", "TRAIT_LIBRARY", "resolvePromptFragments", "TRAITS_ROUTE"];
    const missing = needed.filter((k) => !(k in idx));
    add("import:lib/index.js", missing.length === 0 ? "pass" : "fail", missing.length ? "missing exports: " + missing.join(",") : "");
  } catch (e) {
    add("import:lib/index.js", "fail", String(e.message));
  }

  return finish(checks);
}

// ---------- doctor ----------
async function cmdDoctor() {
  const checks = [];
  const add = (name, status, detail = "") => checks.push({ name, status, detail });

  // node version
  const major = Number(process.versions.node.split(".")[0]);
  add("node-version", major >= 18 ? "pass" : "fail", `v${process.versions.node} (need >=18)`);

  // required package files
  const files = [
    "package.json",
    "README.md",
    "team-core.patch.yml",
    "cordis.patch.yml",
    "model-allowlist.json",
    "lib/index.js",
    "lib/client.js",
    "lib/prompt-profiles.mjs",
    "lib/traits.mjs",
    "scripts/team.mjs",
  ];
  for (const f of files) {
    const ok = fs.existsSync(path.join(ROOT, f));
    add(`file:${f}`, ok ? "pass" : "fail", ok ? "" : "missing");
  }
  // Retired worker backend modules (tool-card MCP workers) must not reappear in the package tree.
  for (const f of ["lib/mcp-servers.mjs", "lib/tool-cards.mjs"]) {
    const gone = !fs.existsSync(path.join(ROOT, f));
    add(`retired:${f}`, gone ? "pass" : "fail", gone ? "removed" : "must stay removed (tool-card/MCP-worker backend)");
  }

  // package.json required items
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    const filesArr = Array.isArray(pkg.files) ? pkg.files : [];
    for (const need of ["scripts/team.mjs", "lib/traits.mjs", "lib/prompt-profiles.mjs", "model-allowlist.json", "team-core.patch.yml"]) {
      const ok = filesArr.includes(need);
      add(`package.files:${need}`, ok ? "pass" : "fail", ok ? "" : "not in files[]");
    }
    const binOk = !!(pkg.bin && pkg.bin[NEW_NAME] === "./scripts/team.mjs");
    add("package.bin", binOk ? "pass" : "fail", binOk ? `${NEW_NAME} -> ./scripts/team.mjs` : `bin.${NEW_NAME} missing`);
    const scriptsOk = !!(pkg.scripts && pkg.scripts.test && pkg.scripts.verify && pkg.scripts.doctor);
    add("package.scripts", scriptsOk ? "pass" : "fail", scriptsOk ? Object.keys(pkg.scripts).join(",") : "scripts test/verify/doctor missing");
    add("package.type", pkg.type === "module" ? "pass" : "fail", `type=${pkg.type}`);
  } catch (e) {
    add("package.json", "fail", String(e.message));
  }

  // lib exports
  try {
    const idx = await importLib("index.js");
    const needed = [
      "PROMPT_PROFILES",
      "TRAIT_LIBRARY",
      "TRAIT_GROUPS",
      "TRAITS_ROUTE",
      "resolvePromptFragments",
      "TEAM_WORKFLOW_SKILL",
    ];
    const missing = needed.filter((k) => !(k in idx));
    add("lib/index.js exports", missing.length === 0 ? "pass" : "fail", missing.length ? "missing: " + missing.join(",") : needed.join(","));
  } catch (e) {
    add("lib/index.js exports", "fail", String(e.message));
  }
  try {
    const pp = await importLib("prompt-profiles.mjs");
    const needed = ["PROMPT_PROFILES", "TEAM_PROTOCOL_COMPACT", "TEAM_ENTRY_COMPACT", "TEAM_PROTOCOL_MINIMAL", "TEAM_ENTRY_MINIMAL", "resolvePromptFragments"];
    const missing = needed.filter((k) => !(k in pp));
    add("lib/prompt-profiles.mjs exports", missing.length === 0 ? "pass" : "fail", missing.length ? "missing: " + missing.join(",") : "");
  } catch (e) {
    add("lib/prompt-profiles.mjs exports", "fail", String(e.message));
  }
  try {
    const tr = await importLib("traits.mjs");
    const n = Array.isArray(tr.TRAIT_LIBRARY) ? tr.TRAIT_LIBRARY.length : 0;
    add("lib/traits.mjs exports", n > 0 && "TRAIT_GROUPS" in tr && "TRAITS_ROUTE" in tr ? "pass" : "fail", `${n} traits`);
  } catch (e) {
    add("lib/traits.mjs exports", "fail", String(e.message));
  }

  // user data files (missing = WARN)
  for (const f of ["roles.json", "team-spawns.json"]) {
    const p = path.join(teamsDir, f);
    const exists = fs.existsSync(p);
    add(`data:${rel(p) || p}`, exists ? "pass" : "warn", exists ? "present" : "not found (optional)");
  }

  // active roles file structure check (missing = WARN, invalid = FAIL)
  if (!fs.existsSync(rolesFile)) {
    add("roles-file", "warn", `${rolesFile}: not found (optional)`);
  } else {
    try {
      const raw = fs.readFileSync(rolesFile, "utf8");
      let data;
      try {
        data = JSON.parse(raw);
      } catch (e) {
        add("roles-file", "fail", `${rolesFile}: invalid JSON (${e.message})`);
        data = undefined;
      }
      if (data !== undefined) {
        const res = checkRolesDocument(data);
        add("roles-file", res.ok ? "pass" : "fail", res.ok ? `${rolesFile}: ${res.roles.length} role(s)` : `${rolesFile}: ${res.error}`);
      }
    } catch (e) {
      add("roles-file", "fail", `${rolesFile}: ${e.message}`);
    }
  }

  // team-core marker
  try {
    const core = fs.readFileSync(path.join(ROOT, "team-core.patch.yml"), "utf8");
    add("team-core", core.trim().length > 0 ? "pass" : "fail", `${core.length} bytes`);
  } catch (e) {
    add("team-core", "fail", String(e.message));
  }

  const summary = {
    pass: checks.filter((c) => c.status === "pass").length,
    warn: checks.filter((c) => c.status === "warn").length,
    fail: checks.filter((c) => c.status === "fail").length,
  };
  const ok = summary.fail === 0 && (!STRICT || summary.warn === 0);
  if (JSON_OUT) {
    console.log(JSON.stringify({ ok, strict: STRICT, checks, summary }, null, 2));
  } else {
    for (const c of checks) console.log(`${c.status.toUpperCase()} ${c.name}${c.detail ? " :: " + c.detail : ""}`);
    console.log(`SUMMARY pass=${summary.pass} warn=${summary.warn} fail=${summary.fail}${STRICT ? " (strict)" : ""}`);
  }
  return ok ? 0 : 1;
}

// ---------- traits ----------
async function cmdTraits() {
  const { TRAIT_GROUPS, TRAIT_LIBRARY, traitsPayload } = await importLib("traits.mjs");
  if (JSON_OUT) {
    console.log(JSON.stringify(traitsPayload(), null, 2));
    return 0;
  }
  console.log(`Traits (${TRAIT_LIBRARY.length}) groups: ${TRAIT_GROUPS.join(", ")}`);
  for (const g of TRAIT_GROUPS) {
    console.log(`\n[${g}]`);
    for (const t of TRAIT_LIBRARY.filter((x) => x.group === g)) {
      console.log(`  ${t.id} :: ${t.label} — ${t.description}`);
    }
  }
  return 0;
}

// ---------- prompts ----------
function chars(s) {
  return [...String(s || "")].length;
}

async function cmdPrompts() {
  const pp = await importLib("prompt-profiles.mjs");
  const standardP = chars(pp.TEAM_PROTOCOL);
  const standardE = chars(pp.TEAM_ENTRY_DIRECTIVE);
  const frags = {
    compact: { protocol: pp.TEAM_PROTOCOL_COMPACT, entry: pp.TEAM_ENTRY_COMPACT },
    standard: { protocol: pp.TEAM_PROTOCOL, entry: pp.TEAM_ENTRY_DIRECTIVE },
    minimal: { protocol: pp.TEAM_PROTOCOL_MINIMAL, entry: pp.TEAM_ENTRY_MINIMAL },
  };
  const profiles = {};
  for (const [id, f] of Object.entries(frags)) {
    const pc = chars(f.protocol);
    const ec = chars(f.entry);
    profiles[id] = {
      label: pp.PROMPT_PROFILES[id]?.label || id,
      protocolChars: pc,
      entryChars: ec,
      totalChars: pc + ec,
      standardTotalChars: standardP + standardE,
      protocolSavedRatio: standardP ? Number((1 - pc / standardP).toFixed(4)) : 0,
      entrySavedRatio: standardE ? Number((1 - ec / standardE).toFixed(4)) : 0,
      totalSavedRatio: standardP + standardE ? Number((1 - (pc + ec) / (standardP + standardE)).toFixed(4)) : 0,
    };
  }
  if (JSON_OUT) {
    console.log(JSON.stringify({ ok: true, defaultProfile: pp.DEFAULT_PROMPT_PROFILE, profiles }, null, 2));
    return 0;
  }
  console.log(`Prompt profiles (chars; baseline standard protocol=${standardP} entry=${standardE} total=${standardP + standardE})`);
  for (const [id, p] of Object.entries(profiles)) {
    console.log(
      `${id.padEnd(8)} protocol=${String(p.protocolChars).padStart(4)} entry=${String(p.entryChars).padStart(4)} total=${String(p.totalChars).padStart(4)} ` +
        `saved protocol=${(p.protocolSavedRatio * 100).toFixed(1)}% entry=${(p.entrySavedRatio * 100).toFixed(1)}% total=${(p.totalSavedRatio * 100).toFixed(1)}%`,
    );
  }
  return 0;
}

// ---------- roles helpers ----------
function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function checkRolesDocument(data) {
  let roles;
  if (Array.isArray(data)) roles = data;
  else if (isPlainObject(data)) {
    if (!Array.isArray(data.roles)) return { ok: false, error: '"roles" must be an array', roles: [] };
    roles = data.roles;
  } else {
    return { ok: false, error: "roles file must be a JSON object or array", roles: [] };
  }
  for (let i = 0; i < roles.length; i++) {
    const r = roles[i];
    if (!isPlainObject(r)) return { ok: false, error: `roles[${i}] must be an object`, roles };
    for (const k of ["id", "provider", "model"]) {
      if (typeof r[k] !== "string" || r[k].trim() === "") {
        return { ok: false, error: `roles[${i}].${k} must be a non-empty string`, roles };
      }
    }
  }
  return { ok: true, error: "", roles };
}

function readRolesDocument(file, { allowMissing = false } = {}) {
  if (!fs.existsSync(file)) {
    if (allowMissing) return { exists: false, version: 1, roles: [], raw: "" };
    throw new Error(`roles file not found: ${file}`);
  }
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    throw new Error(`cannot read roles file ${file}: ${e.message}`);
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    throw new Error(`invalid JSON in roles file ${file}: ${e.message}`);
  }
  let roles;
  if (Array.isArray(data)) roles = data;
  else if (isPlainObject(data)) {
    if (!Array.isArray(data.roles)) throw new Error(`invalid roles file ${file}: "roles" must be an array`);
    roles = data.roles;
  } else {
    throw new Error(`invalid roles file ${file}: must be a JSON object or array`);
  }
  const version = isPlainObject(data) && data.version != null ? data.version : 1;
  return { exists: true, version, roles, raw };
}

function loadAllowlist() {
  const allowFile = path.join(ROOT, "model-allowlist.json");
  let data;
  try {
    data = JSON.parse(fs.readFileSync(allowFile, "utf8"));
  } catch (e) {
    throw new Error(`cannot read model-allowlist.json: ${e.message}`);
  }
  if (!isPlainObject(data)) throw new Error("model-allowlist.json must be a JSON object");
  for (const [provider, models] of Object.entries(data)) {
    if (!Array.isArray(models) || !models.every((m) => typeof m === "string")) {
      throw new Error(`model-allowlist.json: "${provider}" must map to an array of model strings`);
    }
  }
  return data;
}

function formatBackupStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function backupRolesFile(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const base = `${file}.bak-${formatBackupStamp()}`;
  let target = base;
  for (let n = 2; fs.existsSync(target); n++) target = `${base}-${n}`;
  const raw = fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0);
  fs.writeFileSync(target, raw);
  return target;
}

function atomicWriteFile(file, content) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.tmp-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, file);
  } catch (e) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {}
    throw e;
  }
}

function fail(message) {
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, error: message }, null, 2));
  else console.error(`ERROR: ${message}`);
  return 1;
}

// ---------- roles ----------
function cmdRolesExport() {
  const outOpt = opts["--out"];
  if (!outOpt) return fail("roles export requires --out <file>");
  const out = path.resolve(outOpt);
  let doc;
  try {
    doc = readRolesDocument(rolesFile);
  } catch (e) {
    return fail(e.message);
  }
  const version = doc.version != null ? doc.version : 1;
  const payload = { version, roles: doc.roles };
  const content = JSON.stringify(payload, null, 2) + "\n";
  try {
    atomicWriteFile(out, content);
  } catch (e) {
    return fail(`cannot write export ${out}: ${e.message}`);
  }
  const bytes = Buffer.byteLength(content);
  if (JSON_OUT) {
    console.log(JSON.stringify({ ok: true, out, version, roles: doc.roles.length, bytes }, null, 2));
  } else {
    console.log(`Exported ${doc.roles.length} role(s) (version ${version}) to ${out} (${bytes} bytes)`);
  }
  return 0;
}

function cmdRolesWrite(action) {
  const idArg = positionals[2];
  if (idArg === undefined || String(idArg).trim() === "") return fail(`roles ${action} requires <id>`);
  const id = String(idArg).trim();
  const fileOpt = opts["--file"];
  if (!fileOpt) return fail(`roles ${action} requires --file <json>`);

  let roleInput;
  try {
    roleInput = JSON.parse(fs.readFileSync(path.resolve(fileOpt), "utf8"));
  } catch (e) {
    return fail(`cannot read role JSON ${fileOpt}: ${e.message}`);
  }
  if (!isPlainObject(roleInput)) return fail(`role JSON ${fileOpt} must be a JSON object`);
  for (const k of ["name", "provider", "model"]) {
    if (typeof roleInput[k] !== "string" || roleInput[k].trim() === "") {
      return fail(`role field "${k}" is required and must be a non-empty string`);
    }
  }
  let allowlist;
  try {
    allowlist = loadAllowlist();
  } catch (e) {
    return fail(e.message);
  }
  const provider = roleInput.provider;
  const model = roleInput.model;
  if (!Object.prototype.hasOwnProperty.call(allowlist, provider)) {
    return fail(`provider "${provider}" is not in model-allowlist.json`);
  }
  if (!allowlist[provider].includes(model)) {
    return fail(`model "${model}" is not allowed for provider "${provider}"`);
  }

  let doc;
  try {
    doc = readRolesDocument(rolesFile, { allowMissing: action === "add" });
  } catch (e) {
    return fail(e.message);
  }
  const roles = doc.roles.slice();
  let idx = -1;
  for (let i = 0; i < roles.length; i++) {
    if (isPlainObject(roles[i]) && roles[i].id === id) {
      idx = i;
      break;
    }
  }
  if (action === "add" && idx !== -1) return fail(`role id "${id}" already exists`);
  if (action === "set" && idx === -1) return fail(`role id "${id}" not found`);

  const role = { ...roleInput, id };
  const nextRoles = action === "add" ? [...roles, role] : roles.map((r, i) => (i === idx ? role : r));
  const version = doc.version != null ? doc.version : 1;
  const content = JSON.stringify({ version, roles: nextRoles }, null, 2) + "\n";

  if (DRY_RUN) {
    if (JSON_OUT) {
      console.log(JSON.stringify({ ok: true, dryRun: true, action, id, provider, model, file: rolesFile, role }, null, 2));
    } else {
      console.log(`DRY-RUN ${action} id=${id} provider=${provider} model=${model} file=${rolesFile} (no files written)`);
    }
    return 0;
  }

  let backup;
  try {
    backup = backupRolesFile(rolesFile);
    atomicWriteFile(rolesFile, content);
  } catch (e) {
    return fail(`failed to write roles file ${rolesFile}: ${e.message}${backup ? ` (backup: ${backup})` : ""}`);
  }
  if (JSON_OUT) {
    console.log(JSON.stringify({ ok: true, action, id, file: rolesFile, backup, roles: nextRoles.length }, null, 2));
  } else {
    console.log(`${action === "add" ? "Added" : "Updated"} role ${id} in ${rolesFile} (roles=${nextRoles.length}, backup=${backup})`);
  }
  return 0;
}

function cmdRolesSummary() {
  if (!fs.existsSync(rolesFile)) {
    if (JSON_OUT) {
      console.log(JSON.stringify({ ok: true, warn: true, file: rolesFile, exists: false, roles: [], message: "roles.json not found" }, null, 2));
    } else {
      console.log(`WARN roles file not found: ${rolesFile}`);
    }
    return 0;
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(rolesFile, "utf8"));
  } catch (e) {
    if (JSON_OUT) console.log(JSON.stringify({ ok: false, file: rolesFile, error: String(e.message) }, null, 2));
    else console.log(`FAIL cannot parse ${rolesFile}: ${e.message}`);
    return 1;
  }
  const roles = Array.isArray(data) ? data : Array.isArray(data.roles) ? data.roles : [];
  const rows = roles.map((r) => ({
    id: r.id,
    name: r.name,
    enabled: !!r.enabled,
    provider: r.provider,
    model: r.model,
    reasoningEffort: r.reasoningEffort,
    description: r.description ? String(r.description).slice(0, 60) : "",
  }));
  const enabled = rows.filter((r) => r.enabled);
  if (JSON_OUT) {
    console.log(
      JSON.stringify(
        { ok: true, file: rolesFile, exists: true, total: rows.length, enabled: enabled.length, enabledIds: enabled.map((r) => r.id), roles: rows },
        null,
        2,
      ),
    );
    return 0;
  }
  console.log(`Roles file: ${rolesFile}`);
  console.log(`Total=${rows.length} enabled=${enabled.length}`);
  for (const r of rows) {
    console.log(`  [${r.enabled ? "x" : " "}] ${r.id} (${r.name || ""}) ${r.provider}/${r.model} effort=${r.reasoningEffort || "-"}`);
  }
  return 0;
}

function idBlocks(text, id) {
  const lines = String(text).split(/\r?\n/);
  const out = [];
  const re = new RegExp("^\\s*-\\s*id:\\s*" + id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*$");
  for (let i = 0; i < lines.length; i++) {
    if (!re.test(lines[i])) continue;
    const block = [lines[i]];
    for (let j = i + 1; j < lines.length; j++) {
      if (/^\s*-\s*(id:|insert:)/.test(lines[j])) break;
      block.push(lines[j]);
    }
    out.push(block.join("\n"));
  }
  return out;
}
function hasId(text, id) { return idBlocks(text, id).length > 0; }
function isDisabled(text, id) { return idBlocks(text, id).some((block) => /disabled:\s*true\s*$/m.test(block)); }

function backupFile(file, stamp = formatBackupStamp()) {
  const base = `${file}.bak-${stamp}`;
  let target = base;
  for (let n = 2; fs.existsSync(target); n++) target = `${base}-${n}`;
  fs.copyFileSync(file, target);
  return target;
}

/** Rename the plugin row id/name (and plugin source strings) in cordis.patch.yml, keeping config/roles intact. */
function migrateCordisNames(text) {
  let count = 0;
  const lines = String(text).split(/\r?\n/).map((line) => {
    if (!/^\s*(?:-\s*)?(?:id|name):\s*['"]?dsh-subgant-rolematrix['"]?\s*(?:#.*)?$/.test(line)) return line;
    count++;
    return line.replace(OLD_NAME, NEW_NAME);
  });
  return { text: lines.join("\n"), count };
}

/** Rename old package-name strings in the profile package.json (dependencies + dsh.profile.bundles). */
function migrateProfilePackage(file) {
  const res = { file, exists: false, changed: false, changes: [], warnings: [], data: null, content: "" };
  if (!fs.existsSync(file)) return res;
  res.exists = true;
  try {
    res.data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    res.warnings.push(`cannot parse ${file}: ${e.message}`);
    return res;
  }
  const data = res.data;
  if (!isPlainObject(data)) {
    res.warnings.push(`${file}: package.json is not an object`);
    return res;
  }
  for (const section of ["dependencies", "optionalDependencies", "devDependencies"]) {
    const deps = data[section];
    if (!isPlainObject(deps) || !Object.prototype.hasOwnProperty.call(deps, OLD_NAME)) continue;
    if (!Object.prototype.hasOwnProperty.call(deps, NEW_NAME)) deps[NEW_NAME] = deps[OLD_NAME];
    delete deps[OLD_NAME];
    res.changes.push(`${section}.${OLD_NAME} -> ${NEW_NAME}`);
    res.changed = true;
  }
  const bundles = data?.dsh?.profile?.bundles;
  if (Array.isArray(bundles) && bundles.includes(OLD_NAME)) {
    const seen = new Set();
    const next = [];
    for (const item of bundles) {
      const value = item === OLD_NAME ? NEW_NAME : item;
      if (seen.has(value)) continue;
      seen.add(value);
      next.push(value);
    }
    bundles.splice(0, bundles.length, ...next);
    res.changes.push(`dsh.profile.bundles ${OLD_NAME} -> ${NEW_NAME}`);
    res.changed = true;
  }
  if (res.changed) res.content = JSON.stringify(data, null, 2) + "\n";
  return res;
}

function profilePluginPresent(profileDir, pkgData) {
  const data = isPlainObject(pkgData) ? pkgData : {};
  const deps = {
    ...(isPlainObject(data.dependencies) ? data.dependencies : {}),
    ...(isPlainObject(data.optionalDependencies) ? data.optionalDependencies : {}),
  };
  const bundles = data?.dsh?.profile?.bundles;
  return !!(
    deps[NEW_NAME] ||
    (Array.isArray(bundles) && bundles.includes(NEW_NAME)) ||
    fs.existsSync(path.join(profileDir, "node_modules", NEW_NAME))
  );
}

function resolveDshBin() {
  const override = String(process.env.DSH_TEAM_DSH_BIN || "").trim();
  if (override !== "") {
    if (/\.(?:mjs|cjs|js)$/i.test(override)) {
      return { cmd: process.execPath, argsPrefix: [override], shell: false, label: override };
    }
    return { cmd: override, argsPrefix: [], shell: process.platform === "win32", label: override };
  }
  return { cmd: "dsh", argsPrefix: [], shell: process.platform === "win32", label: "dsh" };
}

function pluginAddPlan(profile) {
  const bin = resolveDshBin();
  return {
    cmd: bin.cmd,
    args: [...bin.argsPrefix, "plugin", "--profile", profile, "add", `link:${ROOT}`],
    shell: bin.shell,
    display: `${bin.label} plugin --profile ${profile} add link:${ROOT}`,
  };
}

function runPluginAdd(plan) {
  const r = spawnSync(plan.cmd, plan.args, { cwd: ROOT, encoding: "utf8", timeout: 300000, shell: plan.shell, env: process.env });
  return {
    ok: r.status === 0,
    code: r.status == null ? 1 : r.status,
    stdout: tail(r.stdout),
    stderr: tail(r.stderr || (r.error && r.error.message)),
  };
}

function describeInstallAction(x) {
  if (x.action === "migrate") return `migrate ${x.target}: ${x.from} -> ${x.to} (${x.count} line(s))`;
  if (x.action === "migrate-package") return `migrate ${x.file}: ${x.changes.join("; ")}`;
  if (x.action === "rename-link") return `rename ${x.from} -> ${x.to}`;
  if (x.action === "plugin-add") return `plugin-add: ${x.command}`;
  return `${x.action}${x.id ? " " + x.id : ""}`;
}

function cmdInstall() {
  const profile = String(opts["--profile"] || "web");
  const write = !!opts["--write"];
  const noPlugin = !!opts["--no-plugin"];
  const dshHome = process.env.DSH_HOME || path.join(home, ".dsh");
  const profileDir = path.join(dshHome, "profiles", profile);
  const patchFile = path.join(profileDir, "cordis.patch.yml");
  const pkgFile = path.join(profileDir, "package.json");
  if (!fs.existsSync(patchFile)) {
    return fail("profile patch not found: " + patchFile);
  }
  const original = fs.readFileSync(patchFile, "utf8");
  const warnings = [];
  const actions = [];

  // (a) migrate old row id/name in cordis.patch.yml (config/roles kept verbatim).
  const migrated = migrateCordisNames(original);
  let text = migrated.text;
  if (migrated.count > 0) {
    actions.push({ action: "migrate", target: "cordis.patch.yml", from: OLD_NAME, to: NEW_NAME, count: migrated.count });
  }

  // (c) native collaboration: enable native subagent/team tools instead of disabling them,
  // and insert the DSH 0.4 native agent-team rows when missing.
  const enableIds = ["tool-subagent-control", "tool-subagent-list-agents", "tool-subagent", "tool-subagent-fork", "tool-agent-team"];
  for (const id of enableIds) {
    if (hasId(text, id) && isDisabled(text, id)) actions.push({ action: "enable", id });
  }
  const inserts = [];
  if (!hasId(text, "agent-team")) {
    inserts.push("    - id: agent-team\n      name: '@deepseek-ai/dsh-agent-team'\n      config:\n        maxTasks: 256");
    actions.push({ action: "insert", id: "agent-team" });
  }
  if (!hasId(text, "tool-agent-team")) {
    inserts.push("    - id: tool-agent-team\n      name: '@deepseek-ai/dsh-tool-agent-team'\n      disabled: false");
    actions.push({ action: "insert", id: "tool-agent-team" });
  }
  if (!hasId(text, "ui-agent-team")) {
    inserts.push("    - id: ui-agent-team\n      name: '@deepseek-ai/dsh-client-ui-agent-team'");
    actions.push({ action: "insert", id: "ui-agent-team" });
  }
  const needInsert = inserts.length > 0;
  let block = "";
  if (actions.some((x) => x.action === "enable")) {
    block += "\n# " + NEW_NAME + " one-click native collaboration overlay: enable native subagent/team tools (added " + new Date().toISOString() + ")\n";
    for (const x of actions.filter((y) => y.action === "enable")) block += "- id: " + x.id + "\n  disabled: false\n";
  }
  if (needInsert) {
    block += "\n# " + NEW_NAME + " one-click native collaboration overlay: team services/UI (added " + new Date().toISOString() + ")\n- insert:\n" + inserts.join("\n") + "\n";
  }
  const cordisChanged = migrated.count > 0 || block.length > 0;

  // (b) migrate old package-name strings in the profile package.json.
  const pkg = migrateProfilePackage(pkgFile);
  warnings.push(...pkg.warnings);
  if (pkg.changed) actions.push({ action: "migrate-package", file: pkgFile, changes: pkg.changes });

  // (b) best-effort rename of node_modules/<old> link to <new>.
  const linkOld = path.join(profileDir, "node_modules", OLD_NAME);
  const linkNew = path.join(profileDir, "node_modules", NEW_NAME);
  let linkAction = null;
  if (fs.existsSync(linkOld) && !fs.existsSync(linkNew)) {
    linkAction = { action: "rename-link", from: linkOld, to: linkNew };
    actions.push(linkAction);
  } else if (fs.existsSync(linkOld) && fs.existsSync(linkNew)) {
    warnings.push(`node_modules link migration skipped: ${linkNew} already exists`);
  }

  // (d) add the plugin with `dsh plugin add` when the profile does not mention it yet.
  const pluginPlan = pluginAddPlan(profile);
  const present = profilePluginPresent(profileDir, pkg.data);
  let pluginAction = null;
  if (!present && !noPlugin) {
    pluginAction = { action: "plugin-add", command: pluginPlan.display };
    actions.push(pluginAction);
  } else if (!present && noPlugin) {
    warnings.push(`plugin ${NEW_NAME} not present in profile ${profile}; skipped (--no-plugin). manual: ${pluginPlan.display}`);
  }

  const result = { ok: true, profile, file: patchFile, changed: actions.length > 0, dryRun: !write, actions, warnings };
  if (actions.length === 0) {
    if (JSON_OUT) console.log(JSON.stringify(result, null, 2));
    else console.log("already installed: " + patchFile);
    return 0;
  }
  if (!write) {
    if (JSON_OUT) console.log(JSON.stringify({ ...result, plan: { cordis: block, plugin: pluginPlan.display } }, null, 2));
    else {
      console.log("dry-run (add --write to apply): " + patchFile);
      for (const x of actions) console.log("  " + describeInstallAction(x));
      if (block) {
        console.log("--- block to append ---");
        console.log(block.trimEnd());
      }
    }
    return 0;
  }

  const backups = [];
  try {
    if (cordisChanged) {
      backups.push(backupFile(patchFile));
      atomicWriteFile(patchFile, text.replace(/\s*$/, "\n") + block);
    }
    if (pkg.changed) {
      backups.push(backupFile(pkgFile));
      atomicWriteFile(pkgFile, pkg.content);
    }
    if (linkAction) {
      try {
        fs.renameSync(linkAction.from, linkAction.to);
      } catch (e) {
        warnings.push(`node_modules link rename failed: ${e.message}`);
      }
    }
    if (pluginAction) {
      const r = runPluginAdd(pluginPlan);
      result.plugin = { command: pluginAction.command, ok: r.ok, code: r.code, ...(r.ok ? {} : { stderr: r.stderr || r.stdout }) };
      if (!r.ok) warnings.push(`dsh plugin add failed (profile config kept intact); manual: ${pluginAction.command}`);
    }
  } catch (e) {
    result.ok = false;
    result.error = e.message;
  }
  result.backups = backups;
  if (JSON_OUT) console.log(JSON.stringify(result, null, 2));
  else if (!result.ok) {
    console.error("ERROR: " + result.error);
  } else {
    console.log("installed into " + patchFile);
    for (const x of actions) console.log("  " + describeInstallAction(x));
    for (const b of backups) console.log("backup: " + b);
    for (const w of warnings) console.log("WARN " + w);
    console.log("restart DSH to load");
  }
  return result.ok ? 0 : 1;
}

async function cmdRoles() {
  const sub = positionals[1];
  if (sub === undefined) return cmdRolesSummary();
  if (sub === "export") return cmdRolesExport();
  if (sub === "add" || sub === "set") return cmdRolesWrite(sub);
  return fail(`unknown roles subcommand: ${sub}`);
}

function help() {
  console.log(`dsh-subagent-rolematrix CLI
Usage: node scripts/team.mjs <command> [options]
Commands:
  verify   syntax checks, retired worker-backend modules absent, unit tests (excludes cli.test.mjs), package.json parse, npm pack --dry-run, lib import
  doctor   environment checks incl. active roles file validation (--strict treats WARN as failure)
  traits   list built-in prompt trait library
  prompts  prompt profile character counts and savings vs standard
  roles    summarize ~/.dsh/teams/roles.json (or DSH_TEAM_ROLES_FILE)
  roles export --out <file>
           export current roles as {version, roles} JSON (creates parent dirs)
  roles add <id> --file <json> [--dry-run]
           append a new role (validates required fields + model-allowlist.json; backs up and writes atomically)
  roles set <id> --file <json> [--dry-run]
           replace an existing role in place (same validation/backup/atomic write)
  install  [--profile web] [--write] [--no-plugin] [--json]
           one-click migrate+install: rename old dsh-subgant-rolematrix rows/package refs,
           rename the profile node_modules link, enable native subagent/team tools and
           insert agent-team/tool-agent-team/ui-agent-team if missing; when the plugin is absent run
           \`dsh plugin --profile <profile> add link:<root>\` (skip with --no-plugin,
           override binary with DSH_TEAM_DSH_BIN). dry-run by default; --write backs up
           and writes atomically
Options:
  --json       machine-readable JSON output
  --strict     doctor: treat WARN as failure
  --dry-run    roles add/set: validate and print plan without writing or backing up
  --file <p>   role JSON object for roles add/set (also --file=<p>)
  --out <p>    output path for roles export (also --out=<p>)
  --profile <p> install: profile name (default web)
  --write      install: apply changes (default dry-run)
  --no-plugin  install: do not call \`dsh plugin add\` when the profile lacks the plugin`);
  return 0;
}

let code = 1;
try {
  if (command === "verify") code = await cmdVerify();
  else if (command === "doctor") code = await cmdDoctor();
  else if (command === "traits") code = await cmdTraits();
  else if (command === "prompts") code = await cmdPrompts();
  else if (command === "roles") code = await cmdRoles();
  else if (command === "install") code = cmdInstall();
  else if (command === "help" || flags.has("--help") || flags.has("-h")) code = help();
  else {
    console.error(`Unknown command: ${command}`);
    help();
    code = 1;
  }
} catch (e) {
  console.error("ERROR:", e && e.stack ? e.stack : String(e));
  code = 1;
}
process.exitCode = code;
