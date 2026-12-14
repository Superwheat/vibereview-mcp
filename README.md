# VibeReview

Swipe through an AI agent's visual changes inline in chat: before/after screenshots or synced videos, numbered highlights, and marked-up feedback the agent reads back.

![VibeReview demo showing a before/after review card, swiping right to approve, and drawing an outline with a rejection note](docs/demo.webp)

## Install

Requires Node.js 22.13 or newer.

```sh
# Claude Code
claude mcp add vibereview -- npx -y vibereview-mcp

# Codex
codex mcp add vibereview -- npx -y vibereview-mcp
```

Or add to any JSON MCP client (Cursor, Windsurf, Claude Desktop):

```json
{
  "mcpServers": {
    "vibereview": {
      "command": "npx",
      "args": ["-y", "vibereview-mcp"]
    }
  }
}
```

<details>
<summary>T3 Code, Windows, and storage</summary>

- **T3 Code**: add an MCP server named `vibereview` with command `npx` and args `-y vibereview-mcp`, then open a new chat.
- **Windows**: if a client cannot start `npx`, use `"command": "cmd"` and `"args": ["/c", "npx", "-y", "vibereview-mcp"]`.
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
