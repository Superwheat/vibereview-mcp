#!/bin/sh
# Installs or updates VibeReview and registers it with Claude Code and Codex.
# curl -fsSL https://github.com/Superwheat/vibereview-mcp/releases/latest/download/install.sh | sh
set -eu

url="https://github.com/Superwheat/vibereview-mcp/releases/latest/download/vibereview-mcp.tgz"
dir="${VIBEREVIEW_APP:-$HOME/.vibereview/app}"

if ! command -v node >/dev/null 2>&1 ||
  ! node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)'; then
  echo "VibeReview needs Node.js 22.13 or newer: https://nodejs.org" >&2
  exit 1
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
echo "Downloading VibeReview..."
curl -fsSL "$url" -o "$tmp/vibereview-mcp.tgz"
mkdir -p "$tmp/app"
tar -xzf "$tmp/vibereview-mcp.tgz" -C "$tmp/app"
mkdir -p "$(dirname "$dir")"
rm -rf "$dir"
mv "$tmp/app" "$dir"
entry="$dir/src/index.js"
echo "Installed to $dir"

registered=""
if command -v claude >/dev/null 2>&1; then
  claude mcp remove --scope user vibereview >/dev/null 2>&1 || true
  claude mcp add --scope user vibereview -- node "$entry" >/dev/null 2>&1 && registered="Claude Code"
fi
if command -v codex >/dev/null 2>&1; then
  codex mcp remove vibereview >/dev/null 2>&1 || true
  codex mcp add vibereview -- node "$entry" >/dev/null 2>&1 && registered="${registered:+$registered and }Codex"
fi

if [ -n "$registered" ]; then
  echo "Registered with $registered. Open a new chat to use it."
fi
echo "For other MCP clients, run: node \"$entry\""
