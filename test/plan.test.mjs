import { test } from "node:test";
import assert from "node:assert/strict";
import { plan } from "../scripts/lib/plan.mjs";
import { literalDisk } from "./disk.mjs";

const repo = "/repo";
const home = "/home";
const tw = "/repo/providers/tw";

/**
 * @param {Partial<import("../scripts/lib/plan.mjs").Skill> & { name: string }} s
 * @returns {import("../scripts/lib/plan.mjs").Skill}
 */
function skill(s) {
  return { install: true, dependsOn: [], found: [`skills/${s.name}`], ...s };
}

test("links an installed skill into ~/.agents/skills under its prefixed name", () => {
  const result = plan({
    repo,
    home,
    providers: [{ name: "tw", prefix: "tw-", skills: [skill({ name: "writing" })] }],
    disk: literalDisk({ [`${tw}/skills/writing/SKILL.md`]: "file" }),
  });

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.actions, [
    { op: "link", from: `${tw}/skills/writing`, to: "/home/.agents/skills/tw-writing", skill: "tw/writing" },
  ]);
});

test("leaves a correct link alone and counts it as current", () => {
  const result = plan({
    repo,
    home,
    providers: [{ name: "tw", prefix: "tw-", skills: [skill({ name: "writing" })] }],
    disk: literalDisk({
      [`${tw}/skills/writing/SKILL.md`]: "file",
      "/home/.agents/skills/tw-writing": { link: `${tw}/skills/writing` },
    }),
  });

  assert.deepEqual(result.actions, []);
  assert.equal(result.upToDate, 1);
});

test("removes links into providers/ that are no longer wanted, and nothing else", () => {
  const result = plan({
    repo,
    home,
    providers: [{ name: "tw", prefix: "tw-", skills: [skill({ name: "writing", install: false })] }],
    disk: literalDisk({
      [`${tw}/skills/writing/SKILL.md`]: "file",
      "/home/.agents/skills/tw-writing": { link: `${tw}/skills/writing` },
      "/home/.agents/skills/tw-deleted-upstream": { link: `${tw}/skills/deleted-upstream` },
      "/home/.agents/skills/someone-elses": { link: "/elsewhere/skill" },
      "/home/.agents/skills/a-real-folder/SKILL.md": "file",
    }),
  });

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.actions, [
    { op: "unlink", path: "/home/.agents/skills/tw-deleted-upstream" },
    { op: "unlink", path: "/home/.agents/skills/tw-writing" },
  ]);
});

test("fails without any actions when an installed skill depends on one that isn't", () => {
  const result = plan({
    repo,
    home,
    providers: [
      {
        name: "tw",
        prefix: "tw-",
        skills: [
          skill({ name: "basics", install: false }),
          skill({ name: "runbooks", dependsOn: ["basics"] }),
          skill({ name: "other" }),
        ],
      },
    ],
    disk: literalDisk({}),
  });

  assert.deepEqual(result.actions, []);
  assert.deepEqual(result.errors, [
    { message: "tw/runbooks depends on basics, which isn't installed", fix: "set `basics: true` in skills--tw.yaml" },
  ]);
});

test("refuses to replace a real folder or someone else's link, and says how to clear it", () => {
  const result = plan({
    repo,
    home,
    providers: [{ name: "tw", prefix: "tw-", skills: [skill({ name: "copied" }), skill({ name: "old-clone" })] }],
    disk: literalDisk({
      "/home/.agents/skills/tw-copied/SKILL.md": "file",
      "/home/.agents/skills/tw-old-clone": { link: "/old/clone/skills/old-clone" },
    }),
  });

  assert.deepEqual(result.actions, []);
  assert.deepEqual(result.errors, [
    {
      message: "~/.agents/skills/tw-copied is a folder this repo didn't create",
      fix: "rm -rf ~/.agents/skills/tw-copied",
    },
    {
      message: "~/.agents/skills/tw-old-clone links to /old/clone/skills/old-clone, outside this repo",
      fix: "rm ~/.agents/skills/tw-old-clone",
    },
  ]);
});

test("re-points its own link when the skill moved inside the provider", () => {
  const result = plan({
    repo,
    home,
    providers: [{ name: "tw", prefix: "tw-", skills: [skill({ name: "writing" })] }],
    disk: literalDisk({ "/home/.agents/skills/tw-writing": { link: `${tw}/old-place/writing` } }),
  });

  assert.deepEqual(result.actions, [
    { op: "link", from: `${tw}/skills/writing`, to: "/home/.agents/skills/tw-writing", skill: "tw/writing" },
  ]);
});

