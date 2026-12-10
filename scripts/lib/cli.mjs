import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import YAML from "yaml";
import { discover } from "./discover.mjs";
import { readAllowList, reconcile } from "./allowlist.mjs";
import { allowListFile, plan, tilde } from "./plan.mjs";
import { apply, realDisk } from "./apply.mjs";

const USAGE = `usage: skills [--apply] [--rerun]
       skills update [provider...] [--apply] [--rerun]

  (no verb)  sync allow-lists with providers/, check everything, show the plan
  update     git submodule update --remote first, then the same
  --apply    make the changes in your home folder (otherwise nothing there changes)
  --rerun    run every installed skill's \`run\` command again`;

const LOCK = "skills.lock.json";

/**
 * @param {string[]} argv
 * @param {{ repo: string, home: string, out: (line: string) => void }} ctx
 * @returns {number} exit code: 0 ok, 1 problems found (home untouched), 2 usage, 3 apply stopped partway
 */
export function main(argv, { repo, home, out }) {
  const flags = new Set(argv.filter((a) => a.startsWith("-")));
  const words = argv.filter((a) => !a.startsWith("-"));
  for (const f of flags) if (f !== "--apply" && f !== "--rerun") return out(USAGE), 2;
  const [verb, ...requested] = words;
  if (verb !== undefined && verb !== "update") return out(USAGE), 2;
  const applying = flags.has("--apply");

  const providersRoot = path.join(repo, "providers");
  const names = fs.existsSync(providersRoot)
    ? fs.readdirSync(providersRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()
    : [];

  if (verb === "update") {
    const unknown = requested.filter((n) => !names.includes(n));
    if (unknown.length) return out(`no such provider: ${unknown.join(", ")}`), 2;
    if (!update(repo, requested.length ? requested : names, out)) return 1;
  } else if (requested.length) {
    return out(USAGE), 2;
  }

  const { providers, problems, notes } = syncAllowLists(repo, names);
  if (notes.length) {
    out("Upstream");
    for (const n of notes) out(`  ${n}`);
    out("");
  }

  const result = plan({ repo, home, providers, disk: realDisk, rerun: flags.has("--rerun") });
  if (problems.length) Object.assign(result, { actions: [], errors: [...problems, ...result.errors] });
  for (const w of result.warnings) out(`warning: ${w}`);
  if (result.warnings.length) out("");

  if (result.errors.length) {
    out(`${result.errors.length} problem${result.errors.length === 1 ? "" : "s"}, so nothing in ~ was changed:`);
    for (const e of result.errors) {
      out(`  ${e.message}`);
      if (e.fix) out(`    fix: ${e.fix}`);
    }
    return 1;
  }

  /** @param {string} p */
  const show = (p) => (p.startsWith(repo + path.sep) ? path.relative(repo, p) : tilde(p, home));
  out(applying ? "APPLYING to ~" : "DRY RUN: nothing in ~ changes until you pass --apply");
  const rows = result.actions.map((a) =>
    a.op === "link" ? [a.op, show(a.to), show(a.from)] : a.op === "unlink" ? [a.op, show(a.path), ""] : [a.op, a.skill, a.argv.join(" ")],
  );
  const width = Math.max(0, ...rows.map(([, left]) => left.length));
  for (const [op, left, right] of rows) out(`  ${op.padEnd(7)} ${left.padEnd(width)}  ${right}`.trimEnd());
  const count = (/** @type {string[]} */ ...ops) => result.actions.filter((a) => ops.includes(a.op)).length;
  out("");
  out(`${count("link")} to link, ${count("unlink")} to unlink, ${count("run", "undo")} commands, ${result.upToDate} already up to date`);
  if (!applying) return 0;

  const applied = apply(result.actions, { home, out });
  if (applied.failed) {
    out(`stopped after ${applied.done} of ${result.actions.length} steps: ${applied.failed}`);
    out("Fix it and run again; finished steps won't be repeated.");
    return 3;
  }
  return 0;
}

/**
 * Rewrites each provider's allow-list and the lock to match what's in providers/,
 * and returns the providers ready to plan. A provider whose allow-list is broken is
 * left out of the plan, and its file and lock entry are left as they were.
 *
 * @param {string} repo
 * @param {string[]} names
 */
function syncAllowLists(repo, names) {
  const lockPath = path.join(repo, LOCK);
  /** @type {Record<string, import("./allowlist.mjs").ProviderLock>} */
  let oldLock = {};
  /** @type {string[]} */
  const notes = [];
  try {
    oldLock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  } catch (e) {
    if (fs.existsSync(lockPath)) notes.push(`${LOCK} couldn't be read, so it was rebuilt (${e instanceof Error ? e.message : e})`);
  }
  /** @type {Record<string, import("./allowlist.mjs").ProviderLock>} */
  const lock = {};
  /** @type {import("./plan.mjs").Provider[]} */
  const providers = [];
  /** @type {import("./plan.mjs").Problem[]} */
  const problems = [];

  for (const name of names) {
    const file = allowListFile(name);
    const filePath = path.join(repo, file);
    const before = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : null;
    const parsed = before === null ? null : YAML.parseDocument(before);
    if (parsed) {
      const { errors } = readAllowList(parsed, file);
      if (errors.length) {
        problems.push(...errors);
        if (oldLock[name]) lock[name] = oldLock[name];
        continue;
      }
    }
    const providerDir = path.join(repo, "providers", name);
    /** @param {string} rel */
    const hasSkill = (rel) => fs.existsSync(path.join(providerDir, rel, "SKILL.md"));
    const found = discover(providerDir);
    const synced = reconcile({ provider: name, doc: parsed, found, lock: oldLock[name], hasSkill });
    notes.push(...synced.notes);
    lock[name] = synced.lock;
    const after = synced.doc.toString({ lineWidth: 0, flowCollectionPadding: false });
    if (after !== before) fs.writeFileSync(filePath, after);

    const { list } = readAllowList(synced.doc, file);
    providers.push({
      name,
      prefix: list.prefix,
      skills: [...list.skills].map(([skill, settings]) => ({
        name: skill,
        ...settings,
        found: settings.path && hasSkill(settings.path) ? [settings.path] : (found.get(skill)?.paths ?? []),
      })),
    });
  }
  const lockText = JSON.stringify(lock, null, 2) + "\n";
  if (!fs.existsSync(lockPath) || fs.readFileSync(lockPath, "utf8") !== lockText) fs.writeFileSync(lockPath, lockText);

  for (const entry of fs.readdirSync(repo)) {
    const name = /^skills--(.+)\.yaml$/.exec(entry)?.[1];
    if (name && !names.includes(name)) problems.push({ message: `${entry} has no providers/${name}`, fix: `git submodule add <url> providers/${name}` });
  }
  return { providers, problems, notes };
}

/**
 * Moves each provider to its upstream branch tip and prints what came in.
 * @param {string} repo
 * @param {string[]} names
 * @param {(line: string) => void} out
 * @returns {boolean} false if git failed
 */
function update(repo, names, out) {
  /** @param {string[]} args */
  const git = (...args) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  /** @param {string} name */
  const head = (name) => git("-C", `providers/${name}`, "rev-parse", "HEAD").stdout.trim();

  const before = new Map(names.map((n) => [n, head(n)]));
  const pulled = git("submodule", "update", "--remote", "--", ...names.map((n) => `providers/${n}`));
  if (pulled.status !== 0) {
    out(`git submodule update failed:\n${pulled.stderr.trimEnd()}`);
    return false;
  }
  out("Updates");
  for (const name of names) {
    const range = `${before.get(name)}..${head(name)}`;
    const log = git("-C", `providers/${name}`, "log", "--oneline", "--no-decorate", range).stdout.trim();
    const commits = log ? log.split("\n") : [];
    out(`  ${name}: ${commits.length ? `${commits.length} new commit${commits.length === 1 ? "" : "s"}` : "up to date"}`);
    for (const c of commits.slice(0, 10)) out(`    ${c}`);
    if (commits.length > 10) out(`    … and ${commits.length - 10} more (git -C providers/${name} log ${range})`);
  }
  out("");
  return true;
}
