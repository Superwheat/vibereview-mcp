#!/usr/bin/env node
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { registerViewer } from './app.js';
import { changes, status, title } from './schema.js';
import { Store } from './store.js';
import { startViewer } from './viewer.js';

const instructions = `Use VibeReview to show the user visual changes one by one.
1. Before editing, capture the original state. Capture the result at the same size, camera, UI state and timing. Use real local screenshots or short matching clips; record clips as VP8 WebM or H.264 MP4, which play on every machine. Never invent missing evidence.
2. Cover every user-visible change. Give each independent decision its own ID and a short title. Reuse a pair for related details if useful.
3. ALWAYS point out the exact change visually inside BOTH images or videos. Supply tight highlight boxes and describe the difference. The viewer numbers and draws them. A caption alone is insufficient. Use percentages of the uncropped frame, measured from the top left. For moved elements supply both boxes. Mark the corresponding empty area for additions or removals. For video set "at" to the key moment in seconds.
4. Call create_review with the first batch, add_changes for further batches, then show_review once. Prefer the interactive MCP App inline in chat, including in T3 Code. For display "embedded", the live review is already in chat. Do not duplicate it in a preview or static HTML. Only if show_review returns a target, use the host's built-in preview. In T3 Code call preview_status then preview_open with that target, open=true and reuseExistingTab=false. Never launch an external browser or ask the user to open a link. Only the user makes decisions.
5. After showing the review, call get_results once with waitSeconds=300 (the server shortens it for clients that need it). Until the user finishes it returns only counts. For display "embedded", if still pending, end your turn: the review posts a message in this chat when the user finishes. Only for a preview target, keep calling get_results with waitSeconds=300 until complete. Never treat a timeout as a decision or ask the user to type "done".
6. On completion or a VibeReview notification, read get_results for that reviewId, following nextOffset until null. Preserve approvals and address rejected items individually within the user's request. A rejection may carry numbered marks the user placed on the before or after capture: a pin is the exact spot, an outline gives the box around the circled area. They use the same percentages of the full frame, and the note may refer to them by number. Ask if a rejection is unclear. Re-present revisions with fresh evidence.`;

const home = process.env.VIBEREVIEW_HOME || resolve(homedir(), '.vibereview');
const demo = process.argv[2] === '--demo';
const store = new Store(demo ? resolve(home, 'demo') : home);
let viewer;

async function preview(reviewId) {
  viewer ??= startViewer(store);
  return (await viewer).show(reviewId);
}

async function createDemo() {
  const { default: sample } = await import('../demo/review.json', { with: { type: 'json' } });
  const local = path => fileURLToPath(new URL('../demo/' + path, import.meta.url));
  const items = sample.changes.map(c => ({ ...c, before: local(c.before), after: local(c.after) }));
  return store.add({ title: sample.title + ' (demo)', changes: changes.parse(items) });
}

if (demo) {
  const review = await createDemo();
  const { target } = await preview(review.reviewId);
  console.log(`T3 preview_open ${JSON.stringify({ target, open: true, reuseExistingTab: false })}\nPress Ctrl+C to stop.`);
} else {
  const server = new McpServer({ name: 'vibereview', version: '0.1.4' }, { instructions });
  const reviewId = z.uuid();
  const page = {
    offset: z.int().nonnegative().default(0),
    limit: z.int().min(1).max(100).default(25),
  };
  function tool(name, description, inputSchema, handler, readOnlyHint = false) {
    server.registerTool(name, {
      description, inputSchema,
      annotations: { readOnlyHint, destructiveHint: false, openWorldHint: false },
    }, async (input, context) => {
      const data = await handler(input, context);
      return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
    });
  }

  tool('create_review',
    'Start a review with 1–100 independent changes. For each, visually point out the difference ON both real captures with tight highlight boxes in percentages. Then add_changes or show_review.',
    { title, changes }, input => store.add(input));
  tool('add_changes',
    'Append another batch of 1–100 changes with unique IDs. Mark the change visually on both captures. Existing decisions are preserved.',
    { reviewId, changes }, input => store.add(input));
  registerViewer(server, store, preview, createDemo);
  tool('list_reviews',
    'Find saved reviews and decision counts, newest first. Use the reviewId to resume.',
    page, ({ limit, offset }) => ({ reviews: store.list(limit, offset) }), true);
  // Claude Code waits for slow tools. Codex gives up after 60 seconds by default,
  // and other clients may too.
  const longestWait = () => server.server.getClientVersion()?.name === 'claude-code' ? 300 : 50;
  tool('get_results',
    'Read decisions, feedback and numbered marks (pins and outline boxes, in percentages of the full before or after frame) for a review. With waitSeconds, wait for the user to finish; until then only counts are returned. Follow nextOffset until null.',
    {
      reviewId, status: status.optional(), ...page, limit: z.int().min(1).max(100).default(100),
      waitSeconds: z.int().min(0).max(300).default(0),
    },
    (input, { signal }) => store.results({ ...input, waitSeconds: Math.min(input.waitSeconds, longestWait()) }, signal), true);

  process.stdin.once('end', async () => {
    await server.close();
    if (viewer) (await viewer).http.close();
  });
  await server.connect(new StdioServerTransport());
}
