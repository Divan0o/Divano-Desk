#!/bin/zsh
set -eu
cd "${0:A:h}"
exec "$HOME/Library/Application Support/Divano Desk T3/tools/node-v26.14.0-darwin-arm64/bin/node" divano/start.mjs "$@"
