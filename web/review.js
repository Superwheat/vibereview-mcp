import { back, compare, pause, step } from './comparison.js';
import { dissolve, enter, fling, glide, hold, settle } from './motion.js';
import { draft, drawMarks, lightMark, removeMark, restoreMark, startMarking, startWith, stopMarking } from './annotate.js';
import { chipIds, dropChip, insertChip, noteText, renumber, setNote, showNote } from './note.js';
import { api } from './api.js';

const $ = id => document.getElementById(id);
const statuses = { pending: 'Pending', approved: 'Approved', rejected: 'Rejected' };
const undo = [];
const drafts = new Map();
const savedText = $('receipt').textContent;
let receipt = savedText;
let browsing = false;
let changes = [];
let current = -1;
let ready = false;
let saving = false;
let filter = 'all';

function message(text = '') {
  $('error').textContent = text;
  $('error').hidden = !text;
}

function controls() {
  $('save').hidden = !drafts.size;
  $('save').disabled = $('items').inert = saving;
  $('save').textContent = 'Save (' + drafts.size + ')';
  $('summary').textContent = browsing ? 'All changes' : drafts.size ? 'Review decisions' : 'Review complete';
  $('receipt').textContent = !drafts.size ? receipt
    : saving ? 'Saving decisions…' : 'Save your decisions to share them with your agent.';
  // Writing feedback keeps the card in place until it is sent or cancelled.
  const stay = saving || !$('feedback').hidden;
  $('all').disabled = stay || !changes.length;
  $('approve').disabled = $('reject').disabled = saving || !ready;
  $('previous').disabled = stay || current <= 0;
  $('next').disabled = stay || current === changes.length - 1;
  $('skip').disabled = stay || (current >= 0 && nextPending() === current);
  for (const button of document.querySelectorAll('.undo')) button.disabled = stay || !undo.length;
}

function nextPending() {
  for (let step = 1; step <= changes.length; step++) {
    const index = (current + step) % changes.length;
    if (changes[index].status === 'pending') return index;
  }
  return -1;
}

function updateDetails() {
  controls();
  const item = changes[current];
  const approved = changes.filter(c => c.status === 'approved').length;
  const rejected = changes.filter(c => c.status === 'rejected').length;
  $('progress').max = changes.length;
  $('progress').value = approved + rejected;
  $('count').textContent = `${approved + rejected} of ${changes.length} reviewed`;
  const showList = browsing || !item;
  $('workspace').hidden = $('all').hidden = showList;
  $('queue').hidden = !showList;
  if (showList) {
    if (document.body.classList.contains('expanded')) $('expand').click();
    $('delivery').hidden = $('queue').querySelector('.undo').hidden = Boolean(item);
    $('back').hidden = !item;
    const counts = { all: changes.length, approved, rejected, pending: changes.length - approved - rejected };
    for (const button of $('filters').children) {
      const key = button.dataset.status;
      button.textContent = `${statuses[key] ?? 'All'} ${counts[key]}`;
      button.hidden = counts[key] === 0;
    }
    if (!counts[filter]) filter = 'all';
    list();
    return;
  }
  $('number').textContent = `${current + 1} of ${changes.length}`;
  $('title').textContent = item.title;
  $('verdict').textContent = item.status === 'pending' ? '' : statuses[item.status];
  $('verdict').className = item.status;
  $('comment').hidden = !item.feedback;
  showNote($('comment'), item.feedback, item.marks);
  const finished = nextPending() === -1;
  $('skip').setAttribute('aria-label', finished ? 'Done' : 'Skip');
  $('skip').title = finished ? 'Back to summary' : 'Leave pending and move on (S)';
  $('skip').querySelector('use').setAttribute('href', 'icons.svg#' + (finished ? 'circle-check' : 'skip-forward'));
}

// from: 'deck' after a decision, or the status an undo reverses.
function display(index, from) {
  message();
  browsing = false;
  filter = 'all';
  $('search').value = '';
  current = index;
  ready = false;
  updateDetails();
  compare(changes[index], () => {
    ready = true;
    controls();
  }, error => { if (current === index) message(error.message); });
  enter(from);
  window.scrollTo(0, 0);
}

const revision = () => changes.reduce((sum, item) => sum + item.version + 1, 0);
const busy = () => saving || !$('feedback').hidden || document.querySelector('dialog[open]');

