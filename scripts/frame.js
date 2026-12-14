// The review UI of the MCP App. It runs in a frame inside the shell
// (scripts/embedded.js), which owns the host connection, so the shell can swap it
// for a newer version while the review stays open.
import { api } from '../web/api.js';
import { encodeDecisions } from '../web/wire.js';

const boot = window.vibeReview ?? {};
const types = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm' };
const replies = new Map();
let nextId = 0;

const post = (type, data) => parent.postMessage({ vibeReview: type, ...data }, '*');
function ask(method, ...args) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    replies.set(id, { resolve, reject });
    post('request', { id, method, args });
  });
}

const expand = document.getElementById('expand');
function setMode(full) {
  document.documentElement.classList.toggle('inline', !full);
  expand.setAttribute('aria-pressed', full);
  expand.querySelector('use').setAttribute('href', '#vr-icon-' + (full ? 'minimize' : 'maximize'));
}

addEventListener('message', ({ source, data }) => {
  if (source !== parent || !data?.vibeReview) return;
  if (data.vibeReview === 'reply') {
    const reply = replies.get(data.id);
    replies.delete(data.id);
    if (data.error) reply?.reject(new Error(data.error));
    else reply?.resolve(data.value);
  } else if (data.vibeReview === 'state') {
    post('state', { state: api.state?.() ?? { idle: false } });
  } else if (data.vibeReview === 'mode') {
    setMode(data.fullscreen);
    settle();
  } else if (data.vibeReview === 'room') {
    room = data.height;
    settle();
  }
});

// The height the host gives the card while it is inline, when it has a limit.
// The captures take what the rest of the card leaves of it, so the whole review
// stays in view and the card never scrolls inside itself. When that leaves them
// too little, stacked captures go side by side, then the hint line goes.
let room = boot.room ?? null;
const least = 120;
function settle(pass = 0) {
  const root = document.documentElement;
  const panes = [...document.querySelectorAll('#pair .viewport')];
  const tall = panes[0]?.offsetHeight;
  if (!room || !tall || !root.classList.contains('inline')) {
    root.classList.remove('snug', 'cramped');
    return root.style.removeProperty('--fit');
  }
  const rows = new Set(panes.map(pane => Math.round(pane.getBoundingClientRect().top))).size;
  const rest = document.body.scrollHeight - rows * tall;
  const each = Math.floor((room - rest) / rows);
  // Each step is undone only with room to spare, so the layout never flickers.
  const change = (name, on) => {
    if (pass > 3 || root.classList.contains(name) === on) return false;
    root.classList.toggle(name, on);
    settle(pass + 1);
    return true;
  };
  const snug = root.classList.contains('snug');
  const cramped = root.classList.contains('cramped');
  if (rows > 1 && each < 150 && change('snug', true)) return;
  if (rows === 1 && each < least && !cramped && change('cramped', true)) return;
  if (cramped && each >= least + 60 && change('cramped', false)) return;
  if (snug && !cramped && (room - rest - 48) / 2 >= 170 && change('snug', false)) return;
  root.style.setProperty('--fit', Math.max(least, each) + 'px');
}

const call = (name, input) => ask('call', name, input);
const read = request => call('review_ui', { request });
api.resume = boot.resume;
api.review = revision => read({ revision });
// Hosts show these arguments in an approval prompt. Keep it short.
api.commit = decisions => call('save_decisions', encodeDecisions(decisions));
if (boot.notify) {
  api.notify = ({ reviewId, approved, rejected }) => ask('notify',
    `VibeReview complete. ${approved} approved, ${rejected} rejected. Read all get_results pages for review ${reviewId}.`);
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
api.ready = () => post('ready');

await import('../web/review.js');
if (boot.fullscreen) {
  expand.onclick = () => ask('mode');
  setMode(boot.full);
}
// The shell sizes this frame to its content while the app is inline. The body
// is measured, not the document: a document is never shorter than its frame,
// so the card could grow for a tall change but not shrink again after it.
new ResizeObserver(() => {
  settle();
  post('size', { height: document.body.scrollHeight });
}).observe(document.body);
