# VibeReview

Swipe through an AI agent's visual changes inline in chat: before/after screenshots or synced videos, numbered highlights, and marked-up feedback the agent reads back.

![VibeReview demo showing a before/after review card, swiping right to approve, and drawing an outline with a rejection note](docs/demo.webp)

## Install

Requires [Node.js](https://nodejs.org) 22.13 or newer and Git.

```sh
git clone https://github.com/Superwheat/vibereview-mcp
cd vibereview-mcp
npm ci
```

Then, from that folder, register it with your agent:

```sh
# Claude Code
claude mcp add --scope user vibereview -- node "$PWD/src/index.js"

# Codex
codex mcp add vibereview -- node "$PWD/src/index.js"
```

Or add it to any JSON MCP client (Cursor, Windsurf, Claude Desktop) with the full path to the clone:

```json
{
  "mcpServers": {
    "vibereview": {
      "command": "node",
      "args": ["/path/to/vibereview-mcp/src/index.js"]
    }
  }
}
```

Open a new chat afterwards. To update, run `git pull` and `npm ci` in the folder.

<details>
<summary>T3 Code and storage</summary>

- **T3 Code**: add an MCP server named `vibereview` with the command `node` and the full path to `src/index.js` as its argument, then open a new chat.
- **Storage**: reviews are saved in `~/.vibereview` (set `VIBEREVIEW_HOME` to override). Your agent gets the tool workflow from the MCP server itself.

</details>

## Use

Ask your agent before it edits so it captures the original state:

> Use VibeReview for the menu redesign. Capture each screen before you edit, give me one card per change with highlights, and wait for my feedback.

Or ask it to **show the VibeReview demo** to try the four-card sample.

| Gesture | Action |
| --- | --- |
| Swipe right / `→` | Approve |
| Swipe left / `←` | Reject |
| Tap capture | Drop a numbered pin |
| Hold and draw | Circle an area |
| `?` | All shortcuts |

## License

MIT ([LICENSE](LICENSE)). Icons from Lucide ([web/LICENSE-lucide](web/LICENSE-lucide)).
