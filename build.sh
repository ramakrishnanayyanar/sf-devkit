#!/usr/bin/env bash
# Builds the store zips into dist/: Chrome/Edge and Firefox. They differ only in manifest.json.
set -euo pipefail
cd "$(dirname "$0")"
v=$(grep -m1 '"version"' extension/manifest.json | sed -E 's/.*"([0-9.]+)".*/\1/')
rm -rf dist && mkdir -p dist/tmp
for target in chrome firefox; do
  rm -rf dist/tmp/* && cp -R extension/. dist/tmp/ && cp LICENSE TRADEMARK.md dist/tmp/
  [ "$target" = firefox ] && cp firefox/manifest.json dist/tmp/manifest.json
  name=$([ "$target" = firefox ] && echo "sf-devkit-firefox-v$v" || echo "sf-devkit-v$v")
  (cd dist/tmp && zip -qr -X "../$name.zip" . -x '.*')
  echo "built dist/$name.zip"
done
rm -rf dist/tmp
