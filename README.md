# VibeReview

A local stdio MCP server for reviewing an AI agent's visual changes inline in chat as an MCP App. Each card pairs before and after screenshots or synchronized videos with numbered highlight boxes, and records swipe decisions, notes, and marked-up feedback for the agent to read back.

## Installation

VibeReview needs [Node.js](https://nodejs.org) 22.13 or newer. Add it to your agent as a local stdio MCP server that runs `npx -y vibereview-mcp`. npx downloads the package on first use and keeps it cached.

**Claude Code**

```sh
claude mcp add vibereview -- npx -y vibereview-mcp
```

**Codex**

```sh
codex mcp add vibereview -- npx -y vibereview-mcp
```

**T3 Code** keeps its own list of MCP servers for its agents. Add one named `vibereview` with the command `npx` and the arguments `-y vibereview-mcp`, then open a new chat.

**JSON-based clients** such as Cursor, Windsurf and Claude Desktop:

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

On Windows, if a client cannot start `npx`, use `"command": "cmd"` with `"args": ["/c", "npx", "-y", "vibereview-mcp"]`.

To pin a version, write `vibereview-mcp@0.1.0` instead. To run from a checkout, run `npm ci` in it and point the client at `node` with the absolute path to `src/index.js`.

## Usage

### Try the demo

Ask your agent to **show the VibeReview demo here**. It calls `show_review` with `reviewId` set to `"demo"`. The four-card sample includes a game UI and a synchronized animation. VibeReview never launches an external browser.

T3 Code and other hosts with MCP Apps display the interactive review right in the conversation. Expand it for a closer look without leaving the app. A client without MCP Apps needs a built-in preview.

### Ask your agent to create a review

Ask the agent before it starts editing, so it can capture the original state.

> Use VibeReview for the menu redesign. Capture each screen before you edit. Give me one card per independent change and highlight the exact difference on both sides. Show me the review and wait for my feedback.

### Review cards and mark up feedback

In chat, swipe through the cards and confirm the save when you finish. **Save (n)** sends a partial batch if you want to stop early. Keep the review open until it saves. Unsaved decisions live in the current widget. Very large batches may require more than one confirmation. In the preview fallback, each swipe saves immediately.

The final save returns the results to a waiting agent. If the agent is idle, VibeReview asks the chat host to send a completion message with the review ID and counts. T3 Code can ask you to confirm that message. If you decline, the decisions stay saved and **Notify agent** lets you retry. Partial saves and reopening a finished review do not send messages.

- **Approve**: swipe right across either capture, click the heart button, or press `→`.
- **Reject and mark up**: swipe left, press `←`, or start directly on a capture—tap to pin a numbered spot, or hold and draw to circle an area. A feedback panel opens under the card. While it is open, tap or click either capture to pin a numbered spot, or press and drag to circle an area (up to 20 marks per change). Each mark appears inside the note as a numbered chip; deleting a chip removes its mark, and `Ctrl+Z` (or `Cmd+Z`) removes the last mark. Type an optional note and press `Enter`, or press `Enter` with no text. `Shift+Enter` adds a line. `Esc` cancels.
- **Zoom and inspect**: scroll over either capture to zoom both views around the pointer. Double-click or double-tap to zoom in or reset. Drag to pan while zoomed. Click a numbered highlight description to focus on the changed area. Press `Esc` to reset the zoom for swiping.
- **Browse all changes**: **All changes** shows a full-width list with status counts, search, and feedback. Select any row to revisit it. The list appears automatically when you finish.

### Shortcuts

| Action | Gesture / Shortcut |
| --- | --- |
| Approve | Swipe right, heart button, or `→` |
| Reject and add feedback | Swipe left or `←` |
| Reject with a pin / outline | Tap (pin) / hold and draw (outline) on a capture |
| Submit feedback / new line | `Enter` / `Shift+Enter` |
| Remove last mark | `Ctrl+Z` / `Cmd+Z` (or delete its chip) |
| Skip for now (leave pending) | `S` |
| Undo last decision in this tab | `Z` |
| Previous / next change | `K` / `J` |
| Show or hide highlight boxes | `H` |
| Zoom in / out | `+` / `-`, scroll wheel, or double-click/double-tap |
| Expand comparison | `F` |
| Play or pause both videos | `Space` |
| Reset view / cancel / close | `Esc` |
| Keyboard shortcuts dialog | `?` |

## Agent workflow

1. Capture the same camera, viewport, state and timing before and after each change. Use real local files. The agent supplies the captures using its existing screenshot or recording tools.
2. Call `create_review` with a title and 1–100 changes. Give each change a unique ID and at least one highlight. Mark the exact area on **both** captures, including the empty location for additions or removals.
3. Use `add_changes` with the returned `reviewId` and more batches as needed. A batch with duplicate IDs or invalid input is rejected as a unit. Existing decisions are preserved, and the viewer picks up new batches automatically.
4. Call `show_review` with the `reviewId`. For `display: "embedded"` the interactive review is already in chat. Go straight to `get_results`. Only if a `target` is returned, display it immediately in the host's built-in preview. In T3 Code call `preview_status`, then `preview_open` with the returned `target`, `open: true`, and `reuseExistingTab: false`. Leave the review visible. Never launch an external browser or ask the user to open a link.
5. Call `get_results` with the `reviewId` and `waitSeconds: 45`. If the call times out, the embedded app can notify the chat on completion. For the preview fallback or hosts without chat messages, repeat the wait until `complete` is true. A timeout leaves undecided items pending.
6. On a completion message, call `get_results` for that review. Follow `nextOffset` until null. The optional `status` filter accepts `pending`, `approved` or `rejected`. Keep approved work and address each rejection within the user's request.

### Example input for `create_review`

```json
{
  "title": "Lobby redesign",
  "changes": [{
    "id": "lobby-play",
    "title": "Play button position",
    "before": "C:/captures/lobby-old.png",
    "after": "C:/captures/lobby-new.png",
    "highlights": [{
      "label": "Play moved from the footer to the middle of the menu.",
      "before": { "x": 38, "y": 82, "width": 24, "height": 10 },
      "after": { "x": 38, "y": 45, "width": 24, "height": 10 }
    }]
  }]
}
```

Box coordinates are percentages (`0–100`) of the full image or video, measured from the top left. Omit the highlight's `after` box to reuse its `before` box. Use 1 to 8 boxes for one change. Add `"at": 1.5` to a video highlight to point to a key moment in seconds. The viewer starts at the first cue and seeks when another highlight is selected.

### Media formats

Use PNG, JPEG or WebP images, or browser-playable MP4 or WebM videos. Clips play muted with a shared timeline. The shorter clip holds its last frame. Only the current pair is loaded.

### Results and marks

`get_results` returns decision counts, `complete`, `nextOffset`, and each change's `id`, `title`, `status`, and written `feedback`. A rejected change can also carry numbered `marks` placed on the `before` or `after` capture, in percentages of the full frame:

- A pinned spot returns `{ number, side, pin: { x, y } }`.
- A drawn outline returns `{ number, side, outline: { x, y, width, height }, path: [[x, y], ...] }`.
- Marks placed on a video also include `at` in seconds.

Chips in the note are stored in `feedback` as `[mark N]`, matching each mark's `number`.

## Storage and recovery

The embedded app exchanges decisions and media through the MCP host. The preview fallback uses a private loopback port on the machine running the MCP server. After the MCP process exits, use `list_reviews` and `show_review` to reopen a saved review in the app.

SQLite data and deduplicated media copies stay in `~/.vibereview` until removed. Use `VIBEREVIEW_HOME` to choose another folder or isolate projects. The server records decisions and leaves project edits to the agent.

## Development

- `npm test` rebuilds the embedded app and runs the integration tests.
- `npm run demo` prints T3 preview arguments and serves an isolated sample until Ctrl+C.

## License

MIT. See [LICENSE](LICENSE).

Icons come from Lucide ([web/LICENSE-lucide](web/LICENSE-lucide)). The demo art is described in [demo/ART.md](demo/ART.md).
