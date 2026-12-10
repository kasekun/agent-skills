import path from "node:path";

/**
 * A literal filesystem for plan() tests. Keys are absolute paths; values are
 * "file", "dir", or { link: target }. Parent directories are implied.
 *
 * @param {Record<string, "file" | "dir" | { link: string }>} entries
 * @returns {import("../scripts/lib/plan.mjs").Disk}
 */
export function literalDisk(entries) {
  /** @type {Map<string, import("../scripts/lib/plan.mjs").Entry>} */
  const byPath = new Map();
  for (const [p, value] of Object.entries(entries)) {
    for (let dir = path.dirname(p); dir !== path.dirname(dir); dir = path.dirname(dir)) {
      if (!byPath.has(dir)) byPath.set(dir, { kind: "dir" });
    }
    byPath.set(p, typeof value === "string" ? { kind: value } : { kind: "link", target: value.link });
  }
  return {
    stat: (p) => byPath.get(p) ?? { kind: "missing" },
    list: (dir) =>
      [...byPath.keys()].filter((p) => path.dirname(p) === dir).map((p) => path.basename(p)).sort(),
  };
}
