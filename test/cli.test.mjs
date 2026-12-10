import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { main } from "../scripts/lib/cli.mjs";

/** Lets local-path submodules clone, and gives commits an author. */
const GIT_ENV = {
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "protocol.file.allow",
  GIT_CONFIG_VALUE_0: "always",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

/**
 * A temp repo with `providers/<name>/<file>` fixtures, plus an empty temp HOME.
 * @param {Record<string, Record<string, string>>} providers
 */
function setup(providers) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-skills-")));
  const repo = path.join(root, "repo");
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  for (const [name, files] of Object.entries(providers)) {
    for (const [file, contents] of Object.entries(files)) write(path.join(repo, "providers", name, file), contents);
  }
  return { repo, home };
}

/**
 * @param {string} file
 * @param {string} contents
 */
function write(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

/**
 * @param {string[]} argv
 * @param {{ repo: string, home: string }} dirs
 */
function run(argv, dirs) {
  let output = "";
  const code = main(argv, { ...dirs, out: (line) => (output += line + "\n") });
  return { code, output };
}

/** @param {string} dir */
function tree(dir) {
  return fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).sort() : [];
}

const techWriter = {
  "skills/basics/SKILL.md": "---\nname: basics\n---\nThe rules. See also `runbooks`.\n",
  "skills/runbooks/SKILL.md": "---\nname: runbooks\n---\n**REQUIRED BACKGROUND:** the `basics` skill.\n",
  ".mirror/skills/basics/SKILL.md": "a duplicate build that discovery should skip",
};

test("a first run writes an allow-list with each skill's path, switched off, with the skills it loads as depends-on", () => {
  const dirs = setup({ tw: techWriter });

  const { code } = run([], dirs);

  assert.equal(code, 0);
  assert.equal(
    fs.readFileSync(path.join(dirs.repo, "skills--tw.yaml"), "utf8"),
    [
      'prefix: ""',
      "skills:",
      "  basics:",
      "    path: skills/basics",
      "    install: false",
      "  runbooks:",
      "    path: skills/runbooks",
      "    install: false",
      "    depends-on: [basics]",
      "",
    ].join("\n"),
  );
  assert.deepEqual(tree(dirs.home), []);
});

test("when upstream moves a skill, its path follows and the move is reported", () => {
  const dirs = setup({ tw: techWriter });
  const yamlPath = path.join(dirs.repo, "skills--tw.yaml");
  fs.writeFileSync(yamlPath, "skills:\n  basics:\n    path: skills/basics\n    install: true\n");
  const providerDir = path.join(dirs.repo, "providers/tw");
  fs.mkdirSync(path.join(providerDir, "skills/core"));
  fs.renameSync(path.join(providerDir, "skills/basics"), path.join(providerDir, "skills/core/basics"));

  const { output } = run([], dirs);

  assert.match(output, /tw\/basics moved upstream: skills\/basics → skills\/core\/basics/);
  assert.match(fs.readFileSync(yamlPath, "utf8"), /^ {2}basics:\n {4}path: skills\/core\/basics\n {4}install: true\n/m);
});

test("a path you set is kept and used, even inside a dot-folder discovery skips", () => {
  const dirs = setup({ tw: techWriter });
  const yaml = "skills:\n  basics:\n    path: .mirror/skills/basics\n    install: true\n";
  fs.writeFileSync(path.join(dirs.repo, "skills--tw.yaml"), yaml);

  assert.equal(run(["--apply"], dirs).code, 0);

  assert.match(fs.readFileSync(path.join(dirs.repo, "skills--tw.yaml"), "utf8"), /^ {2}basics:\n {4}path: \.mirror\/skills\/basics\n/m);
  assert.equal(
    fs.readlinkSync(path.join(dirs.home, ".agents/skills/basics")),
    path.join(dirs.repo, "providers/tw/.mirror/skills/basics"),
  );
});

test("rejects a skill that sets both path and links", () => {
  const dirs = setup({ tw: techWriter });
  fs.writeFileSync(
    path.join(dirs.repo, "skills--tw.yaml"),
    "skills:\n  basics:\n    path: skills/basics\n    links: [{from: skills/basics, to: ~/x}]\n",
  );

  const { code, output } = run([], dirs);

  assert.equal(code, 1);
  assert.match(output, /skills--tw.yaml: basics sets both `path` and `links`; use `path` for one folder, `links` for more/);
});

