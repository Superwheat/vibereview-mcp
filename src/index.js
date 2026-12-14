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
1. Before editing, capture the original state. Capture the result at the same size, camera, UI state and timing. Use real local screenshots or short matching clips. Never invent missing evidence.
2. Cover every user-visible change. Give each independent decision its own ID and a short title. Reuse a pair for related details if useful.
3. ALWAYS point out the exact change visually inside BOTH images or videos. Supply tight highlight boxes and describe the difference. The viewer numbers and draws them. A caption alone is insufficient. Use percentages of the uncropped frame, measured from the top left. For moved elements supply both boxes. Mark the corresponding empty area for additions or removals. For video set "at" to the key moment in seconds.
4. Call create_review with the first batch, add_changes for further batches, then show_review once. Prefer the interactive MCP App inline in chat, including in T3 Code. For display "embedded", the live review is already in chat. Do not duplicate it in a preview or static HTML. Only if show_review returns a target, use the host's built-in preview. In T3 Code call preview_status then preview_open with that target, open=true and reuseExistingTab=false. Never launch an external browser or ask the user to open a link. Only the user makes decisions.
5. After showing the review, call get_results with waitSeconds=45. If still pending, the embedded app can notify this chat when the user finishes. For preview or hosts without chat messages, keep waiting with get_results. Never treat a timeout as a decision or ask the user to type "done".
6. On completion or a VibeReview notification, read all get_results pages for that reviewId. Preserve approvals and address rejected items individually within the user's request. A rejection may carry numbered marks the user placed on the before or after capture: a pin is the exact spot, an outline circles the area. They use the same percentages of the full frame, and the note may refer to them by number. Ask if a rejection is unclear. Re-present revisions with fresh evidence.`;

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
  const server = new McpServer({ name: 'vibereview', version: '0.1.0' }, { instructions });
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
  tool('get_results',
    'Read decisions, written feedback and the numbered marks (pins and outlines, in percentages of the full before or after frame) the user placed on rejected changes. Optionally wait until the review is complete or the timeout expires. Follow nextOffset until null. Pending items have no decision.',
    { reviewId, status: status.optional(), ...page, waitSeconds: z.int().min(0).max(45).default(0) },
    (input, { signal }) => store.results(input, signal), true);

  process.stdin.once('end', async () => {
    await server.close();
    if (viewer) (await viewer).http.close();
  });
  await server.connect(new StdioServerTransport());
}