test("explicit links replace the default link, and a glob links each match into a folder", () => {
  const imp = "/repo/providers/imp";
  const result = plan({
    repo,
    home,
    providers: [
      {
        name: "imp",
        prefix: "",
        skills: [
          skill({
            name: "imp",
            found: [".cursor/skills/imp", ".claude/skills/imp"],
            links: [
              { from: ".cursor/skills/imp", to: "~/.cursor/skills/imp" },
              { from: ".cursor/agents/*.md", to: "~/.cursor/agents/" },
            ],
          }),
        ],
      },
    ],
    disk: literalDisk({
      [`${imp}/.cursor/skills/imp/SKILL.md`]: "file",
      [`${imp}/.cursor/agents/a.md`]: "file",
      [`${imp}/.cursor/agents/b.md`]: "file",
      [`${imp}/.cursor/agents/notes.txt`]: "file",
    }),
  });

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.actions, [
    { op: "link", from: `${imp}/.cursor/skills/imp`, to: "/home/.cursor/skills/imp", skill: "imp/imp" },
    { op: "link", from: `${imp}/.cursor/agents/a.md`, to: "/home/.cursor/agents/a.md", skill: "imp/imp" },
    { op: "link", from: `${imp}/.cursor/agents/b.md`, to: "/home/.cursor/agents/b.md", skill: "imp/imp" },
  ]);
});

test("fails when a link source is missing, or a skill is found twice without explicit links", () => {
  const result = plan({
    repo,
    home,
    providers: [
      {
        name: "imp",
        prefix: "",
        skills: [
          skill({ name: "twice", found: [".a/twice", ".b/twice"] }),
          skill({ name: "imp", links: [{ from: "agents/*.md", to: "~/.cursor/agents/" }, { from: "gone", to: "~/x" }] }),
        ],
      },
    ],
    disk: literalDisk({}),
  });

  assert.deepEqual(result.errors, [
    {
      message: "imp/twice was found in 2 folders (.a/twice, .b/twice)",
      fix: "choose one with `path` (or `links`) in skills--imp.yaml",
    },
    { message: "imp/imp links from agents/*.md, which matches nothing", fix: "fix links in skills--imp.yaml" },
    { message: "imp/imp links from gone, which doesn't exist", fix: "fix links in skills--imp.yaml" },
  ]);
});

test("fails when two providers would install to the same path", () => {
  const result = plan({
    repo,
    home,
    providers: [
      { name: "a", prefix: "", skills: [skill({ name: "review" })] },
      { name: "b", prefix: "", skills: [skill({ name: "review" })] },
    ],
    disk: literalDisk({}),
  });

  assert.deepEqual(result.actions, []);
  assert.deepEqual(result.errors, [
    {
      message: "a/review and b/review both install to ~/.agents/skills/review",
      fix: "give one provider a `prefix`, or turn one off",
    },
  ]);
});

test("fails when Cursor would see the same skill name in both of its skill folders", () => {
  const result = plan({
    repo,
    home,
    providers: [
      {
        name: "imp",
        prefix: "",
        skills: [skill({ name: "imp", links: [{ from: "skills/imp", to: "~/.cursor/skills/imp" }] })],
      },
    ],
    disk: literalDisk({
      "/repo/providers/imp/skills/imp/SKILL.md": "file",
      "/home/.agents/skills/imp/SKILL.md": "file",
    }),
  });

  assert.deepEqual(result.errors, [
    {
      message: "Cursor would load imp twice: ~/.cursor/skills/imp and ~/.agents/skills/imp",
      fix: "rm -rf ~/.agents/skills/imp",
    },
  ]);
});

const pt = "/repo/providers/pt";
const hooks = { run: ["node", "hooks.js", "install"], undo: ["node", "hooks.js", "uninstall"] };

test("runs a skill's command before making its first link, so a failed command is retried", () => {
  const result = plan({
    repo,
    home,
    providers: [
      {
        name: "pt",
        prefix: "",
        skills: [
          skill({
            name: "pt",
            ...hooks,
            links: [
              { from: "skills/pt", to: "~/.agents/skills/pt" },
              { from: "agents/pt.md", to: "~/.cursor/agents/pt.md" },
            ],
          }),
        ],
      },
    ],
    disk: literalDisk({ [`${pt}/skills/pt/SKILL.md`]: "file", [`${pt}/agents/pt.md`]: "file" }),
  });

  assert.deepEqual(result.actions, [
    { op: "link", from: `${pt}/agents/pt.md`, to: "/home/.cursor/agents/pt.md", skill: "pt/pt" },
    { op: "run", argv: ["node", "hooks.js", "install"], cwd: pt, skill: "pt/pt" },
    { op: "link", from: `${pt}/skills/pt`, to: "/home/.agents/skills/pt", skill: "pt/pt" },
  ]);
});

