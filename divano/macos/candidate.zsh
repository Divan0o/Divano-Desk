#!/bin/zsh -f
# One developer-initiated build and isolated rehearsal. Never activates the release.
set -euo pipefail
umask 077
cd "${0:A:h}/../.."
home="$HOME/Library/Application Support/Divano Desk T3"
current="$HOME/Applications/Sine.app"
[[ -d "$current" ]] || current="$HOME/Applications/Divano Desk.app"
out="${1:-}"
mode="${2:-}"
if [[ $# -gt 2 || ( -n "$mode" && "$mode" != "--compatibility" ) ]]; then
  print -u2 '用法：candidate.zsh <新的绝对输出目录> [--compatibility]'
  exit 1
fi
if [[ "$PWD" == "$HOME/Documents/ChatGPT/Divano-Desk" || "$out" != /* || -e "$out" || -L "$out" || ! -x "$home/tools/node-v26.14.0-darwin-arm64/bin/node" || ! -d apps/sine/node_modules/esbuild || ! -d apps/sine/node_modules/@modelcontextprotocol/sdk ]]; then
  print -u2 '请在安装好固定 Node 与 apps/sine 极简依赖的独立工作副本内运行，参数为新的绝对输出目录。'
  exit 1
fi
if [[ "$mode" == "--compatibility" ]]; then
  if [[ ! -x node_modules/.bin/vp ]]; then
    print -u2 '兼容模式需要先安装根工作区依赖（node_modules/.bin/vp）。'
    exit 1
  fi
  export PATH="$home/tools/node-v26.14.0-darwin-arm64/bin:$home/tools/node_modules/.bin:$PWD/node_modules/.bin:$PATH"
else
  export PATH="$home/tools/node-v26.14.0-darwin-arm64/bin:$PATH"
fi
export T3CODE_TELEMETRY_ENABLED=false T3CODE_WEB_SOURCEMAP=false ASTRO_TELEMETRY_DISABLED=1
export NODE_DISABLE_COMPILE_CACHE=1
unset PUBLIC TEAM TEAM_PROJECT REGRESSION
mkdir "$out"
export DIVANO_EVIDENCE_DIR="$out/验收"
mkdir "$DIVANO_EVIDENCE_DIR"
function runDeskCheck() {
  local item="$1"
  shift
  print "运行 $item"
  if ! "$@" > "$DIVANO_EVIDENCE_DIR/$item.log" 2>&1; then
    print -u2 "检查未通过，请查看 $DIVANO_EVIDENCE_DIR/$item.log"
    exit 1
  fi
}
function buildDeskServer() { (cd apps/server && vp pack) }
function buildDeskClient() { (cd apps/web && NODE_OPTIONS=--max-old-space-size=7200 vp build) }
runDeskCheck 规则 node --test divano/team.test.mjs divano/native-*.test.mjs
if [[ "$mode" == "--compatibility" ]]; then
  runDeskCheck 本机服务 buildDeskServer
  runDeskCheck 兼容资源 buildDeskClient
  runDeskCheck 临时工作区 env FIXTURE=yes TEAM=yes node divano/verify.mjs
  runDeskCheck 共用项目 env FIXTURE=yes TEAM=yes TEAM_PROJECT=yes node divano/verify.mjs
  runDeskCheck 单助手 env FIXTURE=yes REGRESSION=yes node divano/verify.mjs
fi
runDeskCheck 打包与接入 ./divano/macos/package.zsh "$out/Sine.app"
runDeskCheck 独立服务 node divano/verify-service.mjs "$out/Sine.app"
runDeskCheck 原生会话 node divano/verify-native.mjs "$out/Sine.app"
runDeskCheck 原生签名 node divano/verify-signed-native.mjs "$out/Sine.app"
runDeskCheck 回退演练 node divano/verify-activation.mjs "$current" "$out/Sine.app" "$home/版本备份"
print "已通过隔离验收。候选版位于 $out/Sine.app，正式应用未替换。"