test("--apply links the skills switched on, and a second run finds nothing to do", () => {
  const dirs = setup({ tw: techWriter });
  run([], dirs);
  fs.writeFileSync(
    path.join(dirs.repo, "skills--tw.yaml"),
    "prefix: tw-  # keep this comment\nskills:\n  basics: true\n  runbooks: { install: true, depends-on: [basics] }\n",
  );

  assert.equal(run([], dirs).code, 0);
  assert.deepEqual(tree(dirs.home), [], "a dry run changes nothing");

  assert.equal(run(["--apply"], dirs).code, 0);
  const skillsDir = path.join(dirs.home, ".agents/skills");
  assert.deepEqual(fs.readdirSync(skillsDir).sort(), ["tw-basics", "tw-runbooks"]);
  assert.equal(fs.readlinkSync(path.join(skillsDir, "tw-runbooks")), path.join(dirs.repo, "providers/tw/skills/runbooks"));

  const again = run([], dirs);
  assert.match(again.output, /0 to link, 0 to unlink, 0 commands, 2 already up to date/);
  assert.match(fs.readFileSync(path.join(dirs.repo, "skills--tw.yaml"), "utf8"), /# keep this comment/);
});

test("after an upstream change, new skills are added switched off and new loads are reported once", () => {
  const dirs = setup({ tw: techWriter });
  run([], dirs);
  const yamlPath = path.join(dirs.repo, "skills--tw.yaml");
  fs.writeFileSync(yamlPath, "prefix: tw-\nskills:\n  basics: true  # mine\n  runbooks: false\n");

  write(
    path.join(dirs.repo, "providers/tw/skills/postmortems/SKILL.md"),
    "**REQUIRED BACKGROUND:** the `basics` skill.\nLater, load `runbooks` for the checklist.\n",
  );
  write(path.join(dirs.repo, "providers/tw/skills/basics/SKILL.md"), 'Then call the Skill tool with "runbooks".\n');

  const first = run([], dirs);
  assert.equal(
    fs.readFileSync(yamlPath, "utf8"),
    [
      "prefix: tw-",
      "skills:",
      "  basics:",
      "    path: skills/basics",
      "    install: true # mine",
      "  runbooks:",
      "    path: skills/runbooks",
      "    install: false",
      "  postmortems:",
      "    path: skills/postmortems",
      "    install: false",
      "    depends-on: [basics, runbooks]",
      "",
    ].join("\n"),
  );
  assert.match(first.output, /tw: new upstream, added switched off: postmortems/);
  assert.match(first.output, /tw\/basics now loads runbooks; add it to depends-on if basics needs it/);

  assert.doesNotMatch(run([], dirs).output, /now loads/);
});

test("runs a skill's command when it's switched on and undoes it when it's switched off", () => {
  const dirs = setup({
    pt: {
      "skills/pt/SKILL.md": "Ponytail.\n",
      "hooks.js": [
        'const fs = require("node:fs"), os = require("node:os"), p = os.homedir() + "/hooks.json";',
        'if (process.argv[2] === "install") fs.writeFileSync(p, "installed from " + process.cwd());',
        "else fs.rmSync(p);",
      ].join("\n"),
    },
  });
  const yamlPath = path.join(dirs.repo, "skills--pt.yaml");
  const hooksJson = path.join(dirs.home, "hooks.json");
  const skillYaml = (/** @type {boolean} */ on) =>
    `skills:\n  pt:\n    install: ${on}\n    run: [node, hooks.js, install]\n    undo: [node, hooks.js, uninstall]\n`;

  fs.writeFileSync(yamlPath, skillYaml(true));
  assert.equal(run(["--apply"], dirs).code, 0);
  assert.equal(fs.readFileSync(hooksJson, "utf8"), `installed from ${path.join(dirs.repo, "providers/pt")}`);

  fs.writeFileSync(yamlPath, skillYaml(false));
  assert.equal(run(["--apply"], dirs).code, 0);
  assert.equal(fs.existsSync(hooksJson), false);
  assert.deepEqual(fs.readdirSync(path.join(dirs.home, ".agents/skills")), []);
});

test("a command that fails is tried again on the next run", () => {
  const dirs = setup({
    pt: {
      "skills/pt/SKILL.md": "Ponytail.\n",
      "hooks.js": 'if (!require("node:fs").existsSync("ready")) { console.error("not ready"); process.exit(1); }',
    },
  });
  fs.writeFileSync(path.join(dirs.repo, "skills--pt.yaml"), "skills:\n  pt: {install: true, run: [node, hooks.js]}\n");

  const failed = run(["--apply"], dirs);
  assert.equal(failed.code, 3);
  assert.match(failed.output, /not ready/);

  fs.writeFileSync(path.join(dirs.repo, "providers/pt/ready"), "");
  const retried = run(["--apply"], dirs);
  assert.equal(retried.code, 0);
  assert.match(retried.output, /run {5}pt\/pt/);
  assert.equal(fs.readlinkSync(path.join(dirs.home, ".agents/skills/pt")), path.join(dirs.repo, "providers/pt/skills/pt"));
});

test("a step that fails stops the run with exit 3 and says what it was doing", () => {
  const dirs = setup({ tw: techWriter });
  fs.writeFileSync(path.join(dirs.repo, "skills--tw.yaml"), "skills:\n  basics: true\n");
  fs.writeFileSync(path.join(dirs.home, ".agents"), "a file where a folder should be");

  const { code, output } = run(["--apply"], dirs);

  assert.equal(code, 3);
  assert.match(output, /stopped after 0 of 1 steps: tw\/basics: couldn't link ~\/.agents\/skills\/basics: ENOTDIR/);
});

test("problems stop every change to HOME and exit 1, listing each fix", () => {
  const dirs = setup({ tw: techWriter });
  fs.writeFileSync(
    path.join(dirs.repo, "skills--tw.yaml"),
    "skills:\n  basics: false\n  runbooks: { install: true, depends-on: [basics] }\n",
  );
  write(path.join(dirs.repo, "skills--typo.yaml"), "skills: {}\n");

  const { code, output } = run(["--apply"], dirs);

  assert.equal(code, 1);
  assert.deepEqual(tree(dirs.home), []);
  assert.match(output, /2 problems, so nothing in ~ was changed:/);
  assert.match(output, /tw\/runbooks depends on basics, which isn't installed\n {4}fix: set `basics: true` in skills--tw.yaml/);
  assert.match(output, /skills--typo.yaml has no providers\/typo/);
});

test("update pulls each provider's upstream, shows the new commits, then syncs", () => {
  const { repo, home } = setup({});
  const upstream = path.join(path.dirname(repo), "upstream");
  /** @param {string} cwd @param {string[]} args */
  const git = (cwd, ...args) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
    assert.equal(r.status, 0, r.stderr);
  };
  write(path.join(upstream, "skills/basics/SKILL.md"), "The rules.\n");
  git(upstream, "init", "-q", "-b", "main");
  git(upstream, "add", ".");
  git(upstream, "commit", "-q", "-m", "basics");
  fs.mkdirSync(repo);
  git(repo, "init", "-q");
  git(repo, "submodule", "add", "-q", upstream, "providers/tw");
  run([], { repo, home });

  write(path.join(upstream, "skills/runbooks/SKILL.md"), "Needs the `basics` skill.\n");
  git(upstream, "add", ".");
  git(upstream, "commit", "-q", "-m", "add runbooks");

  const previous = process.env;
  process.env = { ...process.env, ...GIT_ENV };
  try {
    const { code, output } = run(["update"], { repo, home });
    assert.equal(code, 0, output);
    assert.match(output, /tw: 1 new commit\n {4}[0-9a-f]+ add runbooks/);
    assert.match(output, /tw: new upstream, added switched off: runbooks/);
  } finally {
    process.env = previous;
  }
});

test("rejects unknown keys in an allow-list, leaving the file and its lock entry as they were", () => {
  const dirs = setup({ tw: techWriter });
  run([], dirs);
  const lockBefore = fs.readFileSync(path.join(dirs.repo, "skills.lock.json"), "utf8");
  const yaml = "skills:\n  runbooks: { install: true, depends_on: [basics] }\n";
  fs.writeFileSync(path.join(dirs.repo, "skills--tw.yaml"), yaml);

  const { code, output } = run([], dirs);

  assert.equal(code, 1);
  assert.match(output, /skills--tw.yaml: unknown key `depends_on` in runbooks/);
  assert.equal(fs.readFileSync(path.join(dirs.repo, "skills--tw.yaml"), "utf8"), yaml);
  assert.equal(fs.readFileSync(path.join(dirs.repo, "skills.lock.json"), "utf8"), lockBefore);
});
