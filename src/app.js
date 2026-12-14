import { createHash } from 'node:crypto';
import { open as openFile, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { getUiCapability, registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { readDecisions, sentDecisions } from './schema.js';

const resourceUri = 'ui://vibereview/review.html';
const uiFile = new URL('../dist/ui.html', import.meta.url);

// The embedded app's shell swaps in a newer review UI when this ID changes.
let ui = { mtime: 0 };
async function currentUi() {
  const { mtimeMs } = await stat(uiFile);
  if (mtimeMs !== ui.mtime) {
    const text = await readFile(uiFile, 'utf8');
    ui = { mtime: mtimeMs, text, build: createHash('sha256').update(text).digest('hex').slice(0, 12) };
  }
  return ui;
}

// Keep video transfers below typical message size limits. The client requests
// chunks only for the pair currently on screen.
async function mediaChunk(store, reviewId, { name, offset }) {
  if (!store.hasMedia(reviewId, name)) throw new Error('Unknown capture.');
  const file = await openFile(join(store.media, name), 'r');
  try {
    const bytes = Buffer.alloc(384 * 1024);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
    return { data: bytes.toString('base64', 0, bytesRead), done: bytesRead < bytes.length };
  } finally {
    await file.close();
  }
}

export function registerViewer(server, store, preview, createDemo) {
  registerAppResource(server, 'VibeReview', resourceUri, {}, async () => ({
    contents: [{
      uri: resourceUri, mimeType: RESOURCE_MIME_TYPE,
      text: await readFile(new URL('../dist/review.html', import.meta.url), 'utf8'),
    }],
  }));

  // Only hosts that negotiate MCP Apps need the private UI operations. T3 Code
  // renders the app for every agent, including clients that never advertise it.
  server.server.oninitialized = () => {
    const ui = getUiCapability(server.server.getClientCapabilities());
    const embedded = ui?.mimeTypes?.includes(RESOURCE_MIME_TYPE) || Boolean(process.env.T3CODE_THREAD_ID);
    registerAppTool(server, 'show_review', {
      description: 'Show the interactive review inline in this chat, then call get_results once with waitSeconds=300. Only if a target is returned, open it in the built-in preview. Never open an external browser.',
      inputSchema: { reviewId: z.union([z.uuid(), z.literal('demo')]).describe('Saved review ID, or "demo" to try a sample review.') },
      _meta: { ui: { resourceUri } },
    }, async ({ reviewId }) => {
      if (reviewId === 'demo') reviewId = (await createDemo()).reviewId;
      const data = embedded ? {
        reviewId, display: 'embedded', pending: store.summary(reviewId).pending,
        next: 'The review is in this chat. Call get_results once with waitSeconds=300. If still pending, end your turn: the review posts a message here when the user finishes.',
      } : await preview(reviewId);
      const result = { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
      if (embedded) result._meta = { session: store.openSession(reviewId) };
      return result;
    });

    if (!embedded) return;
    function appTool(name, title, readOnlyHint, input, handler) {
      registerAppTool(server, name, {
        description: title,
        annotations: { title, readOnlyHint, destructiveHint: false, openWorldHint: false },
        _meta: { ui: { resourceUri, visibility: ['app'] } },
        inputSchema: { session: z.uuid(), ...input },
      }, async ({ session, ...args }) => {
        const reviewId = store.sessionReview(session);
        if (!reviewId) throw new Error('Reopen this review to reconnect.');
        const value = await handler(reviewId, args);
        return { content: [], structuredContent: { value: value ?? null, build: (await currentUi()).build } };
      });
    }

    // Hosts can allow browsing without prompting on every capture or refresh.
    appTool('review_ui', 'Read review and captures', true, {
      request: z.union([
        z.object({ revision: z.int().nonnegative() }),
        z.object({ name: z.string().min(1), offset: z.int().nonnegative() }),
        z.object({ ui: z.int().nonnegative() }),
      ]),
    }, async (id, { request }) => {
      if (request.name) return mediaChunk(store, id, request);
      if (request.ui === undefined) return store.review(id, request.revision);
      const { text, build } = await currentUi();
      const end = request.ui + 256 * 1024;
      return { build, text: text.slice(request.ui, end), done: end >= text.length };
    });
    appTool('save_decisions', 'Save review decisions', false, sentDecisions,
      (id, input) => store.decideBatch(id, readDecisions(input, store.review(id, -1).changes.map(change => change.id))));
  };
}
