// The MCP App shell. It owns the host connection and shows the review UI
// (scripts/frame.js) in a frame. When the server reports a newer UI build, the
// shell loads it beside the old one and swaps them at a quiet moment, so an open
// review picks up updates without the host reloading anything.
import { App } from '@modelcontextprotocol/ext-apps/app-with-deps';

/* global UI_HTML, UI_BUILD */
const app = new App({ name: 'VibeReview', version: '0.1.5' }, { availableDisplayModes: ['inline', 'fullscreen'] });
const status = document.getElementById('status');
const frames = new Set();
let session;
let frame;
let build = UI_BUILD;
let updating = false;
let capped = null;

const say = text => {
  status.textContent = text;
  status.hidden = !text;
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const full = () => app.getHostContext()?.displayMode === 'fullscreen';
// The most height the host gives the card while it is inline, when known. The
// review fits itself into it, so the card never has to scroll inside itself.
function room() {
  if (full()) return null;
  const { height, maxHeight } = app.getHostContext()?.containerDimensions ?? {};
  return height ?? maxHeight ?? capped;
}
const tell = () => {
  for (const item of frames) item.contentWindow?.postMessage({ vibeReview: 'room', height: room() }, '*');
};

function mount(html, resume) {
  const host = app.getHostContext();
  const boot = {
    resume, notify: Boolean(app.getHostCapabilities()?.message),
    fullscreen: Boolean(host?.availableDisplayModes?.includes('fullscreen')), full: full(), room: room(),
  };
  const next = document.createElement('iframe');
  next.title = 'VibeReview';
  next.allow = 'autoplay; fullscreen';
  next.srcdoc = html.replace('<head>', () =>
    `<head><script>window.vibeReview=${JSON.stringify(boot).replaceAll('<', '\\u003c')}</script>`);
  frames.add(next);
  document.body.append(next);
  return next;
}

function fit() {
  const root = document.documentElement;
  root.classList.toggle('full', full());
  if (frame && !full()) frame.style.height = (frame.contentHeight ?? 0) + 'px';
  // The card scrolls only when the review cannot be made to fit the host's
  // limit. A pixel of rounding never shows a scrollbar.
  const limit = room();
  root.classList.toggle('scroll', !full() && limit !== null && (frame?.contentHeight ?? 0) > limit + 4);
  watch();
}

// A host may keep the card shorter than it asks without saying how short. Once
// the height it gives has settled below what the card wants, that is the limit.
let watching;
function watch(before) {
  clearTimeout(watching);
  watching = setTimeout(() => {
    const given = innerHeight;
    if (full() || !frame || given <= 0 || given >= (frame.contentHeight ?? 0) - 1) return;
    if (given !== before) return watch(given);
    if (capped === given) return;
    capped = given;
    tell();
  }, 350);
}
// A card that changes width may be in a different place with different room.
let wide = innerWidth;
addEventListener('resize', () => {
  if (innerWidth === wide) return;
  wide = innerWidth;
  if (capped === null) return;
  capped = null;
  tell();
});

// Ask a frame something and wait for its answer.
function query(target, type, timeout = 3000) {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), timeout);
    target.answer = value => {
      clearTimeout(timer);
      target.answer = null;
      resolve(value);
    };
    target.contentWindow.postMessage({ vibeReview: type }, '*');
  });
}

async function handle(method, args) {
  if (method === 'call') {
    const [name, input] = args;
    const result = await app.callServerTool({ name, arguments: { ...input, session } });
    if (result.isError) throw new Error('Review unavailable.');
    const { value, build: latest } = result.structuredContent;
    if (latest && latest !== build) update();
    return value;
  }
  if (method === 'notify') {
    const result = await app.sendMessage({ role: 'user', content: [{ type: 'text', text: args[0] }] });
    if (result.isError) throw new Error('Message declined.');
    return null;
  }
  if (method === 'mode') {
    await app.requestDisplayMode({ mode: full() ? 'inline' : 'fullscreen' });
    return null;
  }
  throw new Error('Unknown request.');
}

addEventListener('message', async ({ source, data }) => {
  const from = [...frames].find(item => item.contentWindow === source);
  if (!from || !data?.vibeReview) return;
  const type = data.vibeReview;
  if (type === 'request') {
    let reply;
    try {
      reply = { id: data.id, value: await handle(data.method, data.args) };
    } catch (error) {
      reply = { id: data.id, error: error.message || 'Request failed.' };
    }
    from.contentWindow?.postMessage({ vibeReview: 'reply', ...reply }, '*');
  } else if (type === 'size') {
    from.contentHeight = data.height;
    if (from === frame) fit();
  } else if (type === 'ready') {
    from.ready?.();
  } else if (type === 'state') {
    from.answer?.(data.state);
  }
});

async function download() {
  let text = '';
  let latest;
  while (true) {
    const result = await app.callServerTool({ name: 'review_ui', arguments: { session, request: { ui: text.length } } });
    if (result.isError) throw new Error('Update unavailable.');
    const { value } = result.structuredContent;
    // A rebuild during the download starts it over.
    if (latest && value.build !== latest) return download();
    latest = value.build;
    text += value.text;
    if (value.done) return { text, latest };
  }
}

async function update() {
  if (updating) return;
  updating = true;
  try {
    const { text, latest } = await download();
    // Wait until nothing is unsaved or half done, then open the same change.
    let state;
    while (!(state = await query(frame, 'state'))?.idle) await sleep(1000);
    const next = mount(text, { id: state.id });
    next.classList.add('loading');
    const loaded = await Promise.race([new Promise(resolve => { next.ready = () => resolve(true); }), sleep(20000)]);
    if (!loaded) {
      next.remove();
      frames.delete(next);
      return;
    }
    next.classList.remove('loading');
    frame.remove();
    frames.delete(frame);
    frame = next;
    build = latest;
    fit();
  } catch {
    // Keep the current version; the next server reply tries again.
  } finally {
    updating = false;
  }
}

app.onhostcontextchanged = () => {
  fit();
  for (const item of frames) item.contentWindow?.postMessage({ vibeReview: 'mode', fullscreen: full() }, '*');
  tell();
};
app.ontoolresult = ({ _meta }) => {
  if (!_meta?.session) return say('Ask your agent to reopen the review in this app.');
  if (session) return;
  session = _meta.session;
  say('');
  frame = mount(UI_HTML);
  fit();
};
app.connect().catch(() => say('Ask your agent to reopen the review in this app.'));
