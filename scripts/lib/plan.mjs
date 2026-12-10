import path from "node:path";

/**
 * @typedef {{ kind: "missing" } | { kind: "dir" } | { kind: "file" } | { kind: "link", target: string }} Entry
 * @typedef {{ stat(p: string): Entry, list(dir: string): string[] }} Disk
 *   `stat` is lstat (a link's `target` is the raw readlink); `list` returns entry names.
 * @typedef {{ from: string, to: string }} LinkSpec
 *   `from` is provider-relative and may end in a `*` glob segment; `to` may start with `~/`
 *   and, when `from` is a glob, must end with `/`.
 * @typedef {{
 *   name: string, install: boolean, dependsOn: string[],
 *   links?: LinkSpec[], run?: string[], undo?: string[],
 *   found: string[],
 * }} Skill
 *   `found` lists provider-relative folders holding a SKILL.md for this name.
 * @typedef {{ name: string, prefix: string, skills: Skill[] }} Provider
 * @typedef {{ repo: string, home: string, providers: Provider[], disk: Disk, rerun?: boolean }} PlanInput
 * @typedef {{ op: "link", from: string, to: string, skill: string }
 *   | { op: "unlink", path: string }
 *   | { op: "run" | "undo", argv: string[], cwd: string, skill: string }} Action
 * @typedef {{ message: string, fix?: string }} Problem
 * @typedef {{ actions: Action[], errors: Problem[], warnings: string[], upToDate: number }} Plan
 */

/**
 * @param {PlanInput} input
 * @returns {Plan}
 */
export function plan({ repo, home, providers, disk, rerun = false }) {
  const providersRoot = path.join(repo, "providers");
  /** @type {Action[]} */
  const undos = [];
  /** @type {Action[]} */
  const links = [];
  /** @type {Action[]} */
  const runs = [];
  /** @type {Map<string, string>} target path → skill id */
  const wanted = new Map();
  /** @type {Problem[]} */
  const errors = [];
  /** @type {string[]} */
  const warnings = [];
  let upToDate = 0;
  for (const provider of providers) {
    const providerDir = path.join(providersRoot, provider.name);
    const file = allowListFile(provider.name);
    const byName = new Map(provider.skills.map((s) => [s.name, s]));
    for (const skill of provider.skills) {
      const id = `${provider.name}/${skill.name}`;
      const gone = !skill.found.length;
      if (gone) warnings.push(`${id} is gone upstream; remove it from ${file}`);

      // A skill's first link is the record that its `run` command succeeded, so it's
      // made after the command and removed after `undo`.
      const record = recordPath(skill, provider.prefix, home);
      if (gone || !skill.install) {
        if (skill.undo && isInside(linkTarget(disk, record), providersRoot)) {
          undos.push({ op: "undo", argv: skill.undo, cwd: providerDir, skill: id });
        }
        continue;
      }

      for (const dep of skill.dependsOn) {
        const target = byName.get(dep);
        if (!target) {
          errors.push({ message: `${id} depends on ${dep}, which ${provider.name} doesn't have`, fix: `fix depends-on in ${file}` });
        } else if (!target.found.length) {
          errors.push({ message: `${id} depends on ${dep}, which is gone upstream`, fix: `remove ${dep} from its depends-on in ${file}` });
        } else if (!target.install) {
          errors.push({ message: `${id} depends on ${dep}, which isn't installed`, fix: `set \`${dep}: true\` in ${file}` });
        }
      }

      const resolved = resolveLinks(skill, provider, { providerDir, home, disk, file });
      errors.push(...resolved.errors);
      const needsRun = skill.run !== undefined && (rerun || linkTarget(disk, record) !== resolved.links[0]?.from);
      /** @type {Action | undefined} */
      let recordLink;
      for (const { from, to } of resolved.links) {
        const other = wanted.get(to);
        if (other) {
          errors.push({ message: `${other} and ${id} both install to ${tilde(to, home)}`, fix: "give one provider a `prefix`, or turn one off" });
          continue;
        }
        wanted.set(to, id);
        const existing = disk.stat(to);
        const target = linkTarget(disk, to);
        if (target === from) {
          upToDate++;
        } else if (existing.kind === "missing" || isInside(target, providersRoot)) {
          /** @type {Action} */
          const link = { op: "link", from, to, skill: id };
          if (needsRun && to === record) recordLink = link;
          else links.push(link);
        } else {
          errors.push(occupied(to, existing, target, home));
        }
      }
      if (needsRun && skill.run) runs.push({ op: "run", argv: skill.run, cwd: providerDir, skill: id });
      if (recordLink) runs.push(recordLink);
    }
  }

  /** @param {string} p */
  const isStale = (p) => !wanted.has(p) && isInside(linkTarget(disk, p), providersRoot);

  /** @type {Action[]} */
  const unlinks = [];
  const destinations = new Set([...DESTINATIONS.map((d) => path.join(home, d)), ...[...wanted.keys()].map(path.dirname)]);
  for (const dir of [...destinations].sort()) {
    const dirTarget = linkTarget(disk, dir);
    if (dirTarget === repo || isInside(dirTarget, repo)) {
      errors.push({
        message: `${tilde(dir, home)} is a link into this repo, so links would be written into the repo`,
        fix: `rm ${tilde(dir, home)}`,
      });
      continue;
    }
    for (const name of disk.list(dir)) {
      const p = path.join(dir, name);
      if (isStale(p)) unlinks.push({ op: "unlink", path: p });
    }
  }

  const cursorDirs = CURSOR_SKILL_DIRS.map((d) => path.join(home, d));
  for (const to of wanted.keys()) {
    const side = cursorDirs.indexOf(path.dirname(to));
    if (side === -1) continue;
    const twin = path.join(cursorDirs[1 - side], path.basename(to));
    const entry = disk.stat(twin);
    if (entry.kind === "missing" || isStale(twin) || (wanted.has(twin) && side === 1)) continue;
    errors.push({
      message: `Cursor would load ${path.basename(to)} twice: ${tilde(to, home)} and ${tilde(twin, home)}`,
      fix: wanted.has(twin) ? "turn one off, or give one provider a `prefix`" : removeCommand(twin, entry, home),
    });
  }

  if (errors.length) return { actions: [], errors, warnings, upToDate: 0 };
  return { actions: [...undos, ...unlinks, ...links, ...runs], errors, warnings, upToDate };
}

