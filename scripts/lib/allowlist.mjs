import YAML from "yaml";

/**
 * @typedef {import("./plan.mjs").LinkSpec} LinkSpec
 * @typedef {import("./plan.mjs").Problem} Problem
 * @typedef {import("./discover.mjs").Found} Found
 * @typedef {{
 *   path?: string, install: boolean, dependsOn: string[],
 *   links?: LinkSpec[], run?: string[], undo?: string[],
 * }} SkillSettings
 * @typedef {{ prefix: string, skills: Map<string, SkillSettings> }} AllowList
 * @typedef {Record<string, string[]>} ProviderLock  skill name → the siblings it was last seen loading
 */

const SKILL_KEYS = ["path", "install", "depends-on", "links", "run", "undo"];

/**
 * @param {YAML.Document} doc
 * @param {string} file
 * @returns {{ list: AllowList, errors: Problem[] }}
 */
export function readAllowList(doc, file) {
  /** @type {Problem[]} */
  const errors = doc.errors.map((e) => ({ message: `${file}: ${e.message}` }));
  /** @type {AllowList} */
  const list = { prefix: "", skills: new Map() };
  if (errors.length) return { list, errors };

  /** @param {string} message */
  const fail = (message) => errors.push({ message: `${file}: ${message}` });
  const root = doc.toJS() ?? {};
  if (!isPlainObject(root)) return fail("expected a map with `prefix` and `skills`"), { list, errors };
  for (const key of Object.keys(root)) if (key !== "prefix" && key !== "skills") fail(`unknown key \`${key}\``);
  if (root.prefix !== undefined) {
    if (typeof root.prefix === "string") list.prefix = root.prefix;
    else fail("`prefix` must be a string");
  }
  const skills = root.skills ?? {};
  if (!isPlainObject(skills)) return fail("`skills` must be a map of skill name to true/false"), { list, errors };

  for (const [name, value] of Object.entries(skills)) {
    if (typeof value === "boolean") {
      list.skills.set(name, { install: value, dependsOn: [] });
      continue;
    }
    if (!isPlainObject(value)) {
      fail(`${name} must be true, false, or a map`);
      continue;
    }
    for (const key of Object.keys(value)) if (!SKILL_KEYS.includes(key)) fail(`unknown key \`${key}\` in ${name}`);
    /** @type {SkillSettings} */
    const entry = { install: false, dependsOn: [] };
    if (value.path !== undefined) {
      if (typeof value.path !== "string" || value.path.startsWith("/") || value.path.split("/").includes("..")) {
        fail(`${name}.path must be a folder inside the provider`);
      } else if (value.links !== undefined) {
        fail(`${name} sets both \`path\` and \`links\`; use \`path\` for one folder, \`links\` for more`);
      } else {
        entry.path = value.path;
      }
    }
    if (value.install !== undefined) {
      if (typeof value.install === "boolean") entry.install = value.install;
      else fail(`${name}.install must be true or false`);
    }
    if (value["depends-on"] !== undefined) {
      if (isStrings(value["depends-on"])) entry.dependsOn = value["depends-on"];
      else fail(`${name}.depends-on must be a list of skill names`);
    }
    if (value.links !== undefined) {
      const links = value.links;
      if (Array.isArray(links) && links.every((l) => isPlainObject(l) && isLinkSpec(l))) {
        entry.links = links;
        for (const { from, to } of links) {
          if (from.startsWith("/") || from.split("/").includes("..")) {
            fail(`${name}.links: \`from\` must be a path inside the provider, in ${from}`);
          } else if (from.split("/").slice(0, -1).some((part) => part.includes("*"))) {
            fail(`${name}.links: only the last part of \`from\` may contain *, in ${from}`);
          } else if (from.includes("*") && !to.endsWith("/")) {
            fail(`${name}.links: \`to\` must end with / when \`from\` is a glob, in ${to}`);
          }
          if (!to.startsWith("~/") && !to.startsWith("/")) {
            fail(`${name}.links: \`to\` must start with ~/ or /, in ${to}`);
          }
        }
        if ((value.run || value.undo) && links[0]?.from.includes("*")) {
          fail(`${name}.links: with run or undo, the first link must be a single path, since it records that the command ran`);
        }
      } else {
        fail(`${name}.links must be a list of { from, to }`);
      }
    }
    for (const key of /** @type {const} */ (["run", "undo"])) {
      if (value[key] === undefined) continue;
      if (isStrings(value[key]) && value[key].length) entry[key] = value[key];
      else fail(`${name}.${key} must be a command as a list, like [node, script.js, install]`);
    }
    list.skills.set(name, entry);
  }
  return { list, errors };
}

