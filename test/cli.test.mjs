import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "team.mjs");

function cli(args, env = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 180000,
    env: { ...process.env, ...env },
  });
  return { code: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

test("cli: traits --json returns payload", () => {
  const r = cli(["traits", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.ok(Array.isArray(j.groups) && j.groups.length > 0);
  assert.ok(Array.isArray(j.traits) && j.traits.length > 0);
  assert.ok(j.traits.every((t) => t.id && t.group && t.text));
});

test("cli: prompts --json reports profiles and savings", () => {
  const r = cli(["prompts", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  for (const id of ["compact", "standard", "minimal"]) {
    assert.ok(j.profiles[id], `profile ${id}`);
    assert.ok(j.profiles[id].protocolChars > 0);
    assert.ok(j.profiles[id].entryChars > 0);
  }
  assert.equal(j.profiles.standard.totalSavedRatio, 0);
  assert.ok(j.profiles.compact.totalChars < j.profiles.standard.totalChars);
  assert.ok(j.profiles.compact.protocolSavedRatio > 0);
  assert.ok(j.profiles.minimal.totalSavedRatio > j.profiles.compact.totalSavedRatio);
});

test("cli: doctor runs read-only and exits 0", () => {
  const r = cli(["doctor", "--json"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.ok(j.checks.some((c) => c.name.startsWith("lib/") && c.status === "pass"));
  assert.ok(j.checks.some((c) => c.name === "node-version" && c.status === "pass"));
  // text mode as well
  const t = cli(["doctor"]);
  assert.equal(t.code, 0);
  assert.match(t.stdout, /SUMMARY pass=\d+ warn=\d+ fail=0/);
});

test("cli: roles --json handles missing roles file with WARN exit 0", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-team-cli-"));
  const missing = path.join(dir, "roles.json");
  const r = cli(["roles", "--json"], { DSH_TEAM_ROLES_FILE: missing });
  assert.equal(r.code, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.exists, false);
  assert.deepEqual(j.roles, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("cli: roles --json summarizes a roles file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-team-cli-"));
  const file = path.join(dir, "roles.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      roles: [
        { id: "a", name: "A", enabled: true, provider: "p", model: "m", reasoningEffort: "high" },
        { id: "b", name: "B", enabled: false, provider: "p", model: "m2", reasoningEffort: "low" },
      ],
    }),
  );
  const r = cli(["roles", "--json"], { DSH_TEAM_ROLES_FILE: file });
  assert.equal(r.code, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.exists, true);
  assert.equal(j.total, 2);
  assert.equal(j.enabled, 1);
  assert.deepEqual(j.enabledIds, ["a"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("cli: roles --json exits 1 on unparsable roles file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-team-cli-"));
  const file = path.join(dir, "roles.json");
  fs.writeFileSync(file, "{not json");
  const r = cli(["roles", "--json"], { DSH_TEAM_ROLES_FILE: file });
  assert.equal(r.code, 1);
  assert.equal(JSON.parse(r.stdout).ok, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("cli: verify exits 0 and does not recurse into cli.test.mjs", () => {
  // DSH_TEAM_CLI_VERIFY=1 makes verify skip the nested test run (avoids recursion);
  // verify always excludes test/cli.test.mjs from its test glob regardless.
  const r = cli(["verify", "--json"], { DSH_TEAM_CLI_VERIFY: "1" });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.summary.fail, 0);
  const names = j.checks.map((c) => c.name);
  assert.ok(names.includes("syntax:scripts/team.mjs"));
  assert.ok(names.includes("syntax:lib/index.js"));
  assert.ok(names.includes("package.json"));
  assert.ok(names.includes("npm-pack"));
  assert.ok(names.includes("import:lib/index.js"));
  const pack = j.checks.find((c) => c.name === "npm-pack");
  assert.equal(pack.status, "pass", pack.detail);
});

test("cli: unknown command exits 1 with help", () => {
  const r = cli(["nope"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout + r.stderr, /Usage: node scripts\/team\.mjs/);
});

// ---------- install: migration / dry-run / --no-plugin / plugin add ----------
function makeInstallProfile(t, { cordis, pkg, nodeModulesOld = false }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-team-install-"));
  const dir = path.join(home, "profiles", "web");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "cordis.patch.yml"), cordis);
  if (pkg !== undefined) {
    fs.writeFileSync(path.join(dir, "package.json"), typeof pkg === "string" ? pkg : JSON.stringify(pkg, null, 2) + "\n");
  }
  if (nodeModulesOld) {
    fs.mkdirSync(path.join(dir, "node_modules", "dsh-subgant-rolematrix"), { recursive: true });
    fs.writeFileSync(path.join(dir, "node_modules", "dsh-subgant-rolematrix", "index.js"), "export {};\n");
  }
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return { home, dir };
}

function fakeDshBin(home, exitCode = 0) {
  const script = path.join(home, "fake-dsh.mjs");
  fs.writeFileSync(
    script,
    `import fs from "node:fs";\n` +
      `if (process.env.FAKE_DSH_LOG) fs.writeFileSync(process.env.FAKE_DSH_LOG, JSON.stringify(process.argv.slice(2)));\n` +
      `process.exit(${exitCode});\n`,
  );
  return script;
}

const OLD_CORDIS = `- id: dsh-subgant-rolematrix
  name: dsh-subgant-rolematrix
  config:
    roles:
      executor:
        provider: deepseek
        model: deepseek-chat
- id: tool-subagent
  name: '@deepseek-ai/dsh-tool-subagent'
- id: tool-agent-team
  name: '@deepseek-ai/dsh-experimental-tool-agent-team'
`;

const OLD_PKG = {
  name: "profile-web",
  dependencies: { "dsh-subgant-rolematrix": "link:D:/DSH/teams/dsh-team-roles", other: "1.0.0" },
  dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "dsh-subgant-rolematrix", "other-bundle"] } },
};

test("cli: install is a dry-run by default and plans the rename without touching files", (t) => {
  const { home, dir } = makeInstallProfile(t, { cordis: OLD_CORDIS, pkg: OLD_PKG, nodeModulesOld: true });
  const r = cli(["install", "--json"], { DSH_HOME: home });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.dryRun, true);
  assert.equal(j.changed, true);
  assert.ok(j.actions.some((a) => a.action === "migrate" && a.target === "cordis.patch.yml" && a.count === 2));
  assert.ok(j.actions.some((a) => a.action === "migrate-package"));
  assert.ok(j.actions.some((a) => a.action === "rename-link"));
  assert.ok(j.actions.some((a) => a.action === "insert" && a.id === "agent-team"));
  assert.ok(j.actions.some((a) => a.action === "insert" && a.id === "ui-agent-team"));
  // Nothing written in dry-run.
  assert.equal(fs.readFileSync(path.join(dir, "cordis.patch.yml"), "utf8"), OLD_CORDIS);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).dependencies["dsh-subgant-rolematrix"], OLD_PKG.dependencies["dsh-subgant-rolematrix"]);
  assert.ok(fs.existsSync(path.join(dir, "node_modules", "dsh-subgant-rolematrix")));
  assert.ok(!fs.existsSync(path.join(dir, "node_modules", "dsh-subagent-rolematrix")));
});

