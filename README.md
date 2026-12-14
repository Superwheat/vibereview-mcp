# VibeReview

Swipe through an AI agent's visual changes inline in chat: before/after screenshots or synced videos, numbered highlights, and marked-up feedback the agent reads back.

![VibeReview demo showing a before/after review card, swiping right to approve, and drawing an outline with a rejection note](docs/demo.webp)

## Install

Needs [Node.js](https://nodejs.org) 22.13 or newer. One line installs it and registers it with Claude Code and Codex:

```sh
# macOS / Linux
curl -fsSL https://github.com/Superwheat/vibereview-mcp/releases/latest/download/install.sh | sh
```

```powershell
# Windows (PowerShell)
irm https://github.com/Superwheat/vibereview-mcp/releases/latest/download/install.ps1 | iex
```

Open a new chat afterwards. Run the same line again to update.

<details>
<summary>Other clients, T3 Code, and storage</summary>

- **Other MCP clients** (Cursor, Windsurf, Claude Desktop, T3 Code): add a stdio server named `vibereview` with the command `node` and the path the installer prints, `~/.vibereview/app/src/index.js`, written out in full:

  ```json
  { "mcpServers": { "vibereview": { "command": "node", "args": ["/Users/you/.vibereview/app/src/index.js"] } } }
  ```

- **From source**: `git clone` this repo, run `npm ci`, and point your client at `node` with the full path to `src/index.js`.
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