async function load(refresh = false) {
  const known = refresh ? revision() : 0;
  const review = await api.review(known);
  if (!review) return;
  if (refresh && (busy() || known !== revision())) return;
  document.title = review.title + ' · VibeReview';
  $('project').textContent = review.title;
  $('loading').hidden = true;
  let conflict;
  for (const [i, old] of changes.entries()) {
    const fresh = review.changes[i];
    if (old.version !== fresh.version) {
      undo.length = 0;
      if (drafts.delete(old.id)) conflict ??= i;
    } else if (drafts.has(old.id)) review.changes[i] = old;
  }
  changes = review.changes;
  // A newer UI build opens on the change the old one was showing.
  const resume = refresh ? -1 : changes.findIndex(item => item.id === api.resume?.id);
  if (conflict !== undefined) {
    display(conflict);
    message('This decision changed elsewhere. Review it again before saving.');
  } else if (resume >= 0) display(resume);
  else if (current === -1) display(nextPending());
  else updateDetails();
}
// The embedded shell swaps in a newer UI only when nothing would be lost.
api.state = () => ({ idle: !drafts.size && !busy(), id: changes[current]?.id ?? null });

async function notify(completion) {
  $('notify').hidden = true;
  if (completion.waiting) {
    receipt = 'Saved. Your agent is receiving the results.';
  } else if (api.notify) {
    $('receipt').textContent = 'Saved. Notifying your agent…';
    try {
      await api.notify(completion);
      receipt = 'Saved. Agent notified.';
    } catch {
      receipt = 'Saved. Notification not sent.';
      $('notify').hidden = false;
      $('notify').onclick = () => notify(completion);
    }
  }
  $('receipt').textContent = receipt;
}

// A host may ask for confirmation on each write. Keep swipes local until
// the last pending card or an explicit save, including edits and undo.
async function commit() {
  if (!drafts.size) return;
  saving = true;
  controls();
  try {
    // Apply edits to earlier votes before the final pending card, even across batches.
    const pending = item => drafts.get(item.id).status === 'pending';
    const queue = changes.filter(item => drafts.has(item.id)).sort((a, b) => pending(a) - pending(b));
    // Leave room under T3's 256 KiB message limit for the last note and RPC envelope.
    const encoder = new TextEncoder();
    while (queue.length) {
      const batch = [];
      let bytes = 0;
      while (batch.length < queue.length && bytes < 220 * 1024) {
        const { id, version, status, feedback, marks = [] } = queue[batch.length];
        const input = { id, version, status, feedback, marks };
        batch.push(input);
        bytes += encoder.encode(JSON.stringify(input)).length + 1;
      }
      const result = await api.commit(batch);
      if (!result) return await load();
      result.saved.forEach((value, i) => {
        Object.assign(queue[i], value);
        drafts.delete(value.id);
      });
      queue.splice(0, batch.length);
      if (result.completion) await notify(result.completion);
    }
    message();
  } catch {
    message('Decisions are still here. Select Save to try again.');
  } finally {
    saving = false;
    controls();
  }
}
$('save').onclick = commit;

const same = (a = [], b = []) => JSON.stringify(a) === JSON.stringify(b);

async function save(status, feedback = '', reverting = false, marks = []) {
  if (saving) return;
  saving = true;
  controls();
  const index = reverting ? undo.at(-1).index : current;
  const item = changes[index];
  const { id, version } = item;
  // The card leaves now. The next one rises in its place once the save resolves.
  if (reverting) dissolve();
  else fling(status);
  try {
    const input = { id, version, status, feedback: feedback.trim(), marks: status === 'rejected' ? marks : [] };
    const saved = await (api.commit ? input : api.decide(input));
    if (!saved) {
      await load();
      display(index);
      message('Another tab changed this decision. Check it before trying again.');
      return;
    }
    if (reverting) undo.pop();
    else undo.push({ index, status: item.status, feedback: item.feedback, marks: item.marks });
    if (api.commit) {
      const original = drafts.get(id) ?? { status: item.status, feedback: item.feedback, marks: item.marks };
      if (original.status === status && original.feedback === saved.feedback && same(original.marks, saved.marks)) drafts.delete(id);
      else {
        receipt = savedText;
        $('notify').hidden = true;
        drafts.set(id, original);
      }
    }
    const from = reverting ? item.status : 'deck';
    Object.assign(item, saved);
    display(reverting ? index : nextPending(), from);
    if (current === -1) await commit();
  } catch {
    message('Could not save your decision. Retry or ask your agent to reopen the review.');
    // Bring the card back. A rejection keeps the typed feedback.
    enter();
    if (!reverting && status === 'rejected') openFeedback(true);
  } finally {
    saving = false;
    controls();
  }
}

