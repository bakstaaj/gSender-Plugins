#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
version="$(node -p "require('./package.json').version")"
archive="max-depth-limiter-v${version}.zip"
rm -f -- "$archive" "${archive}.sha256"
zip -r "$archive" gsender-plugin.json README.md ui
sha256sum "$archive" > "${archive}.sha256"
printf 'Created %s\n' "$archive"
