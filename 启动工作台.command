#!/bin/zsh -f
set -eu
app="$HOME/Applications/Sine.app"
[[ -d "$app" ]] || app="$HOME/Applications/Divano Desk.app"
exec /usr/bin/open "$app"
