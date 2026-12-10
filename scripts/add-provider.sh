#!/usr/bin/env bash
# Adds a skills provider as a git submodule at providers/<name>, then runs
# `npm run skills` to write its skills--<name>.yaml (every skill switched off).
#
# usage: npm run add-provider -- <git-url> [name]
#   name defaults to the last path segment of the URL, without .git
#   e.g. https://github.com/anthropics/skills -> providers/skills
set -euo pipefail

if [ $# -lt 1 ] || [ $# -gt 2 ]; then
  echo "usage: npm run add-provider -- <git-url> [name]" >&2
  exit 2
fi

url="$1"
name="${2:-}"
if [ -z "$name" ]; then
  name="${url%/}"
  name="${name##*/}"
  name="${name##*:}"
  name="${name%.git}"
fi

if [[ ! "$name" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "provider name '$name' has characters other than letters, digits, . _ -; pass one as the second argument" >&2
  exit 2
fi

cd "$(dirname "$0")/.."

if [ -e "providers/$name" ]; then
  echo "providers/$name already exists; pick another name or remove it first" >&2
  exit 1
fi

git submodule add "$url" "providers/$name"
echo
echo "added providers/$name; syncing allow-lists"
npm run skills