$('previous').onclick = () => display(current - 1);
$('next').onclick = () => display(current + 1);
$('skip').onclick = () => display(nextPending());
$('approve').onclick = () => save('approved');
// Rejecting opens a panel under the card. While it is open, a tap on either
// capture pins a spot and a press and drag circles one. Each mark gets a chip
// in the note, and deleting the chip deletes the mark. keep reopens the draft.
const touch = () => matchMedia('(pointer: coarse)').matches;
const deleted = new Map();
let lastEdit = 'text';

function hint() {
  const count = draft().length;
  $('unmark').hidden = !count;
  $('markHint').textContent = count >= 20 ? 'Marks are full.'
    : count ? (touch() ? 'Delete a chip to remove its mark.' : 'Ctrl+Z removes the last mark.')
    : `${touch() ? 'Tap' : 'Click'} a capture to pin a spot, or drag to circle it.`;
}
function onMark({ type, mark }) {
  // A rejection started from a capture shows its panel once the first mark lands.
  if (type === 'cancel' && $('feedback').hidden) return cancelFeedback();
  if (type === 'add') {
    if ($('feedback').hidden) showFeedback();
    insertChip(mark, draft().length, !touch());
    lastEdit = 'mark';
  } else if (type === 'remove') dropChip(mark.id);
  renumber(draft());
  hint();
}
// Typing can delete a chip, and text undo can bring one back.
$('reason').addEventListener('input', () => {
  lastEdit = 'text';
  const present = new Set(chipIds());
  for (const mark of [...draft()]) {
    if (!present.has(mark.id)) deleted.set(mark.id, removeMark(mark.id));
  }
  for (const id of present) {
    if (deleted.has(id)) {
      restoreMark(deleted.get(id));
      deleted.delete(id);
    }
  }
});
for (const [type, on] of [['mouseover', true], ['mouseout', false]]) {
  $('reason').addEventListener(type, event => {
    const chip = event.target.closest?.('.chip');
    if (chip) lightMark(Number(chip.dataset.mark), on);
  });
}
// Start a rejection: the card holds and the captures take marks.
function beginFeedback(keep = false) {
  pause();
  hold('rejected');
  if (keep) startMarking(undefined, onMark);
  else {
    const marks = startMarking(changes[current].marks ?? [], onMark);
    setNote(changes[current].feedback, marks);
    marks.forEach((mark, i) => { if (!chipIds().includes(mark.id)) insertChip(mark, i + 1, false); });
    deleted.clear();
  }
  lastEdit = 'text';
  hint();
}
function showFeedback() {
  glide(() => { $('feedback').hidden = false; });
  controls();
  const motion = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  $('feedback').scrollIntoView({ block: 'nearest', behavior: motion });
  if (!touch()) {
    $('reason').focus({ preventScroll: true });
    getSelection().selectAllChildren($('reason'));
    getSelection().collapseToEnd();
  }
}
function openFeedback(keep = false) {
  beginFeedback(keep);
  showFeedback();
}
// A tap or a held press on a capture starts a rejection at that spot.
startWith(() => {
  if (saving || !ready || current < 0 || !$('feedback').hidden || $('reject').disabled) return false;
  beginFeedback();
  return true;
});
function closeFeedback() {
  glide(() => { $('feedback').hidden = true; });
  controls();
}
function cancelFeedback() {
  stopMarking();
  closeFeedback();
  drawMarks(changes[current].marks ?? []);
  settle('hold');
  $('reject').focus({ preventScroll: true });
}
// Ctrl+Z takes back the last mark if placing it was the last edit, or when
// the note is not focused. Otherwise it undoes typing as usual.
function undoMark(event) {
  if (!draft().length || (lastEdit !== 'mark' && document.activeElement === $('reason'))) return;
  event.preventDefault();
  removeMark();
}
$('reject').onclick = () => openFeedback();
$('cancelFeedback').onclick = cancelFeedback;
$('unmark').onclick = () => removeMark();
// The card leaves from where it is, then the panel closes behind it.
$('sendFeedback').onclick = () => {
  if (saving) return;
  save('rejected', noteText(), false, stopMarking());
  closeFeedback();
};
$('reason').onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('sendFeedback').click();
  }
};
for (const button of document.querySelectorAll('.undo')) {
  button.onclick = () => {
    const last = undo.at(-1);
    if (last) save(last.status, last.feedback, true, last.marks);
  };
}
for (const button of document.querySelectorAll('.cancel')) {
  button.onclick = () => button.closest('dialog').close();
}

