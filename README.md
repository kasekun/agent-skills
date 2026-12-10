# agent-skills

Installs agent skills from several upstream repos into `~/.agents/skills` (and wherever else a skill needs to be), from one allow-list per repo.

```
providers/<name>/        git submodules, pinned
skills--<name>.yaml      what to install from each provider (you edit these)
skills.lock.json         the sibling skills each skill loads (generated, commit it). Not a list of what's installed.
scripts/skills.mjs       the tool
scripts/add-provider.sh  adds a provider submodule, then syncs
```

Needs `git` and Node.js 20.12 or newer.

## Set up on a new machine

```sh
git clone --recurse-submodules <this repo's URL>
cd agent-skills
npm install
npm run skills                 # dry run: check the plan and any problems
npm run skills -- --apply      # make the changes in ~
```

`--recurse-submodules` matters: the providers are pinned git submodules, and without it `providers/` is empty and the plan has nothing to link. If you cloned without it, run `git submodule update --init --recursive`.

Skills that aren't listed in any allow-list here (for example, skills installed with `npx skills` from `docs.stripe.com`) aren't in this repo, so a fresh clone won't bring them. Reinstall them separately.

## Use

```sh
npm install
npm run skills                 # sync allow-lists, check everything, show the plan
npm run skills -- --apply      # make the changes in ~
npm run skills -- update       # git submodule update --remote, show new commits, then sync
npm run skills -- update mp-skills   # the same, for one provider
```

Nothing in `~` changes without `--apply`. The allow-lists and lock file are always brought up to date, since they're in git and you review them with `git diff`.

Add a provider with `npm run add-provider -- <git-url> [name]`. It runs `git submodule add` into `providers/<name>` (the name defaults to the last part of the URL), then `npm run skills`, which writes `skills--<name>.yaml` with every skill switched off.

`update` moves the submodules to the latest upstream commits, so run it on one machine, commit the new pins, and pull them everywhere else.

Installed skills are the ones with `install: true` in an allow-list, and the symlinks the tool creates in `~`. The lock file doesn't record them.

The ponytail skill's `run` step writes hooks into `~/.cursor/hooks.json` with `node`, so Cursor needs `node` on its PATH. Start a new Cursor chat after it runs.

## Allow-lists

```yaml
prefix: tw-                       # installed as ~/.agents/skills/tw-<name>
skills:
  technical-writing:
    path: plugins/technical-writer/skills/technical-writing
    install: true
  writing-runbooks:
    path: plugins/technical-writer/skills/writing-runbooks
    install: true
    depends-on: [technical-writing]
```

Each skill is a map with these keys. Writing just `true` or `false` also works; the next run expands it.

| Key | Meaning |
| --- | --- |
| `path` | The skill's folder in the provider. Filled in for you, and updated when upstream moves the skill. Set it yourself to choose a different folder, including one discovery skips. |
| `install` | `true` to install. Defaults to `false`. |
| `depends-on` | Skills from the same provider that must also be installed, by their own (unprefixed) names. |
| `links` | Instead of `path`, for a skill that installs more than one folder or file: `{from, to}` pairs. `from` is relative to the provider and may end in a `*` glob, in which case `to` is a folder ending in `/`. |
| `run` | A command run in the provider's folder after the skill is first linked, like `[node, scripts/cursor-hooks.js, install]`. |
| `undo` | The command run before the skill is unlinked. |

Discovery finds every folder with a `SKILL.md`, skipping dot-folders and `node_modules`. A skill found in more than one folder gets no `path`, so you choose with `path` or `links`. A `path` you set is kept as long as it still holds a `SKILL.md`. Once it doesn't, it follows the skill to its new folder if discovery finds exactly one, and the move is reported.

New upstream skills are added switched off, with `depends-on` filled in from lines that tell the agent to load a sibling skill ("call the Skill tool with", "REQUIRED BACKGROUND", "load `x`"). Check those before switching the skill on. When an existing skill starts loading a new sibling, it's reported once, not written.

## What `--apply` will and won't do

- It checks every provider before changing anything. It stops if:
  - a skill depends on one that's off;
  - two skills would install to the same place;
  - Cursor would load the same name from both `~/.cursor/skills` and `~/.agents/skills`;
  - a target is already taken by something this repo didn't create.

  Each problem comes with the command that fixes it.
- It only replaces or removes symlinks that point into `providers/`. Links to skills you switched off or that were removed upstream are pruned.
- A skill's first link records whether its `run` command has happened. It's made only after the command succeeds, so a failed command is tried again on the next run. Switching a skill off runs `undo` before the link is removed. Pass `--rerun` to run every installed skill's command again.

## Develop

```sh
npm test
npm run typecheck
```
