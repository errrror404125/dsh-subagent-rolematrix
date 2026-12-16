import { dirname } from "node:path";

// roles are already projected through plain() by the caller.
export function serializeRolesMirror(roles, { now = new Date() } = {}) {
 const cards = Object.entries(roles ?? {}).map(([id, role]) => ({ ...role, id }));
 if (cards.length === 0) return null;
 return JSON.stringify({ version: 1, exportedAt: new Date(now).toISOString(), roles: cards }, null, 2) + "\n";
}

export function syncRolesMirror({ filePath, roles, now, fsLike }) {
 try {
  const content = serializeRolesMirror(roles, { now });
  if (content === null) return { written: false, reason: "empty roles" };
  let previous;
  try { previous = JSON.parse(fsLike.readFileSync(filePath, "utf8")); }
  catch (error) { if (error?.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
  const next = JSON.parse(content);
  // exportedAt changes only when cards change, not on every live-config read.
  if (previous?.version === next.version && JSON.stringify(previous.roles) === JSON.stringify(next.roles)) {
   return { written: false, reason: "unchanged" };
  }
  fsLike.mkdirSync(dirname(filePath), { recursive: true });
  const temporary = filePath + ".tmp";
  fsLike.writeFileSync(temporary, content, "utf8");
  fsLike.renameSync(temporary, filePath);
  return { written: true, reason: "updated" };
 } catch (error) {
  return { written: false, reason: "mirror failed: " + String(error?.message ?? error) };
 }
}