function list() {
  for (const option of $('filters').children) {
    option.setAttribute('aria-pressed', option.dataset.status === filter);
  }
  const query = $('search').value.toLowerCase().trim();
  const rows = document.createDocumentFragment();
  for (const [index, item] of changes.entries()) {
    if (filter !== 'all' && item.status !== filter) continue;
    if (query && ![item.title, item.id, item.feedback].some(value => value.toLowerCase().includes(query))) continue;
    const row = document.createElement('button');
    row.setAttribute('aria-current', index === current);
    const icon = { approved: 'check', pending: 'dashed', rejected: 'x' }[item.status];
    row.innerHTML = `<span class="index">${index + 1}</span>
      <span class="decision ${item.status}"><svg><use href="icons.svg#circle-${icon}"/></svg>${statuses[item.status]}</span>
      <svg><use href="icons.svg#chevron-right"/></svg>`;
    const text = document.createElement('span');
    text.textContent = item.title;
    if (item.feedback) {
      const feedback = document.createElement('small');
      feedback.textContent = item.feedback;
      text.append(feedback);
    }
    row.firstChild.after(text);
    row.onclick = () => display(index);
    rows.append(row);
  }
  $('items').replaceChildren(rows.childElementCount ? rows : 'No matching changes');
}
for (const value of ['all', ...Object.keys(statuses)]) {
  const button = document.createElement('button');
  button.dataset.status = value;
  button.onclick = () => {
    filter = value;
    list();
  };
  $('filters').append(button);
}
$('search').oninput = list;
$('all').onclick = () => {
  pause();
  browsing = true;
  $('search').value = '';
  filter = 'all';
  updateDetails();
  $('summary').focus({ preventScroll: true });
  $('items').querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest', container: 'nearest' });
};
$('back').onclick = () => {
  browsing = false;
  updateDetails();
  $('all').focus();
};
$('shortcuts').onclick = () => $('help').showModal();
document.addEventListener('keydown', event => {
  if (!$('feedback').hidden && !saving) {
    if (event.key === 'Escape') return cancelFeedback();
    const undoKey = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'z';
    if (undoKey) return undoMark(event);
  }
  if (event.altKey || event.metaKey || event.ctrlKey || event.repeat || busy()) return;
  if (event.target === $('seek') && event.key.startsWith('Arrow')) return;
  const key = event.key.toLowerCase();
  if (key === 'n' && !browsing && current >= 0) {
    event.preventDefault();
    return step(event.shiftKey ? -1 : 1);
  }
  if (browsing && key === 'escape') return $('back').click();
  if (browsing || event.target === $('search')) return;
  if (key === 'z') return document.querySelector('.undo').click();
  if (key === '?') return $('shortcuts').click();
  if (current < 0) return;
  // Esc only ever goes back: to the opening view, then out of the expanded comparison.
  if (key === 'escape') {
    if (!back() && document.body.classList.contains('expanded')) $('expand').click();
    return event.preventDefault();
  }
  const action = {
    arrowright: 'approve', arrowleft: 'reject', s: 'skip', k: 'previous', j: 'next',
    h: 'highlights', f: 'expand', '+': 'plus', '=': 'plus', '-': 'minus',
    ' ': $('player').hidden ? null : 'play',
  }[key];
  if (action) {
    event.preventDefault();
    $(action).click();
  }
});
async function refresh() {
  try {
    if (!document.hidden && !busy()) await load(true);
  } catch {
    message('Disconnected. Ask your agent to reopen this review.');
    return;
  }
  setTimeout(refresh, 2500);
}
load().then(() => {
  api.ready?.();
  setTimeout(refresh, 2500);
}).catch(() => {
  $('loading').hidden = true;
  message('Cannot load this review. Ask your agent to reopen it.');
});
