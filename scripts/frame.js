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
  }
});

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
new ResizeObserver(() => post('size', { height: document.body.scrollHeight }))
  .observe(document.body);
