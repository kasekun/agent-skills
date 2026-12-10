#!/usr/bin/env node
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "./lib/cli.mjs";

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
process.exitCode = main(process.argv.slice(2), { repo, home: os.homedir(), out: (line) => console.log(line) });