/**
 * Brings a provider's allow-list up to date with what's in the provider, without
 * touching anything you've set apart from `path`:
 * - new skills are added switched off, with their path and the siblings they load as depends-on;
 * - a `path` that no longer holds a skill follows the skill to its one new folder;
 * - new loads in skills you already have are reported once, because the lock remembers them.
 *
 * @param {{
 *   provider: string, doc: YAML.Document | null, found: Map<string, Found>,
 *   lock: ProviderLock | undefined, hasSkill: (rel: string) => boolean,
 * }} input
 * @returns {{ doc: YAML.Document, lock: ProviderLock, notes: string[] }}
 */
export function reconcile({ provider, doc, found, lock, hasSkill }) {
  const created = !doc;
  const out = doc ?? new YAML.Document({ prefix: "", skills: {} });
  if (!YAML.isMap(out.get("skills"))) out.set("skills", out.createNode({}));
  const skills = /** @type {YAML.YAMLMap} */ (out.get("skills"));
  /** @type {string[]} */
  const notes = [];
  /** @type {string[]} */
  const added = [];

  for (const [name, { paths, loads }] of found) {
    /** @type {unknown} */
    let entry = skills.get(name, true);
    if (entry === undefined) {
      added.push(name);
      const settings = { ...(paths.length === 1 && { path: paths[0] }), install: false };
      entry = out.createNode(loads.length ? { ...settings, "depends-on": loads } : settings);
      skills.set(name, entry);
    } else {
      const known = new Set([...(lock?.[name] ?? []), ...dependsOn(entry)]);
      for (const dep of loads.filter((d) => !known.has(d))) {
        notes.push(`${provider}/${name} now loads ${dep}; add it to depends-on if ${name} needs it`);
      }
    }
    if (YAML.isScalar(entry)) {
      const map = new YAML.YAMLMap();
      map.set("install", entry);
      skills.set(name, map);
      entry = map;
    }
    if (!YAML.isMap(entry)) continue;
    entry.flow = false;
    const deps = entry.get("depends-on", true);
    if (YAML.isSeq(deps)) deps.flow = true;

    const current = entry.get("path");
    if (entry.has("links") || (typeof current === "string" && hasSkill(current)) || paths.length !== 1) continue;
    if (typeof current === "string") {
      notes.push(`${provider}/${name} moved upstream: ${current} → ${paths[0]}`);
      entry.set("path", paths[0]);
    } else {
      entry.items.unshift(out.createPair("path", paths[0]));
    }
  }

  if (created) notes.unshift(`${provider}: ${found.size} skills found, all off`);
  else if (added.length) notes.unshift(`${provider}: new upstream, added switched off: ${added.join(", ")}`);
  const nextLock = Object.fromEntries([...found].filter(([, f]) => f.loads.length).map(([name, f]) => [name, f.loads]));
  return { doc: out, lock: nextLock, notes };
}

/** @param {unknown} node */
function dependsOn(node) {
  if (!YAML.isMap(node)) return [];
  const deps = node.get("depends-on");
  return YAML.isSeq(deps) ? deps.items.map((i) => String(YAML.isScalar(i) ? i.value : i)) : [];
}

/**
 * @param {unknown} v
 * @returns {v is Record<string, any>}
 */
function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * @param {unknown} v
 * @returns {v is string[]}
 */
function isStrings(v) {
  return Array.isArray(v) && v.every((s) => typeof s === "string");
}

/**
 * @param {Record<string, any>} v
 * @returns {v is LinkSpec}
 */
function isLinkSpec(v) {
  return typeof v.from === "string" && typeof v.to === "string" && Object.keys(v).length === 2;
}