test("cli: install --write migrates cordis rows, package.json, node_modules link and is idempotent", (t) => {
  const { home, dir } = makeInstallProfile(t, { cordis: OLD_CORDIS, pkg: OLD_PKG, nodeModulesOld: true });
  const r = cli(["install", "--write", "--json"], { DSH_HOME: home });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.dryRun, false);
  assert.ok(Array.isArray(j.backups) && j.backups.length >= 2);
  for (const b of j.backups) assert.ok(fs.existsSync(b), "backup exists: " + b);

  const cordis = fs.readFileSync(path.join(dir, "cordis.patch.yml"), "utf8");
  assert.ok(!cordis.includes("dsh-subgant-rolematrix"));
  assert.match(cordis, /- id: dsh-subagent-rolematrix\n {2}name: dsh-subagent-rolematrix\n/);
  assert.match(cordis, /roles:\n {6}executor:\n {8}provider: deepseek\n {8}model: deepseek-chat/);
  assert.doesNotMatch(cordis, /- id: tool-subagent\n {2}disabled: true/);
  assert.doesNotMatch(cordis, /- id: tool-agent-team\n {2}disabled: true/);
  assert.match(cordis, /- insert:\n {4}- id: agent-team/);
  assert.match(cordis, /- id: ui-agent-team/);

  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  assert.equal(pkg.dependencies["dsh-subagent-rolematrix"], "link:D:/DSH/teams/dsh-team-roles");
  assert.ok(!("dsh-subgant-rolematrix" in pkg.dependencies));
  assert.ok(pkg.dsh.profile.bundles.includes("dsh-subagent-rolematrix"));
  assert.ok(!pkg.dsh.profile.bundles.includes("dsh-subgant-rolematrix"));
  assert.ok(fs.existsSync(path.join(dir, "node_modules", "dsh-subagent-rolematrix")));
  assert.ok(!fs.existsSync(path.join(dir, "node_modules", "dsh-subgant-rolematrix")));

  const again = cli(["install", "--write", "--json"], { DSH_HOME: home });
  assert.equal(again.code, 0, again.stdout + again.stderr);
  const j2 = JSON.parse(again.stdout);
  assert.equal(j2.changed, false);
  assert.deepEqual(j2.actions, []);
});

