import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "team.mjs");
const ALLOWLIST = JSON.parse(fs.readFileSync(path.join(ROOT, "model-allowlist.json"), "utf8"));
const PROVIDER = Object.keys(ALLOWLIST)[0];
const MODEL = ALLOWLIST[PROVIDER][0];

// Capture child stdout/stderr through temp files instead of pipes so the helper
// also works in restricted sandboxes where named pipes are unavailable.
function cli(args, env = {}) {
  const ioDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-roles-write-io-"));
  const outFile = path.join(ioDir, "stdout.txt");
  const errFile = path.join(ioDir, "stderr.txt");
  const outFd = fs.openSync(outFile, "w");
  const errFd = fs.openSync(errFile, "w");
  let r;
  try {
    r = spawnSync(process.execPath, [CLI, ...args], {
      cwd: ROOT,
      timeout: 120000,
      stdio: ["ignore", outFd, errFd],
      env: { ...process.env, ...env },
    });
  } finally {
    fs.closeSync(outFd);
    fs.closeSync(errFd);
  }
  const stdout = fs.readFileSync(outFile, "utf8");
  const stderr = fs.readFileSync(errFile, "utf8");
  fs.rmSync(ioDir, { recursive: true, force: true });
  return { code: r.status, stdout, stderr, error: r.error ? String(r.error.message) : "" };
}

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-roles-write-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rolesFile = path.join(dir, "roles.json");
  const env = { DSH_TEAM_ROLES_FILE: rolesFile, DSH_TEAMS_DIR: path.join(dir, "teams") };
  return { dir, rolesFile, env };
}

function writeRoles(file, doc) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n");
}

function writeRoleJson(dir, name, obj) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
  return p;
}

function backupNames(file) {
  const dir = path.dirname(file);
  const prefix = path.basename(file) + ".bak-";
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => n.startsWith(prefix))
    .sort();
}

function strayTmpFiles(file) {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) return [];
  const base = path.basename(file);
  return fs.readdirSync(dir).filter((n) => n.startsWith(`.${base}.tmp-`));
}

function goodRole(overrides = {}) {
  return {
    name: "Role",
    provider: PROVIDER,
    model: MODEL,
    reasoningEffort: "high",
    maxTokens: 8000,
    costTier: 2,
    description: "desc",
    prompt: "do things",
    tags: { testing: 3 },
    fallback: "",
    tools: { read: true },
    ...overrides,
  };
}

const baseRoles = () => ({
  version: 1,
  roles: [
    { id: "a", name: "A", enabled: true, provider: PROVIDER, model: MODEL, reasoningEffort: "high", custom: "keep-a" },
    { id: "b", name: "B", enabled: false, provider: PROVIDER, model: MODEL, reasoningEffort: "low", custom: "keep-b" },
    { id: "c", name: "C", provider: PROVIDER, model: MODEL, custom: "keep-c" },
  ],
});

test("roles export writes {version, roles} with all fields and creates parent dirs", (t) => {
  const { dir, rolesFile, env } = setup(t);
  const doc = {
    version: 3,
    roles: [
      { id: "x", name: "X", provider: PROVIDER, model: MODEL, extra: { nested: [1, 2] }, tags: ["t1"], enabled: true },
      { id: "y", provider: PROVIDER, model: MODEL, prompt: "p" },
    ],
  };
  writeRoles(rolesFile, doc);
  const out = path.join(dir, "nested", "deep", "exported.json");
  const r = cli(["roles", "export", "--out", out, "--json"], env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.out, path.resolve(out));
  assert.equal(j.version, 3);
  assert.equal(j.roles, 2);
  assert.ok(j.bytes > 0);
  const exported = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.deepEqual(exported, { version: 3, roles: doc.roles });
});

test("roles export normalizes bare array and supports --out=<path>", (t) => {
  const { dir, rolesFile, env } = setup(t);
  const arr = [{ id: "x", name: "X", provider: PROVIDER, model: MODEL, extra: 1 }];
  writeRoles(rolesFile, arr);
  const out = path.join(dir, "exported.json");
  const r = cli(["roles", "export", `--out=${out}`], env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, "utf8")), { version: 1, roles: arr });
});

