import fs from "node:fs";
import path from "node:path";

/**
 * @typedef {{ paths: string[], loads: string[] }} Found
 *   `paths` are provider-relative folders holding a SKILL.md with this folder name;
 *   `loads` are sibling skills the first folder's markdown tells the agent to load.
 */

/**
 * Finds every skill in a provider: a folder holding a SKILL.md, skipping dot-folders
 * (per-tool build copies) and node_modules.
 *
 * @param {string} providerDir
 * @returns {Map<string, Found>} sorted by name
 */
export function discover(providerDir) {
  /** @type {Map<string, string[]>} */
  const paths = new Map();
  /** @param {string} rel */
  const walk = (rel) => {
    const dir = path.join(providerDir, rel);
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    if (rel && entries.some((e) => e.isFile() && e.name === "SKILL.md")) {
      const name = path.basename(rel);
      paths.set(name, [...(paths.get(name) ?? []), rel]);
      return;
    }
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules") walk(path.join(rel, e.name));
    }
  };
  walk("");

  const names = [...paths.keys()].sort();
  return new Map(
    names.map((name) => {
      const skillPaths = /** @type {string[]} */ (paths.get(name)).sort();
      const lines = markdownIn(path.join(providerDir, skillPaths[0])).split("\n").filter((l) => LOAD_LINE.test(l));
      const loads = names.filter((other) => other !== name && lines.some((l) => quoted(other).test(l)));
      return [name, { paths: skillPaths, loads }];
    }),
  );
}

/**
 * Lines that tell the agent to load another skill, as providers phrase it:
 * 'Call the Skill tool with "grilling"', '**REQUIRED BACKGROUND:** the `technical-writing` skill',
 * 'load `reviewing-technical-prose`'. Other mentions are usually cross-references.
 */
const LOAD_LINE = /skill tool|required background|\bload\b/i;

/** @param {string} name */
function quoted(name) {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`[\`"]${n}[\`"]`);
}

/** @param {string} dir */
function markdownIn(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".md"))
    .map((e) => fs.readFileSync(path.join(e.parentPath, e.name), "utf8"))
    .join("\n");
}
