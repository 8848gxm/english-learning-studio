#!/bin/sh
set -eu

project_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$project_root"
if [ -n "$(git status --porcelain)" ]; then
  printf 'Commit or discard project changes before packaging so the archive revision is traceable.\n' >&2
  exit 1
fi
./scripts/studio build

release_dir="$project_root/release"
mkdir -p "$release_dir"
version=$(./scripts/studio exec node -p "require('./package.json').version")
revision=$(git rev-parse --short HEAD)
timestamp=$(date '+%Y%m%d-%H%M%S')
archive="$release_dir/english-learning-studio-v${version}-${revision}-${timestamp}.zip"
temporary_archive="${archive}.tmp"
trap 'rm -f "$temporary_archive"' EXIT HUP INT TERM

(cd "$project_root/dist" && zip -q -r "$temporary_archive" .)
unzip -tq "$temporary_archive" >/dev/null
mv "$temporary_archive" "$archive"
trap - EXIT HUP INT TERM
shasum -a 256 "$archive"
printf 'Static web package: %s\n' "$archive"
