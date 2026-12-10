import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { tilde } from "./plan.mjs";

/** @type {import("./plan.mjs").Disk} */
export const realDisk = {
  stat(p) {
    try {
      const s = fs.lstatSync(p);
      if (s.isSymbolicLink()) return { kind: "link", target: fs.readlinkSync(p) };
      return { kind: s.isDirectory() ? "dir" : "file" };
    } catch {
      return { kind: "missing" };
    }
  },
  list(dir) {
    try {
      return fs.readdirSync(dir).sort();
    } catch {
      return [];
    }
  },
};

/**
 * Carries out a plan's actions in order, stopping at the first command that fails.
 * Commands run in their provider's folder with HOME set to `home`.
 *
 * @param {import("./plan.mjs").Action[]} actions
 * @param {{ home: string, out: (line: string) => void }} ctx
 * @returns {{ done: number, failed?: string }}
 */
export function apply(actions, { home, out }) {
  let done = 0;
  for (const action of actions) {
    if (action.op === "unlink") {
      try {
        fs.unlinkSync(action.path);
      } catch (e) {
        return { done, failed: `couldn't remove ${tilde(action.path, home)}: ${errorCode(e)}` };
      }
    } else if (action.op === "link") {
      try {
        fs.mkdirSync(path.dirname(action.to), { recursive: true });
        fs.rmSync(action.to, { force: true });
        fs.symlinkSync(action.from, action.to);
      } catch (e) {
        return { done, failed: `${action.skill}: couldn't link ${tilde(action.to, home)}: ${errorCode(e)}` };
      }
    } else {
      const [cmd, ...args] = action.argv;
      const result = spawnSync(cmd === "node" ? process.execPath : cmd, args, {
        cwd: action.cwd,
        env: { ...process.env, HOME: home },
        encoding: "utf8",
      });
      for (const line of `${result.stdout ?? ""}${result.stderr ?? ""}`.trimEnd().split("\n")) {
        if (line) out(`          ${line}`);
      }
      if (result.status !== 0) {
        return { done, failed: `${action.skill}: \`${action.argv.join(" ")}\` ${result.error?.message ?? `exited ${result.status}`}` };
      }
    }
    done++;
  }
  return { done };
}

/** @param {unknown} e */
function errorCode(e) {
  return e instanceof Error ? ("code" in e && typeof e.code === "string" ? e.code : e.message) : String(e);
}