test("doesn't run the command for an already-linked skill unless asked to rerun", () => {
  const input = {
    repo,
    home,
    providers: [{ name: "pt", prefix: "", skills: [skill({ name: "pt", ...hooks })] }],
    disk: literalDisk({
      [`${pt}/skills/pt/SKILL.md`]: "file",
      "/home/.agents/skills/pt": { link: `${pt}/skills/pt` },
    }),
  };

  assert.deepEqual(plan(input).actions, []);
  assert.deepEqual(plan({ ...input, rerun: true }).actions, [
    { op: "run", argv: ["node", "hooks.js", "install"], cwd: pt, skill: "pt/pt" },
  ]);
});

test("undoes a skill's command before unlinking it, when the skill is being switched off", () => {
  const result = plan({
    repo,
    home,
    providers: [{ name: "pt", prefix: "", skills: [skill({ name: "pt", install: false, ...hooks })] }],
    disk: literalDisk({
      [`${pt}/skills/pt/SKILL.md`]: "file",
      "/home/.agents/skills/pt": { link: `${pt}/skills/pt` },
    }),
  });

  assert.deepEqual(result.actions, [
    { op: "undo", argv: ["node", "hooks.js", "uninstall"], cwd: pt, skill: "pt/pt" },
    { op: "unlink", path: "/home/.agents/skills/pt" },
  ]);
});

test("warns about an installed skill that's gone upstream, and prunes its link", () => {
  const result = plan({
    repo,
    home,
    providers: [{ name: "tw", prefix: "tw-", skills: [skill({ name: "gone", found: [] })] }],
    disk: literalDisk({ "/home/.agents/skills/tw-gone": { link: `${tw}/skills/gone` } }),
  });

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, ["tw/gone is gone upstream; remove it from skills--tw.yaml"]);
  assert.deepEqual(result.actions, [{ op: "unlink", path: "/home/.agents/skills/tw-gone" }]);
});

test("fails when a destination folder is itself a link into this repo", () => {
  const result = plan({
    repo,
    home,
    providers: [{ name: "tw", prefix: "tw-", skills: [skill({ name: "writing" })] }],
    disk: literalDisk({ "/home/.agents/skills": { link: "/repo/providers/tw/skills" } }),
  });

  assert.deepEqual(result.actions, []);
  assert.deepEqual(result.errors, [
    {
      message: "~/.agents/skills is a link into this repo, so links would be written into the repo",
      fix: "rm ~/.agents/skills",
    },
  ]);
});

test("also catches a duplicate the other way round: a new ~/.agents/skills link with a folder in ~/.cursor/skills", () => {
  const result = plan({
    repo,
    home,
    providers: [{ name: "tw", prefix: "", skills: [skill({ name: "writing" })] }],
    disk: literalDisk({ [`${tw}/skills/writing/SKILL.md`]: "file", "/home/.cursor/skills/writing/SKILL.md": "file" }),
  });

  assert.deepEqual(result.errors, [
    {
      message: "Cursor would load writing twice: ~/.agents/skills/writing and ~/.cursor/skills/writing",
      fix: "rm -rf ~/.cursor/skills/writing",
    },
  ]);
});

test("undoes the command of a skill that's gone upstream before pruning its link", () => {
  const result = plan({
    repo,
    home,
    providers: [{ name: "pt", prefix: "", skills: [skill({ name: "pt", found: [], ...hooks })] }],
    disk: literalDisk({ "/home/.agents/skills/pt": { link: `${pt}/skills/pt` } }),
  });

  assert.deepEqual(result.actions, [
    { op: "undo", argv: ["node", "hooks.js", "uninstall"], cwd: pt, skill: "pt/pt" },
    { op: "unlink", path: "/home/.agents/skills/pt" },
  ]);
});

test("fails when depends-on names a skill the provider doesn't have", () => {
  const result = plan({
    repo,
    home,
    providers: [{ name: "tw", prefix: "tw-", skills: [skill({ name: "runbooks", dependsOn: ["nope"] })] }],
    disk: literalDisk({}),
  });

  assert.deepEqual(result.errors, [
    { message: "tw/runbooks depends on nope, which tw doesn't have", fix: "fix depends-on in skills--tw.yaml" },
  ]);
});
