import { App } from '@modelcontextprotocol/ext-apps/app-with-deps';
import { api } from '../web/api.js';
import { encodeDecisions } from '../web/wire.js';

const app = new App({ name: 'VibeReview', version: '0.1.0' }, { availableDisplayModes: ['inline', 'fullscreen'] });
const types = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm' };

function disconnected() {
  document.getElementById('loading').textContent = 'Ask your agent to reopen the review in this app.';
}

app.ontoolresult = async ({ _meta }) => {
  if (!_meta?.session) return disconnected();
  async function call(name, input) {
    const result = await app.callServerTool({
      name, arguments: { ...input, session: _meta.session },
    });
    if (result.isError) throw new Error('Review unavailable.');
    return result.structuredContent.value;
  }
  const read = request => call('review_ui', { request });
  api.review = revision => read({ revision });
  // Hosts show these arguments in an approval prompt. Keep it short.
  api.commit = decisions => call('save_decisions', encodeDecisions(decisions));
  if (app.getHostCapabilities()?.message) {
    api.notify = async ({ reviewId, approved, rejected }) => {
      const text = `VibeReview complete. ${approved} approved, ${rejected} rejected. Read all get_results pages for review ${reviewId}.`;
      const result = await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] });
      if (result.isError) throw new Error('Message declined.');
    };
  }
  // Several cards often highlight different details in the same captures.
  const recent = new Map();
  api.attach = async (media, name) => {
    if (recent.has(name)) {
      media.src = URL.createObjectURL(recent.get(name));
      return;
    }
    const chunks = [];
    let offset = 0;
    while (true) {
      const { data, done } = await read({ name, offset });
      if (!media.isConnected) return;
      const bytes = Uint8Array.fromBase64?.(data) ?? Uint8Array.from(atob(data), c => c.charCodeAt(0));
      chunks.push(bytes);
      offset += bytes.length;
      if (done) break;
    }
    const blob = new Blob(chunks, { type: types[name.split('.').pop()] });
    if (recent.size === 2) recent.delete(recent.keys().next().value);
    recent.set(name, blob);
    media.src = URL.createObjectURL(blob);
  };
  await import('../web/review.js');
  if (app.getHostContext()?.availableDisplayModes?.includes('fullscreen')) {
    const expand = document.getElementById('expand');
    const sync = () => {
      const full = app.getHostContext().displayMode === 'fullscreen';
      document.documentElement.classList.toggle('inline', !full);
      expand.setAttribute('aria-pressed', full);
      expand.querySelector('use').setAttribute('href', 'icons.svg#' + (full ? 'minimize' : 'maximize'));
    };
    expand.onclick = () => app.requestDisplayMode({
      mode: app.getHostContext().displayMode === 'fullscreen' ? 'inline' : 'fullscreen',
    });
    app.onhostcontextchanged = sync;
    sync();
  }
};
app.connect().catch(disconnected);