/** @param {string} provider */
export function allowListFile(provider) {
  return `skills--${provider}.yaml`;
}

/**
 * Where a skill's first link goes, worked out from its settings alone so it's known
 * even for a skill that's gone upstream.
 *
 * @param {Skill} skill
 * @param {string} prefix
 * @param {string} home
 */
function recordPath(skill, prefix, home) {
  return skill.links ? expandHome(skill.links[0].to, home) : path.join(home, ".agents/skills", prefix + skill.name);
}

/**
 * @param {string} p
 * @param {string} home
 */
function expandHome(p, home) {
  return p.startsWith("~/") ? path.join(home, p.slice(2)) : p;
}

/** Folders scanned for stale links even when no wanted link lands in them. */
const DESTINATIONS = [".agents/skills", ".cursor/skills", ".claude/skills", ".cursor/agents", ".claude/agents"];

/** Cursor loads skills from both of these, so one name in each is a duplicate. */
const CURSOR_SKILL_DIRS = [".cursor/skills", ".agents/skills"];

/**
 * The absolute links a skill wants: its `links`, or else its one found folder linked
 * into ~/.agents/skills under the prefixed name.
 *
 * @param {Skill} skill
 * @param {Provider} provider
 * @param {{ providerDir: string, home: string, disk: Disk, file: string }} ctx
 * @returns {{ links: { from: string, to: string }[], errors: Problem[] }}
 */
function resolveLinks(skill, provider, { providerDir, home, disk, file }) {
  const id = `${provider.name}/${skill.name}`;
  if (!skill.links) {
    if (skill.found.length > 1) {
      return {
        links: [],
        errors: [
          {
            message: `${id} was found in ${skill.found.length} folders (${skill.found.join(", ")})`,
            fix: `choose one with \`path\` (or \`links\`) in ${file}`,
          },
        ],
      };
    }
    const to = path.join(home, ".agents/skills", provider.prefix + skill.name);
    return { links: [{ from: path.join(providerDir, skill.found[0]), to }], errors: [] };
  }

  const links = [];
  const errors = [];
  for (const spec of skill.links) {
    const from = path.join(providerDir, spec.from);
    const to = expandHome(spec.to, home);
    const pattern = path.basename(from);
    if (pattern.includes("*")) {
      const re = new RegExp("^" + pattern.split("*").map(escapeRegExp).join("[^/]*") + "$");
      const matches = disk.list(path.dirname(from)).filter((name) => re.test(name));
      if (!matches.length) errors.push({ message: `${id} links from ${spec.from}, which matches nothing`, fix: `fix links in ${file}` });
      for (const name of matches) links.push({ from: path.join(path.dirname(from), name), to: path.join(to, name) });
    } else if (disk.stat(from).kind === "missing") {
      errors.push({ message: `${id} links from ${spec.from}, which doesn't exist`, fix: `fix links in ${file}` });
    } else {
      links.push({ from, to });
    }
  }
  return { links, errors };
}

/** @param {string} s */
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * @param {string} to
 * @param {Entry} existing
 * @param {string | undefined} target
 * @param {string} home
 * @returns {Problem}
 */
function occupied(to, existing, target, home) {
  const shown = tilde(to, home);
  const fix = removeCommand(to, existing, home);
  if (existing.kind === "dir") return { message: `${shown} is a folder this repo didn't create`, fix };
  if (existing.kind === "link") return { message: `${shown} links to ${target}, outside this repo`, fix };
  return { message: `${shown} is a file this repo didn't create`, fix };
}

/**
 * @param {string} p
 * @param {Entry} entry
 * @param {string} home
 */
function removeCommand(p, entry, home) {
  return `${entry.kind === "dir" ? "rm -rf" : "rm"} ${tilde(p, home)}`;
}

/**
 * @param {string} p
 * @param {string} home
 */
export function tilde(p, home) {
  return p === home || isInside(p, home) ? "~" + p.slice(home.length) : p;
}

/**
 * @param {string | undefined} p
 * @param {string} dir
 */
function isInside(p, dir) {
  return p !== undefined && p.startsWith(dir + path.sep);
}

/**
 * The absolute path a symlink at `p` points to, or undefined if `p` isn't a symlink.
 * @param {Disk} disk
 * @param {string} p
 */
function linkTarget(disk, p) {
  const entry = disk.stat(p);
  return entry.kind === "link" ? path.resolve(path.dirname(p), entry.target) : undefined;
}
