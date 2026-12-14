// Marks for a rejection: a tap pins a spot, a press and drag circles an area.
// Points are percentages of the full capture, so they follow zoom and pan and
// show in every view of that capture.
const pair = document.getElementById('pair');
const sides = ['before', 'after'];
const sideOf = frame => sides[[...pair.children].indexOf(frame.closest('figure'))];
// The viewer sets now() while a video plays, so a mark records its moment.
export const timing = { now: null };
const svg = 'http://www.w3.org/2000/svg';
let marking = false;
let marks = [];
let shown = [];
let stroke;
let ids = 0;
let changed = () => {};

const round = value => Math.round(value * 10) / 10;
const path = points => 'M' + points.map(point => point.join(' ')).join('L');

function draw(frame, { id, points }, number) {
  if (points.length > 1) {
    const ink = document.createElementNS(svg, 'svg');
    ink.setAttribute('class', 'note ink');
    ink.setAttribute('viewBox', '0 0 100 100');
    ink.setAttribute('preserveAspectRatio', 'none');
    ink.setAttribute('aria-hidden', 'true');
    if (id) ink.dataset.mark = id;
    const line = document.createElementNS(svg, 'path');
    line.setAttribute('d', path(points));
    ink.append(line);
    frame.append(ink);
  }
  const pin = document.createElement('span');
  pin.className = 'note pin';
  pin.textContent = number;
  pin.setAttribute('aria-hidden', 'true');
  if (id) pin.dataset.mark = id;
  pin.style.left = points[0][0] + '%';
  pin.style.top = points[0][1] + '%';
  frame.append(pin);
}

// Show a set of marks: saved ones for a rejected change, or the draft.
export function drawMarks(list = marks) {
  shown = list;
  for (const note of pair.querySelectorAll('.note')) note.remove();
  for (const frame of pair.querySelectorAll('.frame')) {
    const side = sideOf(frame);
    list.forEach((mark, i) => { if (mark.side === side) draw(frame, mark, i + 1); });
  }
}
// Draw them again after the viewer rebuilds its views.
export const redrawMarks = () => drawMarks(shown);

// Start marking. Without a list, the previous draft continues. Each draft
// mark gets an id so the note can follow it through renumbering.
export function startMarking(list, onchange) {
  if (list) marks = list.map(mark => ({ ...structuredClone(mark), id: ++ids }));
  changed = onchange;
  marking = true;
  drawMarks();
  return marks;
}

export function stopMarking() {
  marking = false;
  stroke?.ink?.remove();
  stroke = null;
  return marks.map(({ id, ...mark }) => mark);
}

export const draft = () => marks;

// Remove a mark, the newest by default. Returns it with its place for restore().
export function removeMark(id = marks.at(-1)?.id) {
  const index = marks.findIndex(mark => mark.id === id);
  if (index < 0) return;
  const [mark] = marks.splice(index, 1);
  drawMarks();
  changed({ type: 'remove', mark });
  return { mark, index };
}

export function restoreMark({ mark, index }) {
  marks.splice(Math.min(index, marks.length), 0, mark);
  drawMarks();
  changed({ type: 'restore', mark });
}

// Light a mark while its chip in the note is hovered or focused.
export function lightMark(id, on) {
  for (const element of pair.querySelectorAll(`.note[data-mark="${id}"]`)) element.classList.toggle('lit', on);
}

// The view of a capture under the pointer, if any.
function locate(event) {
  for (const frame of pair.querySelectorAll('.frame')) {
    const rect = frame.getBoundingClientRect();
    if (!rect.width) continue;
    const view = frame.parentElement.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    if (x >= Math.max(view.left, rect.left) && x <= Math.min(view.right, rect.right) &&
        y >= Math.max(view.top, rect.top) && y <= Math.min(view.bottom, rect.bottom)) return frame;
  }
  return null;
}

function point(event, frame = stroke.frame) {
  const rect = frame.getBoundingClientRect();
  const clamp = value => Math.min(100, Math.max(0, round(value)));
  return [clamp((event.clientX - rect.left) / rect.width * 100), clamp((event.clientY - rect.top) / rect.height * 100)];
}

// Points are in percent of the whole capture. A zoomed-in view shows a small
// part of it, so distances that are fine at 100% shrink with the view and a
// small circle stays round. Marks are saved to a tenth of a percent.
const fine = (frame, distance) => Math.max(.2, distance * frame.parentElement.clientWidth / frame.offsetWidth);

