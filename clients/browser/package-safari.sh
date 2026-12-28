#!/bin/sh
# Makes the Mac, iPhone and iPad app that carries the extension in Safari. Needs a Mac with Xcode 26.
# Run `npm run build` first. The Xcode project goes to dist/safari.
set -eu
cd "$(dirname "$0")"
brand() { node -p "require('./brand/brand.json').$1"; }

xcrun safari-web-extension-packager dist/extension \
  --project-location dist/safari --app-name "$(brand name)" --bundle-identifier "$(brand safariBundleId)" \
  --swift --copy-resources --no-open --no-prompt --force