test("cli: install --no-plugin skips dsh plugin add and keeps manual guidance", (t) => {
  const cordis = "- id: agent-team\n  name: '@deepseek-ai/dsh-experimental-agent-team'\n- id: ui-agent-team\n  name: '@deepseek-ai/dsh-experimental-client-ui-agent-team'\n";
  const { home } = makeInstallProfile(t, { cordis, pkg: { name: "profile-web", dependencies: {} } });
  const bin = fakeDshBin(home);
  const log = path.join(home, "dsh-calls.json");
  const r = cli(["install", "--write", "--no-plugin", "--json"], { DSH_HOME: home, DSH_TEAM_DSH_BIN: bin, FAKE_DSH_LOG: log });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.ok(!fs.existsSync(log), "dsh plugin add must not run with --no-plugin");
  assert.ok(j.warnings.some((w) => w.includes("--no-plugin") && w.includes("manual")));
});

test("cli: install runs dsh plugin add when the plugin is absent and degrades on failure", (t) => {
  const cordis = "- id: agent-team\n  name: '@deepseek-ai/dsh-experimental-agent-team'\n- id: ui-agent-team\n  name: '@deepseek-ai/dsh-experimental-client-ui-agent-team'\n";
  const ok = makeInstallProfile(t, { cordis, pkg: { name: "profile-web", dependencies: {} } });
  const okBin = fakeDshBin(ok.home);
  const okLog = path.join(ok.home, "dsh-calls.json");
  const r = cli(["install", "--write", "--json"], { DSH_HOME: ok.home, DSH_TEAM_DSH_BIN: okBin, FAKE_DSH_LOG: okLog });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.plugin.ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(okLog, "utf8")), ["plugin", "--profile", "web", "add", "link:" + ROOT]);

  const bad = makeInstallProfile(t, { cordis, pkg: { name: "profile-web", dependencies: {} } });
  const badBin = fakeDshBin(bad.home, 3);
  const r2 = cli(["install", "--write", "--json"], { DSH_HOME: bad.home, DSH_TEAM_DSH_BIN: badBin });
  assert.equal(r2.code, 0, r2.stdout + r2.stderr);
  const j2 = JSON.parse(r2.stdout);
  assert.equal(j2.ok, true);
  assert.equal(j2.plugin.ok, false);
  assert.ok(j2.warnings.some((w) => w.includes("dsh plugin add failed") && w.includes("manual")));
  const after = fs.readFileSync(path.join(bad.dir, "cordis.patch.yml"), "utf8");
  assert.ok(after.startsWith(cordis));
  assert.match(after, /- id: tool-agent-team\n      name: '@deepseek-ai\/dsh-tool-agent-team'/);
});

test("cli: install dry-run with missing plugin prints the plugin-add plan without running it", (t) => {
  const cordis = "- id: agent-team\n  name: '@deepseek-ai/dsh-experimental-agent-team'\n- id: ui-agent-team\n  name: '@deepseek-ai/dsh-experimental-client-ui-agent-team'\n";
  const { home } = makeInstallProfile(t, { cordis, pkg: { name: "profile-web", dependencies: {} } });
  const bin = fakeDshBin(home);
  const log = path.join(home, "dsh-calls.json");
  const r = cli(["install", "--json"], { DSH_HOME: home, DSH_TEAM_DSH_BIN: bin, FAKE_DSH_LOG: log });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.dryRun, true);
  assert.ok(j.actions.some((a) => a.action === "plugin-add" && a.command.includes("plugin --profile web add link:")));
  assert.ok(!fs.existsSync(log), "dry-run must not invoke dsh plugin add");
});