test("roles export exits non-zero on missing/invalid roles file without creating out dir", (t) => {
  const { dir, rolesFile, env } = setup(t);
  const out = path.join(dir, "newdir", "out.json");
  let r = cli(["roles", "export", "--out", out, "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).ok, false);
  assert.equal(fs.existsSync(out), false);
  assert.equal(fs.existsSync(path.dirname(out)), false);

  fs.writeFileSync(rolesFile, "{bad json");
  r = cli(["roles", "export", "--out", out, "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).ok, false);
  assert.equal(fs.existsSync(out), false);

  writeRoles(rolesFile, { version: 1, roles: "not-an-array" });
  r = cli(["roles", "export", "--out", out], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.equal(fs.existsSync(out), false);
});

test("roles add appends role, overrides id, keeps fields, backs up original bytes", (t) => {
  const { dir, rolesFile, env } = setup(t);
  const doc = baseRoles();
  writeRoles(rolesFile, doc);
  const originalBytes = fs.readFileSync(rolesFile);
  const roleFile = writeRoleJson(dir, "b.json", goodRole({ id: "ignored-id", name: "B2", extraField: "kept" }));
  const r = cli(["roles", "add", "d", "--file", roleFile, "--json"], env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.action, "add");
  assert.equal(j.id, "d");
  assert.equal(j.file, rolesFile);
  assert.equal(j.roles, 4);
  assert.match(path.basename(j.backup), /^roles\.json\.bak-\d{8}-\d{6}(-\d+)?$/);
  assert.ok(fs.existsSync(j.backup));
  assert.deepEqual(fs.readFileSync(j.backup), originalBytes);
  const next = JSON.parse(fs.readFileSync(rolesFile, "utf8"));
  assert.equal(next.version, 1);
  assert.equal(next.roles.length, 4);
  assert.deepEqual(next.roles.slice(0, 3), doc.roles);
  assert.equal(next.roles[3].id, "d");
  assert.equal(next.roles[3].name, "B2");
  assert.equal(next.roles[3].extraField, "kept");
  assert.deepEqual(next.roles[3].tools, { read: true });
  assert.equal(next.roles[3].reasoningEffort, "high");
  assert.deepEqual(strayTmpFiles(rolesFile), []);
});

test("roles add creates missing roles dir/file, empty backup, version 1", (t) => {
  const { dir, rolesFile, env } = setup(t);
  const nested = path.join(dir, "fresh", "sub", "roles.json");
  const env2 = { DSH_TEAM_ROLES_FILE: nested, DSH_TEAMS_DIR: path.join(dir, "teams") };
  const roleFile = writeRoleJson(dir, "r.json", goodRole({ name: "Fresh" }));
  const r = cli(["roles", "add", "fresh", "--file", roleFile, "--json"], env2);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.roles, 1);
  assert.ok(fs.existsSync(j.backup));
  assert.equal(fs.statSync(j.backup).size, 0);
  const next = JSON.parse(fs.readFileSync(nested, "utf8"));
  assert.equal(next.version, 1);
  assert.equal(next.roles.length, 1);
  assert.equal(next.roles[0].id, "fresh");
  assert.equal(next.roles[0].name, "Fresh");
});

test("roles add rejects duplicate id without touching file or creating backups", (t) => {
  const { dir, rolesFile, env } = setup(t);
  writeRoles(rolesFile, baseRoles());
  const before = fs.readFileSync(rolesFile);
  const roleFile = writeRoleJson(dir, "dup.json", goodRole({ name: "Dup" }));
  const r = cli(["roles", "add", "b", "--file", roleFile, "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).ok, false);
  assert.deepEqual(fs.readFileSync(rolesFile), before);
  assert.deepEqual(backupNames(rolesFile), []);
});

test("roles set replaces role in place, keeps order and other roles, creates backup", (t) => {
  const { dir, rolesFile, env } = setup(t);
  const doc = baseRoles();
  writeRoles(rolesFile, doc);
  const originalBytes = fs.readFileSync(rolesFile);
  const roleFile = writeRoleJson(dir, "b-new.json", goodRole({ id: "wrong", name: "B-new", model: MODEL, custom: "new-b" }));
  const r = cli(["roles", "set", "b", "--file", roleFile, "--json"], env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.action, "set");
  assert.equal(j.id, "b");
  assert.equal(j.roles, 3);
  assert.ok(fs.existsSync(j.backup));
  assert.deepEqual(fs.readFileSync(j.backup), originalBytes);
  const next = JSON.parse(fs.readFileSync(rolesFile, "utf8"));
  assert.equal(next.version, 1);
  assert.deepEqual(next.roles.map((x) => x.id), ["a", "b", "c"]);
  assert.deepEqual(next.roles[0], doc.roles[0]);
  assert.deepEqual(next.roles[2], doc.roles[2]);
  assert.equal(next.roles[1].id, "b");
  assert.equal(next.roles[1].name, "B-new");
  assert.equal(next.roles[1].custom, "new-b");
  assert.equal(next.roles[1].id, "b");
});

test("roles add/set --dry-run writes nothing, creates no backups or dirs", (t) => {
  const { dir, rolesFile, env } = setup(t);
  const doc = baseRoles();
  writeRoles(rolesFile, doc);
  const before = fs.readFileSync(rolesFile);
  const roleFile = writeRoleJson(dir, "d.json", goodRole({ name: "Dry" }));

  let r = cli(["roles", "set", "b", "--file", roleFile, "--dry-run", "--json"], env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  let j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.dryRun, true);
  assert.equal(j.action, "set");
  assert.equal(j.id, "b");
  assert.equal(j.provider, PROVIDER);
  assert.equal(j.model, MODEL);
  assert.equal(j.file, rolesFile);
  assert.equal(j.role.id, "b");
  assert.deepEqual(fs.readFileSync(rolesFile), before);
  assert.deepEqual(backupNames(rolesFile), []);
  assert.deepEqual(strayTmpFiles(rolesFile), []);

  r = cli(["roles", "add", "newid", "--file", roleFile, "--dry-run"], env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /DRY-RUN add/);
  assert.deepEqual(fs.readFileSync(rolesFile), before);
  assert.deepEqual(backupNames(rolesFile), []);

  // dry-run on a missing roles file/dir must not create them
  const freshFile = path.join(dir, "no-such-dir", "roles.json");
  const env2 = { DSH_TEAM_ROLES_FILE: freshFile, DSH_TEAMS_DIR: path.join(dir, "teams") };
  r = cli(["roles", "add", "x", "--file", roleFile, "--dry-run", "--json"], env2);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).dryRun, true);
  assert.equal(fs.existsSync(path.dirname(freshFile)), false);
});

test("roles add/set reject disallowed model/provider without writing", (t) => {
  const { dir, rolesFile, env } = setup(t);
  writeRoles(rolesFile, baseRoles());
  const before = fs.readFileSync(rolesFile);

  const badModel = writeRoleJson(dir, "bad-model.json", goodRole({ model: MODEL + "-not-allowed" }));
  let r = cli(["roles", "add", "z", "--file", badModel, "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).ok, false);

  const badProvider = writeRoleJson(dir, "bad-provider.json", goodRole({ provider: "no-such-provider" }));
  r = cli(["roles", "set", "a", "--file", badProvider, "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).ok, false);

  const crossProvider = writeRoleJson(dir, "cross.json", goodRole({ model: "__definitely_not_allowed__" }));
  r = cli(["roles", "add", "z", "--file", crossProvider], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);

  assert.deepEqual(fs.readFileSync(rolesFile), before);
  assert.deepEqual(backupNames(rolesFile), []);
});

test("roles add/set reject missing/empty required fields and bad --file input", (t) => {
  const { dir, rolesFile, env } = setup(t);
  writeRoles(rolesFile, baseRoles());
  const before = fs.readFileSync(rolesFile);
  const cases = [
    ["missing-name.json", { provider: PROVIDER, model: MODEL }],
    ["empty-name.json", { name: "", provider: PROVIDER, model: MODEL }],
    ["blank-name.json", { name: "   ", provider: PROVIDER, model: MODEL }],
    ["missing-provider.json", { name: "N", model: MODEL }],
    ["empty-provider.json", { name: "N", provider: "", model: MODEL }],
    ["missing-model.json", { name: "N", provider: PROVIDER }],
    ["empty-model.json", { name: "N", provider: PROVIDER, model: "" }],
    ["array.json", [goodRole()]],
    ["null.json", null],
    ["scalar.json", "hello"],
    ["num-provider.json", { name: "N", provider: 1, model: MODEL }],
  ];
  for (const [name, obj] of cases) {
    const roleFile = writeRoleJson(dir, name, obj);
    for (const action of ["add", "set"]) {
      const r = cli(["roles", action, "x", "--file", roleFile, "--json"], env);
      assert.equal(r.code, 1, `${name} ${action}: ${r.stdout}${r.stderr}`);
      assert.equal(JSON.parse(r.stdout).ok, false, `${name} ${action}`);
    }
  }
  // missing id / missing --file / unreadable --file
  const roleFile = writeRoleJson(dir, "ok.json", goodRole());
  let r = cli(["roles", "add", "--file", roleFile, "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  r = cli(["roles", "add", "x", "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  r = cli(["roles", "add", "x", "--file", path.join(dir, "nope.json"), "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  r = cli(["roles", "add", "   ", "--file", roleFile, "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  const badJson = path.join(dir, "broken.json");
  fs.writeFileSync(badJson, "{broken");
  r = cli(["roles", "add", "x", "--file", badJson, "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);

  assert.deepEqual(fs.readFileSync(rolesFile), before);
  assert.deepEqual(backupNames(rolesFile), []);
});

test("roles set rejects unknown id and missing roles file without writing", (t) => {
  const { dir, rolesFile, env } = setup(t);
  writeRoles(rolesFile, baseRoles());
  const before = fs.readFileSync(rolesFile);
  const roleFile = writeRoleJson(dir, "r.json", goodRole({ name: "N" }));
  let r = cli(["roles", "set", "missing", "--file", roleFile, "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).ok, false);
  assert.deepEqual(fs.readFileSync(rolesFile), before);
  assert.deepEqual(backupNames(rolesFile), []);

  const missingFile = path.join(dir, "absent", "roles.json");
  const env2 = { DSH_TEAM_ROLES_FILE: missingFile, DSH_TEAMS_DIR: path.join(dir, "teams") };
  r = cli(["roles", "set", "a", "--file", roleFile, "--json"], env2);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).ok, false);
  assert.equal(fs.existsSync(missingFile), false);
  assert.equal(fs.existsSync(path.dirname(missingFile)), false);
});

test("roles add/set reject invalid existing roles file", (t) => {
  const { dir, rolesFile, env } = setup(t);
  const roleFile = writeRoleJson(dir, "r.json", goodRole({ name: "N" }));
  for (const raw of ["{bad", JSON.stringify({ version: 1, roles: "nope" }), JSON.stringify({ version: 1, roles: {} }), "42"]) {
    fs.writeFileSync(rolesFile, raw);
    for (const action of ["add", "set"]) {
      const r = cli(["roles", action, "a", "--file", roleFile, "--json"], env);
      assert.equal(r.code, 1, `${action} raw=${raw}: ${r.stdout}${r.stderr}`);
      assert.equal(fs.readFileSync(rolesFile, "utf8"), raw);
    }
    assert.deepEqual(backupNames(rolesFile), []);
  }
});

test("roles add/set normalize bare array roles file to {version:1, roles}", (t) => {
  const { dir, rolesFile, env } = setup(t);
  const arr = [{ id: "a", name: "A", provider: PROVIDER, model: MODEL }];
  writeRoles(rolesFile, arr);
  const roleFile = writeRoleJson(dir, "r.json", goodRole({ name: "N" }));
  let r = cli(["roles", "add", "n", "--file", roleFile, "--json"], env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  let next = JSON.parse(fs.readFileSync(rolesFile, "utf8"));
  assert.equal(next.version, 1);
  assert.deepEqual(next.roles.map((x) => x.id), ["a", "n"]);

  const roleFile2 = writeRoleJson(dir, "r2.json", goodRole({ name: "A2" }));
  r = cli(["roles", "set", "a", "--file", roleFile2, "--json"], env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  next = JSON.parse(fs.readFileSync(rolesFile, "utf8"));
  assert.equal(next.version, 1);
  assert.deepEqual(next.roles.map((x) => x.id), ["a", "n"]);
  assert.equal(next.roles[0].name, "A2");
});

test("backup names stay unique across rapid consecutive writes", (t) => {
  const { dir, rolesFile, env } = setup(t);
  writeRoles(rolesFile, { version: 1, roles: [] });
  const r1 = writeRoleJson(dir, "one.json", goodRole({ name: "One" }));
  const r2 = writeRoleJson(dir, "two.json", goodRole({ name: "Two" }));
  let r = cli(["roles", "add", "one", "--file", r1, "--json"], env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const backup1 = JSON.parse(r.stdout).backup;
  const afterFirst = fs.readFileSync(rolesFile);
  r = cli(["roles", "add", "two", "--file", r2, "--json"], env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const backup2 = JSON.parse(r.stdout).backup;
  assert.notEqual(backup1, backup2);
  assert.deepEqual(fs.readFileSync(backup2), afterFirst);
  const names = backupNames(rolesFile);
  assert.equal(names.length, 2);
  assert.equal(new Set(names).size, 2);
});

test("doctor validates active roles file (pass/fail/warn)", (t) => {
  const { dir, rolesFile, env } = setup(t);

  // valid object file -> pass, exit 0
  writeRoles(rolesFile, baseRoles());
  let r = cli(["doctor", "--json"], env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  let j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  let chk = j.checks.find((c) => c.name === "roles-file");
  assert.ok(chk, "roles-file check present");
  assert.equal(chk.status, "pass", chk.detail);
  assert.equal(j.summary.fail, 0);

  // bare array roles file -> pass, exit 0
  writeRoles(rolesFile, [{ id: "a", name: "A", provider: PROVIDER, model: MODEL }]);
  r = cli(["doctor", "--json"], env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  chk = JSON.parse(r.stdout).checks.find((c) => c.name === "roles-file");
  assert.equal(chk.status, "pass", chk.detail);

  // invalid JSON -> fail, exit 1, --json has a fail check
  fs.writeFileSync(rolesFile, "{not json");
  r = cli(["doctor", "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  j = JSON.parse(r.stdout);
  assert.equal(j.ok, false);
  chk = j.checks.find((c) => c.name === "roles-file");
  assert.equal(chk.status, "fail", chk.detail);
  assert.ok(j.checks.some((c) => c.status === "fail"));
  assert.ok(j.summary.fail > 0);

  // roles not an array -> fail, exit 1
  writeRoles(rolesFile, { version: 1, roles: {} });
  r = cli(["doctor", "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  chk = JSON.parse(r.stdout).checks.find((c) => c.name === "roles-file");
  assert.equal(chk.status, "fail", chk.detail);

  // role missing model -> fail, exit 1
  writeRoles(rolesFile, { version: 1, roles: [{ id: "a", name: "A", provider: PROVIDER }] });
  r = cli(["doctor", "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  chk = JSON.parse(r.stdout).checks.find((c) => c.name === "roles-file");
  assert.equal(chk.status, "fail", chk.detail);

  // role with empty id -> fail, exit 1
  writeRoles(rolesFile, { version: 1, roles: [{ id: "  ", name: "A", provider: PROVIDER, model: MODEL }] });
  r = cli(["doctor", "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);

  // missing roles file -> warn, exit 0 (non-strict)
  fs.rmSync(rolesFile, { force: true });
  r = cli(["doctor", "--json"], env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  j = JSON.parse(r.stdout);
  chk = j.checks.find((c) => c.name === "roles-file");
  assert.equal(chk.status, "warn", chk.detail);
  assert.equal(j.summary.fail, 0);

  // text mode shows FAIL + SUMMARY for invalid file
  fs.writeFileSync(rolesFile, "{not json");
  r = cli(["doctor"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /FAIL roles-file/);
  assert.match(r.stdout, /SUMMARY pass=\d+ warn=\d+ fail=\d+/);
});

test("roles unknown subcommand and roles summary remain compatible", (t) => {
  const { rolesFile, env } = setup(t);
  writeRoles(rolesFile, baseRoles());
  let r = cli(["roles", "bogus", "--json"], env);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).ok, false);

  r = cli(["roles", "--json"], env);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.exists, true);
  assert.equal(j.total, 3);
  assert.deepEqual(j.enabledIds, ["a"]);
});