// Drop points that sit within a small tolerance of the line through their
// neighbors (Douglas–Peucker). A drawn circle keeps its shape in far fewer points.
function simplify(points, tolerance = .8) {
  if (points.length < 3) return points;
  const [ax, ay] = points[0];
  const [bx, by] = points.at(-1);
  const length = Math.hypot(bx - ax, by - ay);
  let far = 0;
  let index = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const distance = length ? Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / length : Math.hypot(x - ax, y - ay);
    if (distance > far) [far, index] = [distance, i];
  }
  if (far <= tolerance) return [points[0], points.at(-1)];
  return [...simplify(points.slice(0, index + 1), tolerance).slice(0, -1), ...simplify(points.slice(index), tolerance)];
}

function commit(frame, points) {
  const mark = { id: ++ids, side: sideOf(frame), points, ...(timing.now ? { at: round(timing.now()) } : {}) };
  marks.push(mark);
  drawMarks();
  changed({ type: 'add', mark });
}

// While marking, the captures take pointer input instead of swiping.
// Capture listeners on #pair run before the swipe handlers and stop them.
function own(type, handler) {
  pair.addEventListener(type, event => {
    if (!marking) return;
    event.stopImmediatePropagation();
    handler(event);
  }, true);
}

own('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || marks.length >= 20) return;
  const frame = locate(event);
  if (!frame) return;
  event.preventDefault();
  pair.setPointerCapture(event.pointerId);
  stroke = { id: event.pointerId, frame, x: event.clientX, y: event.clientY, moved: false };
  stroke.points = [point(event)];
});

own('pointermove', event => {
  if (stroke?.id !== event.pointerId) return;
  if (!stroke.moved && Math.hypot(event.clientX - stroke.x, event.clientY - stroke.y) < 6) return;
  stroke.moved = true;
  const next = point(event);
  const last = stroke.points.at(-1);
  if (Math.hypot(next[0] - last[0], next[1] - last[1]) < fine(stroke.frame, .6)) return;
  stroke.points.push(next);
  if (!stroke.ink) {
    stroke.ink = document.createElementNS(svg, 'svg');
    stroke.ink.setAttribute('class', 'note ink');
    stroke.ink.setAttribute('viewBox', '0 0 100 100');
    stroke.ink.setAttribute('preserveAspectRatio', 'none');
    stroke.ink.append(document.createElementNS(svg, 'path'));
    stroke.frame.append(stroke.ink);
  }
  stroke.ink.firstChild.setAttribute('d', path(stroke.points));
});

own('pointerup', event => {
  if (stroke?.id !== event.pointerId) return;
  let points = stroke.moved ? simplify(stroke.points, fine(stroke.frame, .8)) : stroke.points.slice(0, 1);
  // Keep long outlines to an even sample that still shows their shape.
  if (points.length > 64) points = Array.from({ length: 64 }, (_, i) => points[Math.round(i * (points.length - 1) / 63)]);
  const { frame } = stroke;
  stopStroke();
  commit(frame, points);
});

function stopStroke() {
  stroke?.ink?.remove();
  stroke = null;
}
own('pointercancel', () => {
  stopStroke();
  changed({ type: 'cancel' });
});

// Before a rejection starts, a tap on a capture starts one with a pin there,
// and a press held still for a moment starts one with an outline to draw.
// A quick drag stays a swipe, and a double tap still zooms.
let start = () => false;
let press;
let tap;
export function startWith(begin) {
  start = begin;
}

pair.addEventListener('pointerdown', event => {
  if (marking || !event.isPrimary || event.button !== 0) return;
  if (tap) {
    clearTimeout(tap);
    tap = null;
    return;
  }
  const frame = locate(event);
  if (!frame) return;
  press = { id: event.pointerId, x: event.clientX, y: event.clientY, frame, at: point(event, frame) };
  press.timer = setTimeout(() => {
    const { id, x, y, frame, at } = press;
    press = null;
    if (!start()) return;
    stroke = { id, frame, x, y, moved: false, points: [at] };
  }, 320);
}, true);
pair.addEventListener('pointermove', event => {
  if (press?.id !== event.pointerId || Math.hypot(event.clientX - press.x, event.clientY - press.y) < 6) return;
  clearTimeout(press.timer);
  press = null;
}, true);
for (const type of ['pointerup', 'pointercancel']) {
  pair.addEventListener(type, event => {
    if (press?.id !== event.pointerId) return;
    clearTimeout(press.timer);
    const { frame, at } = press;
    press = null;
    if (type === 'pointercancel') return;
    tap = setTimeout(() => {
      tap = null;
      if (start()) commit(frame, [at]);
    }, 300);
  }, true);
}
// A held press draws on touch screens instead of scrolling the page.
pair.addEventListener('touchmove', event => {
  if (marking && stroke) event.preventDefault();
}, { passive: false });
pair.addEventListener('contextmenu', event => {
  if (marking || press) event.preventDefault();
});
