import { api } from './api.js';
import { drawMarks, redrawMarks, timing } from './annotate.js';
import { settle, track } from './motion.js';

const $ = id => document.getElementById(id);
const pair = $('pair');
const ports = [...pair.querySelectorAll('.viewport')];
const solo = ports.map(port => port.querySelector('.frame'));
const sheets = ports.map(port => port.querySelector('.tiles'));
const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const offset = (view, size, center) => size <= view ? (view - size) / 2 : clamp(view / 2 - size * center, view - size, 0);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const coarse = matchMedia('(pointer: coarse)');
const centered = () => [{ x: .5, y: .5 }, { x: .5, y: .5 }];
const whole = () => ({ whole: true, members: [], pairs: [] });
const fill = .8;      // Share of a view its change fills: a slight margin stays around it.
const gap = 4;        // Between tiles.
const most = 4;       // Tiles in one pane.

// A card opens showing what changed, as large as fits. Highlights that frame
// well together share one view. Changes too far apart for that each get a tile,
// all visible at once, so nothing has to be stepped through or can be missed.
// From there the user can look closer at one of them or at the whole capture.
let item;
let ratios;           // Width over height of each capture, once known.
let natural = [0, 0]; // Their widths in pixels.
let loaded = false;
let groups = [];      // Highlights framed together: { members, pairs }.
let sheet = null;     // The tiling, when there are several groups.
let tiles = [];       // { group, side, el, frame }
let screens = [[], []];
let target = null;    // null: the opening view. Else a closer or wider look.
let zoom = 1;         // Of the single view, against the whole capture.
let centers = centered();
let settled = true;   // Resting on its framing rather than moved by the user.
let planned;
let observing = false;
let hover = 0;
let tween;
let drag;
let lastTap;
let videos = [];
let reels = [];
let painting;
let failed = false;   // The device could not decode the clips.

const tiled = () => !target && groups.length > 1;
const only = index => ({ members: [index], pairs: [boxes(item.highlights[index])] });
const boxes = ({ before, after = before }) => [before, after];

// Size of a whole capture at 100% in its pane.
function unit(side, w = ports[side].clientWidth, h = ports[side].clientHeight) {
  const width = Math.min(w, h * ratios[side]);
  return { width, height: width / ratios[side] };
}

// How far a view may enlarge a capture before it turns soft: twice its own
// pixels, so a small change in a large capture can still fill its view.
const depth = units => clamp(2 * Math.min(...units.map((size, side) => natural[side] / size.width)) || 4, 4, 8);

// The area some highlights cover: its size on screen at 100% and its middle on each side.
function extent(pairs, units) {
  const areas = [0, 1].map(side => {
    const list = pairs.map(pair => pair[side]);
    const x = Math.min(...list.map(b => b.x));
    const y = Math.min(...list.map(b => b.y));
    return {
      x, y,
      width: Math.max(...list.map(b => b.x + b.width)) - x,
      height: Math.max(...list.map(b => b.y + b.height)) - y,
    };
  });
  return {
    centers: areas.map(a => ({ x: (a.x + a.width / 2) / 100, y: (a.y + a.height / 2) / 100 })),
    width: Math.max(1, ...areas.map((a, side) => a.width / 100 * units[side].width)),
    height: Math.max(1, ...areas.map((a, side) => a.height / 100 * units[side].height)),
  };
}

// How far a view of this size enlarges an area: a slight margin stays around
// it, with room on one side for the number that points at it.
const pin = 28;
const framing = (w, h, area, deepest) => Math.min(
  deepest, fill * w / area.width, fill * h / area.height,
  Math.max((w - 2 * pin) / area.width, (h - 2 * pin) / area.height),
);

// Frame highlights in the single view.
function fit(pairs) {
  const { clientWidth: w, clientHeight: h } = ports[0];
  const units = [unit(0), unit(1)];
  const area = extent(pairs, units);
  const value = Math.max(1, framing(w, h, area, depth(units)));
  return value < 1.05 ? { zoom: 1, centers: centered() } : { zoom: value, centers: area.centers };
}
const rest = () => target?.whole || !groups.length ? { zoom: 1, centers: centered() } : fit((target ?? groups[0]).pairs);
const panning = () => !tiled() && zoom > rest().zoom * 1.005;

// The best way to show these groups in a pane `width` wide: one view, or tiles
// in rows, columns or a grid, in the order they have in the capture. Rows may
// make the pane taller, up to `max`, so a strip keeps the zoom it would have
// alone. A layout is as good as its smallest view of a change.
function arrangement(list, width, base, max, units) {
  const areas = list.map(group => extent(group.pairs, units));
  const count = list.length;
  if (count > most) return { score: 0, even: 0, height: base };
  const deepest = depth(units);
  const gaps = gap * (count - 1);
  const middle = (i, axis) => areas[i].centers[0][axis] + areas[i].centers[1][axis];
  // Along an axis, in the order the capture has them. Areas that sit level
  // along it keep their reading order instead.
  const sorted = (indexes, axis) => [...indexes].sort((a, b) => {
    const dx = (middle(a, 'x') - middle(b, 'x')) * units[0].width;
    const dy = (middle(a, 'y') - middle(b, 'y')) * units[0].height;
    const [along, other] = axis === 'x' ? [dx, dy] : [dy, dx];
    return Math.abs(along) >= Math.abs(other) ? along : other;
  });
  const all = areas.map((_, i) => i);
  // Neighbours that the capture has along the other axis read slightly worse.
  const crossed = ([i, j, axis]) => {
    const dx = Math.abs(middle(i, 'x') - middle(j, 'x')) * units[0].width;
    const dy = Math.abs(middle(i, 'y') - middle(j, 'y')) * units[0].height;
    return axis === 'x' ? dx < dy : dy < dx;
  };
  const options = [];
  // Strips share the pane in proportion to the room each would use at full zoom.
  const strips = across => height => {
    const wants = areas.map(a => Math.max(64, across
      ? a.width * Math.min(deepest, fill * height / a.height) / fill
      : a.height * Math.min(deepest, fill * width / a.width) / fill));
    const total = wants.reduce((sum, want) => sum + want);
    if (!across) height = clamp(total + gaps, base, max);
    const scale = ((across ? width : height) - gaps) / total;
    const rects = [];
    const order = sorted(all, across ? 'x' : 'y');
    let at = 0;
    for (const i of order) {
      const size = wants[i] * scale;
      rects[i] = across ? { x: at, y: 0, width: size, height } : { x: 0, y: at, width, height: size };
      at += size + gap;
    }
    return { rects, height, beside: order.slice(1).map((i, k) => [order[k], i, across ? 'x' : 'y']) };
  };
  const grid = height => {
    const w = (width - gap) / 2;
    const h = (height - gap) / 2;
    const rows = sorted(all, 'y');
    const rects = [];
    const [a, b, c, d] = [...sorted(rows.slice(0, 2), 'x'), ...sorted(rows.slice(2), 'x')];
    [a, b, c, d].forEach((i, at) => {
      rects[i] = { x: at % 2 * (w + gap), y: (at >> 1) * (h + gap), width: w, height: h };
    });
    return { rects, height, beside: [[a, b, 'x'], [c, d, 'x'], [a, c, 'y'], [b, d, 'y']] };
  };
  options.push(strips(false)(base));
  for (const [make, stack] of count === 1 ? [] : [[strips(true), 1], ...(count === 4 ? [[grid, 2]] : [])]) {
    for (const height of new Set([base, max])) options.push({ ...make(height), make, stack });
  }
  const measure = option => {
    option.zooms = option.rects.map((rect, i) => framing(rect.width, rect.height, areas[i], deepest));
  };
  let best;
  for (const option of options) {
    measure(option);
    if (option.make) {
      // Side by side, the views need no more height than the tallest of them uses.
      const tallest = Math.max(...option.zooms.map((zoom, i) => areas[i].height * zoom / fill));
      const height = clamp(tallest * option.stack + gap * (option.stack - 1), base, option.height);
      if (height < option.height - 1) {
        Object.assign(option, option.make(height));
        measure(option);
      }
    }
    if (count === 1) option.zooms[0] = Math.max(1, option.zooms[0]);
    option.score = Math.min(...option.zooms) * .85 ** option.beside.filter(crossed).length;
    option.even = Math.exp(option.zooms.reduce((sum, value) => sum + Math.log(value), 0) / count);
    if (!best || better(option, best)) best = option;
  }
  return { ...best, centers: areas.map(a => a.centers) };
}
const better = (a, b) => a.score > b.score * 1.001 || (a.score >= b.score * .999 && a.even > b.even * 1.001);

// Group the highlights. Start with each alone and keep merging the pair that
// costs the least zoom. Fewer views are easier to take in, so the changes are
// split only as far as that shows them clearly larger.
function plan(width, max) {
  const base = Math.min(width / Math.min(...ratios), max);
  const units = [0, 1].map(side => unit(side, width, base));
  const arrange = list => ({ groups: list, ...arrangement(list, width, base, max, units) });
  let current = item.highlights.map((highlight, index) => only(index));
  const tried = [arrange(current)];
  while (current.length > 1) {
    let best;
    for (let i = 0; i < current.length; i++) {
      for (let j = i + 1; j < current.length; j++) {
        const merged = {
          members: [...current[i].members, ...current[j].members].sort((a, b) => a - b),
          pairs: [...current[i].pairs, ...current[j].pairs],
        };
        const list = [...current.filter((_, k) => k !== i && k !== j), merged].sort((a, b) => a.members[0] - b.members[0]);
        // Among equals, join the two that frame best together.
        const option = { ...arrange(list), close: arrangement([merged], width, base, max, units).score };
        if (!best || better(option, best) || (!better(best, option) && option.close > best.close)) best = option;
      }
    }
    current = best.groups;
    tried.push(best);
  }
  const top = Math.max(...tried.map(option => option.score));
  return tried.findLast(option => option.score >= top / 1.25);
}

function shape(ratio) {
  const value = String(Math.round(ratio * 1000) / 1000);
  if (pair.style.getPropertyValue('--ratio') === value) return;
  const apply = () => pair.style.setProperty('--ratio', value);
  // Resizing the pair inside its own resize observer would loop.
  if (observing) requestAnimationFrame(apply);
  else apply();
}

// Plan the views for the pane's current size and build them when they change.
function arrange() {
  const width = ports[0].clientWidth;
  if (!width || !item) return;
  const max = parseFloat(getComputedStyle(ports[0]).maxHeight) || width / Math.min(...ratios) * 1.6;
  const key = `${width} ${max} ${ratios} ${loaded}`;
  if (key === planned) return;
  planned = key;
  const next = plan(width, max);
  const names = list => list.map(group => group.members.join('+')).join();
  const rebuild = loaded && (names(next.groups) !== names(groups) || tiles.length !== (next.groups.length > 1 ? next.groups.length * 2 : 0));
  groups = next.groups;
  sheet = groups.length > 1 ? next : null;
  if (rebuild) build();
  shape(width / next.height);
}

// Mark every highlight in a view of one capture.
function decorate(frame, side) {
  item.highlights.forEach((highlight, index) => {
    const box = boxes(highlight)[side];
    const mark = document.createElement('div');
    mark.className = 'mark';
    mark.dataset.change = index;
    mark.setAttribute('aria-hidden', 'true');
    Object.assign(mark.style, { left: box.x + '%', top: box.y + '%', width: box.width + '%', height: box.height + '%' });
    const pin = document.createElement('span');
    pin.className = 'marker';
    pin.textContent = index + 1;
    pin.setAttribute('aria-hidden', 'true');
    pin.box = box;
    frame.append(mark, pin);
  });
}

function build() {
  tiles = [];
  sheets.forEach((holder, side) => {
    holder.replaceChildren();
    if (groups.length < 2) return;
    const source = solo[side].firstElementChild;
    // Together the tiles are the capture, so they carry its description.
    holder.setAttribute('role', 'img');
    holder.setAttribute('aria-label', `${item.title} — ${side ? 'after' : 'before'}`);
    groups.forEach((group, index) => {
      const el = document.createElement('div');
      el.className = 'tile';
      el.group = index;
      const frame = document.createElement('div');
      frame.className = 'frame ready';
      let copy;
      if (source.tagName === 'CANVAS') {
        copy = document.createElement('canvas');
        copy.tile = true;
        copy.width = source.width;
        copy.height = source.height;
      } else {
        copy = new Image();
        copy.alt = '';
        copy.src = source.src;
      }
      frame.append(copy);
      decorate(frame, side);
      el.append(frame);
      holder.append(el);
      tiles.push({ group: index, side, el, frame });
    });
  });
  screens = ports.map(port => [...port.querySelectorAll('canvas')]);
  redrawMarks();
  paint();
}

function place(frame, side, w, h, scale, center) {
  const size = unit(side);
  const width = size.width * scale;
  const height = size.height * scale;
  const left = offset(w, width, center.x);
  const top = offset(h, height, center.y);
  Object.assign(frame.style, { width: width + 'px', height: height + 'px', left: left + 'px', top: top + 'px' });
  placeMarkers([...frame.querySelectorAll('.marker')], width, height, {
    left: Math.max(0, -left), top: Math.max(0, -top), right: Math.min(width, w - left), bottom: Math.min(height, h - top),
  });
}

function layout() {
  if (!ratios) return;
  arrange();
  if (settled && !tiled()) ({ zoom, centers } = rest());
  solo.forEach((frame, side) => place(frame, side, ports[side].clientWidth, ports[side].clientHeight, zoom, centers[side]));
  if (!sheet) return;
  for (const tile of tiles) {
    const rect = sheet.rects[tile.group];
    Object.assign(tile.el.style, { left: rect.x + 'px', top: rect.y + 'px', width: rect.width + 'px', height: rect.height + 'px' });
    place(tile.frame, tile.side, rect.width, rect.height, sheet.zooms[tile.group], sheet.centers[tile.group][tile.side]);
  }
}

// A number sits just outside its box, so it never covers the change it points to:
// above the box, else below, left or right of it, within what the view shows and
// clear of the other boxes and numbers. Only when nothing fits does it go inside
// the box's corner.
function placeMarkers(markers, width, height, seen) {
  const space = 5;
  const rect = ({ x, y, width: w, height: h }) => ({
    left: x / 100 * width, top: y / 100 * height, right: (x + w) / 100 * width, bottom: (y + h) / 100 * height,
  });
  const marked = markers.map(marker => rect(marker.box));
  const taken = [];
  const hits = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  markers.forEach((marker, i) => {
    const half = (marker.offsetWidth || 22) / 2;
    const { left, top, right, bottom } = marked[i];
    const spots = [
      [left + half, top - space - half], [left + half, bottom + space + half],
      [left - space - half, top + half], [right + space + half, top + half],
    ].map(([cx, cy]) => ({ left: cx - half, top: cy - half, right: cx + half, bottom: cy + half }));
    const inside = spot => spot.left >= seen.left && spot.right <= seen.right && spot.top >= seen.top && spot.bottom <= seen.bottom;
    const clear = spot => !marked.some(box => hits(spot, box)) && !taken.some(other => hits(spot, other));
    const spot = spots.find(s => inside(s) && clear(s)) ?? spots.find(inside)
      ?? { left: left + space, top: top + space, right: left + space + 2 * half, bottom: top + space + 2 * half };
    taken.push(spot);
    marker.style.left = clamp(spot.left + half, half, width - half) + 'px';
    marker.style.top = clamp(spot.top + half, half, height - half) + 'px';
  });
}
// A different size can call for a different arrangement.
const resized = new ResizeObserver(() => {
  observing = true;
  render();
  observing = false;
});

// Reflect the view in the controls, then lay it out.
function render() {
  arrange();
  const on = tiled();
  if (pair.classList.contains('mosaic') !== on) {
    pair.classList.toggle('mosaic', on);
    if (!reduceMotion.matches && loaded) {
      for (const el of on ? sheets : solo) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
    }
    paint();
  }
  layout();
  const shown = on ? Math.min(...sheet.zooms) : zoom;
  $('scale').textContent = Math.round(100 * shown) + '%';
  $('minus').disabled = !on && zoom === 1;
  $('plus').disabled = !on && zoom === 8;
  pair.classList.toggle('panning', panning());
  const twice = coarse.matches ? 'Double-tap' : 'Double-click';
  const decide = 'Swipe left to reject or right to approve.';
  $('hint').textContent = on
    ? `All ${groups.length} changed areas are shown. ${decide} ${twice} one for a closer look.`
    : panning()
      ? `Drag to pan both views. ${twice}${coarse.matches ? '' : ' or press Esc'} to go back.`
      : target && groups.length > 1
        ? `${decide} ${twice}${coarse.matches ? '' : ' or press Esc'} to see all ${groups.length} areas again.`
        : `${decide} Tap or hold and draw to point something out. ${coarse.matches ? 'Double-tap' : 'Scroll'} to zoom.`;
  const home = !target && (on || settled);
  $('scale').title = home ? 'Show the whole capture' : 'Back to the changes (Esc)';
  [...$('notes').children].forEach((button, index) => {
    const here = focused(index);
    button.setAttribute('aria-pressed', here && Boolean(target));
    button.title = !here ? 'Look closer at this change' : target ? 'Back to all the changes' : 'Show the whole capture';
    button.querySelector('use').setAttribute('href', 'icons.svg#zoom-' + (here ? 'out' : 'in'));
  });
  if (!on) spotlight(null);
}

resized.observe(pair);

// Glide the single view to a framing instead of jumping, so the user sees where it went.
function glideTo(goal, resting = false) {
  cancelAnimationFrame(tween);
  settled = false;
  const finish = () => {
    settled = resting;
    setZoom(goal.zoom, goal.centers);
  };
  if (reduceMotion.matches || !loaded) return finish();
  const start = { zoom, centers: centers.map(c => ({ ...c })) };
  const begin = performance.now();
  const next = now => {
    const t = Math.min(1, (now - begin) / 340);
    if (t === 1) return finish();
    const e = 1 - (1 - t) ** 3;
    setZoom(start.zoom * (goal.zoom / start.zoom) ** e, start.centers.map((c, i) => ({
      x: c.x + (goal.centers[i].x - c.x) * e, y: c.y + (goal.centers[i].y - c.y) * e,
    })));
    tween = requestAnimationFrame(next);
  };
  tween = requestAnimationFrame(next);
}
function setZoom(value, at) {
  zoom = value < 1.005 ? 1 : Math.min(value, 8);
  if (at) centers = at.map(c => ({ ...c }));
  render();
}

const same = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
// Whether the view rests on exactly this highlight.
const focused = index => !tiled() && settled && !target?.whole && same((target ?? groups[0])?.members ?? [], [index]);

// Change what is looked at: null for the opening view, a group or highlight for
// a closer look, or the whole capture.
function show(next) {
  cancelAnimationFrame(tween);
  if (next && !next.whole && groups.length === 1 && same(next.members, groups[0].members)) next = null;
  const from = tiled();
  const group = next && !next.whole ? groups.findIndex(g => next.members.every(member => g.members.includes(member))) : -1;
  target = next;
  if (tiled()) return render();
  if (from) {
    // Leaving the tiles: start from the tile's own framing so the view grows out of it.
    zoom = group < 0 ? 1 : sheet.zooms[group];
    centers = group < 0 ? centered() : sheet.centers[group].map(c => ({ ...c }));
    settled = false;
    render();
  }
  glideTo(rest(), true);
}
// A closer look at one tile. A tile that already shows its area as large as a
// whole pane would is enlarged around the point that was picked instead.
function open(group, event, tile) {
  const before = sheet.zooms[group];
  let shift = { x: 0, y: 0 };
  if (tile) {
    const frame = tile.firstElementChild.getBoundingClientRect();
    const middle = sheet.centers[group][ports.indexOf(tile.closest('.viewport'))];
    shift = { x: (event.clientX - frame.left) / frame.width - middle.x, y: (event.clientY - frame.top) / frame.height - middle.y };
  }
  show({ ...groups[group] });
  const { zoom: full, centers: middle } = rest();
  if (full >= before * 1.3) return;
  glideTo({ zoom: Math.min(8, before * 2), centers: middle.map(c => ({ x: c.x + shift.x, y: c.y + shift.y })) });
}
// Look at each highlight in turn, then return to the opening view.
export function step(direction) {
  const count = item?.highlights.length ?? 0;
  if (count < 2 || !loaded) return;
  const members = target && !target.whole ? target.members : [];
  const next = (members.length === 1 ? members[0] : direction > 0 ? -1 : count) + direction;
  if (next < 0 || next >= count) return show(null);
  if (item.highlights[next].at !== undefined) seek(item.highlights[next].at);
  show(only(next));
}

// Keep the same point under the pointer in both panes, even after panning.
function viewCenter(frame, x = .5, y = .5) {
  return {
    x: (frame.parentElement.clientWidth * x - frame.offsetLeft) / frame.offsetWidth,
    y: (frame.parentElement.clientHeight * y - frame.offsetTop) / frame.offsetHeight,
  };
}
function zoomAt(view, event, value) {
  cancelAnimationFrame(tween);
  const next = clamp(value, 1, 8);
  if (next === zoom) return;
  const rect = view.getBoundingClientRect();
  const x = (event.clientX - rect.left) / rect.width - .5;
  const y = (event.clientY - rect.top) / rect.height - .5;
  const shift = 1 - zoom / next;
  settled = false;
  setZoom(next, solo.map(frame => viewCenter(frame, .5 + x * shift, .5 + y * shift)));
}
// Leave a closer or wider look. False when already on the opening view.
export function back() {
  if (!target && (tiled() || settled)) return false;
  show(null);
  return true;
}
// One step out: from a closer look to the opening view, from there to the whole capture.
const widen = () => show(target && !target.whole ? null : whole());
$('scale').onclick = () => {
  if (!back() && (tiled() || zoom > 1)) show(whole());
};
$('plus').onclick = () => {
  if (tiled()) return open(hover < groups.length ? hover : 0);
  settled = false;
  setZoom(zoom * 1.5);
};
$('minus').onclick = () => {
  if (!panning()) return widen();
  const floor = rest();
  if (zoom / 1.5 <= floor.zoom * 1.005) return glideTo(floor, true);
  setZoom(zoom / 1.5);
};
$('highlights').onclick = () => {
  $('highlights').setAttribute('aria-pressed', !pair.classList.toggle('unmarked'));
};
$('expand').onclick = () => {
  const expanded = document.body.classList.toggle('expanded');
  $('expand').setAttribute('aria-pressed', expanded);
  $('expand').querySelector('use').setAttribute('href', 'icons.svg#' + (expanded ? 'minimize' : 'maximize'));
  // The panes may now be taller, which can suit another arrangement.
  planned = null;
  render();
};

// The description of a highlight: it lights its box and gives it a closer look.
function describe({ label, at }, index) {
  const marker = document.createElement('span');
  marker.className = 'marker';
  marker.textContent = index + 1;
  const button = document.createElement('button');
  button.className = 'plain';
  button.title = 'Look closer at this change';
  button.innerHTML = '<svg><use href="icons.svg#zoom-in"/></svg>';
  button.prepend(marker, label);
  const light = on => {
    for (const mark of pair.querySelectorAll(`.mark[data-change="${index}"]`)) mark.classList.toggle('lit', on);
  };
  button.onpointerenter = () => light(true);
  button.onpointerleave = () => light(false);
  button.onclick = () => {
    if (!loaded) return;
    if (at !== undefined) seek(at);
    if (!focused(index)) return show(only(index));
    // Already on it: step back to the opening view, or out to the whole capture.
    show(target ? null : whole());
  };
  $('notes').append(button);
}

// Use the longer clip as the playback clock. Hold the shorter one on its final frame.
function showTime() {
  const [clock, other] = videos;
  const time = clock.currentTime;
  $('seek').value = time;
  $('time').textContent = `${time.toFixed(1)} / ${clock.duration.toFixed(1)} s`;
  if (!clock.paused && Math.abs(other.currentTime - time) > .09 && time < other.duration) {
    other.currentTime = time;
  }
}
function seek(time) {
  if (!videos.length) return;
  for (const video of videos) video.currentTime = Math.min(time, video.duration);
  if (!videos[0].paused && videos[1].paused && time < videos[1].duration) videos[1].play().catch(pause);
  showTime();
}
// Each view of a video is a canvas, so one clip can show in several tiles.
function paint() {
  reels.forEach((reel, side) => {
    if (reel.readyState < 2) return;
    const on = tiled();
    for (const screen of screens[side]) {
      if (Boolean(screen.tile) === on) screen.getContext('2d').drawImage(reel, 0, 0, screen.width, screen.height);
    }
  });
}
function run() {
  cancelAnimationFrame(painting);
  paint();
  if (reels.some(reel => !reel.paused && !reel.ended)) painting = requestAnimationFrame(run);
}
// Some devices cannot decode some clips: the player errors, or reaches the end
// having shown a single frame. Say so instead of leaving a silent still.
function stuck() {
  if (failed || !videos.length) return;
  failed = true;
  pause();
  $('player').hidden = true;
  $('trouble').hidden = false;
}
// False once someone pauses, so automatic playback never overrides them.
let wanted = false;
export function pause() {
  wanted = false;
  videos.forEach(video => video.pause());
  $('play').querySelector('use').setAttribute('href', 'icons.svg#play');
  $('play').setAttribute('aria-label', 'Play both videos');
}
$('seek').oninput = () => seek(Number($('seek').value));
async function play() {
  if (!videos.length) return;
  wanted = true;
  if (videos[0].ended) seek(0);
  const active = videos;
  $('play').querySelector('use').setAttribute('href', 'icons.svg#pause');
  $('play').setAttribute('aria-label', 'Pause both videos');
  try {
    await Promise.all(videos.filter(v => !v.ended).map(v => v.play()));
  } catch {
    if (active === videos) pause();
  }
}
// Clips start on their own once the pair has finished moving in.
async function autoplay() {
  const active = videos;
  for (let attempt = 0; attempt < 3; attempt++) {
    await Promise.allSettled(pair.getAnimations({ subtree: true }).map(animation => animation.finished));
    await new Promise(requestAnimationFrame);
    if (active !== videos || !wanted) return;
    await play();
    if (active !== videos || !videos[0].paused) return;
    wanted = true;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}
$('play').onclick = () => videos.length && !videos[0].paused ? pause() : play();

const threshold = () => Math.min(88, pair.clientWidth * .16);

// Past the threshold the click decides and motion takes the card. Otherwise it eases back.
function release(x = 0) {
  drag = null;
  if (Math.abs(x) >= threshold()) $(x < 0 ? 'reject' : 'approve').click();
  settle();
}

// Under the pointer, a tile lights the descriptions of what it shows.
function spotlight(group) {
  [...$('notes').children].forEach((chip, index) => {
    chip.classList.toggle('lit', group !== null && tiled() && groups[group].members.includes(index));
  });
}
pair.addEventListener('pointermove', event => {
  const tile = event.target.closest?.('.tile');
  if (tile) hover = tile.group;
  spotlight(tile && event.pointerType === 'mouse' ? tile.group : null);
});
pair.addEventListener('pointerleave', () => spotlight(null));
pair.onpointerdown = event => {
  if (!event.isPrimary || event.button !== 0 || $('approve').disabled) return;
  cancelAnimationFrame(tween);
  pair.setPointerCapture(event.pointerId);
  const tile = event.target.closest('.tile');
  if (tile) hover = tile.group;
  drag = {
    id: event.pointerId, x: event.clientX, y: event.clientY,
    view: event.target.closest('.viewport'), tile,
    origins: tiled() ? null : solo.map(frame => viewCenter(frame)),
  };
};
pair.onpointermove = event => {
  if (drag?.id !== event.pointerId) return;
  const x = event.clientX - drag.x;
  const y = event.clientY - drag.y;
  if (panning() && drag.origins) {
    settled = false;
    centers = solo.map((frame, i) => ({
      x: drag.origins[i].x - x / frame.offsetWidth,
      y: drag.origins[i].y - y / frame.offsetHeight,
    }));
    return layout();
  }
  track(Math.abs(x) > Math.abs(y) * 1.3 ? x : 0, threshold());
};
pair.onlostpointercapture = () => { if (drag) release(); };
pair.onpointerup = event => {
  if (drag?.id !== event.pointerId) return;
  const dx = event.clientX - drag.x;
  const dy = event.clientY - drag.y;
  const tap = drag.view && Math.hypot(dx, dy) < 7;
  const moved = panning();
  if (tap && loaded && lastTap && event.timeStamp - lastTap.timeStamp < 320 &&
      Math.hypot(event.clientX - lastTap.clientX, event.clientY - lastTap.clientY) < 22) {
    // A second tap looks closer; from a closer look it goes back.
    if (tiled()) {
      if (drag.tile) open(drag.tile.group, event, drag.tile);
    } else if (target || moved) show(null);
    else zoomAt(drag.view, event, Math.min(8, Math.max(2.5, zoom * 2)));
    lastTap = null;
  } else lastTap = tap ? event : null;
  release(!moved && Math.abs(dx) > Math.abs(dy) * 1.3 ? dx : 0);
};

// Treat the inertial tail of a two-finger scroll as part of the same swipe.
let wheelX = 0;
let wheelEnd;
let wheelTime = 0;
let held = false;     // The view just changed level: the rest of this scroll does nothing.
pair.addEventListener('wheel', event => {
  if (drag) return;
  const view = event.target.closest('.viewport');
  if (view && Math.abs(event.deltaY) > Math.abs(event.deltaX) * 1.3) {
    if ($('approve').disabled || !loaded) return;
    const out = event.deltaY > 0;
    // Scrolling is one axis: all the areas, one of them, then deeper into it.
    // Each level is a stop, so one long scroll never rushes through several.
    if (event.timeStamp - wheelTime > 160) held = false;
    wheelTime = event.timeStamp;
    const hold = () => {
      event.preventDefault();
      held = true;
    };
    if (held) return event.preventDefault();
    if (tiled()) {
      // Scrolling in over a tile opens it. Scrolling out is left to the page.
      const tile = event.target.closest('.tile');
      if (out || !tile) return event.ctrlKey && event.preventDefault();
      hold();
      return show({ ...groups[tile.group] });
    }
    const floor = rest();
    if (out && zoom <= floor.zoom * 1.005) {
      // From a closer look, back to all the areas. From there the page scrolls.
      if (target && !target.whole && groups.length > 1) {
        hold();
        return show(null);
      }
      if (event.ctrlKey) event.preventDefault();
      return;
    }
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.clientHeight : 1;
    const delta = event.deltaY * unit * (event.ctrlKey ? .01 : .003);
    const next = zoom * Math.exp(-delta);
    if (out && next <= floor.zoom * 1.005) {
      held = true;
      return glideTo(floor, true);
    }
    zoomAt(view, event, next);
    return;
  }
  if (panning() || event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY) * 1.3) return;
  event.preventDefault();
  clearTimeout(wheelEnd);
  wheelEnd = setTimeout(() => {
    if (wheelX) release();
    wheelX = 0;
  }, 180);
  if (wheelX === null || $('approve').disabled) return;
  wheelX -= event.deltaX;
  track(wheelX, threshold());
  if (Math.abs(wheelX) >= threshold()) {
    release(wheelX);
    wheelX = null;
  }
}, { passive: false });

export function compare(next, done, fail) {
  drag = null;
  lastTap = null;
  pause();
  cancelAnimationFrame(tween);
  cancelAnimationFrame(painting);
  for (const source of [...pair.querySelectorAll('.viewport > .frame > img'), ...$('reels').children]) {
    if (source.src.startsWith('blob:')) URL.revokeObjectURL(source.src);
  }
  videos = [];
  reels = [];
  failed = false;
  $('trouble').hidden = true;
  timing.now = null;
  $('player').hidden = true;
  $('notes').replaceChildren();
  $('reels').replaceChildren();
  for (const frame of solo) {
    frame.replaceChildren();
    frame.classList.remove('ready');
  }
  for (const holder of sheets) holder.replaceChildren();
  // The last card's shape is the best guess until these captures load.
  ratios ??= [16 / 9, 16 / 9];
  item = next;
  loaded = false;
  groups = [];
  sheet = null;
  tiles = [];
  target = null;
  planned = null;
  hover = 0;
  settled = true;
  if (!item) return;
  const video = /\.(webm|mp4)$/.test(item.before);
  const captures = solo.map((frame, side) => {
    const name = side ? 'after' : 'before';
    const source = document.createElement(video ? 'video' : 'img');
    source.muted = true;
    source.playsInline = true;
    source.alt = `${item.title} — ${name}`;
    const caption = frame.closest('figure').querySelector('figcaption span');
    caption.textContent = 'Loading…';
    const view = video ? document.createElement('canvas') : source;
    if (video) $('reels').append(source);
    frame.append(view);
    decorate(frame, side);
    return new Promise((resolve, reject) => {
      source.onerror = () => reject(new Error(`Cannot display the ${name} capture. Check the file format and codec.`));
      source[video ? 'onloadeddata' : 'onload'] = () => {
        if (!view.isConnected) return;
        const w = source.naturalWidth || source.videoWidth;
        const h = source.naturalHeight || source.videoHeight;
        if (video) Object.assign(view, { width: w, height: h });
        caption.textContent = `${w} × ${h}`;
        resolve({ source, ratio: w / h, width: w });
      };
      api.attach(source, item[name]).catch(reject);
    });
  });
  item.highlights.forEach(describe);
  drawMarks(item.marks ?? []);
  screens = ports.map(port => [...port.querySelectorAll('canvas')]);
  // Take the card's shape right away, so little moves when the captures arrive.
  render();
  Promise.all(captures).then(results => {
    if (!solo[0].firstElementChild?.isConnected || results[0].source !== (video ? $('reels').firstElementChild : solo[0].firstElementChild)) return;
    ratios = results.map(result => result.ratio);
    natural = results.map(result => result.width);
    loaded = true;
    if (video) {
      reels = results.map(result => result.source);
      videos = [...reels].sort((a, b) => b.duration - a.duration);
      const clock = videos[0];
      $('seek').max = clock.duration;
      clock.ontimeupdate = () => { if (clock.isConnected) showTime(); };
      // Clips play on their own and loop together: the longer clip restarts both.
      clock.onended = () => {
        if (!clock.isConnected) return;
        const shown = clock.getVideoPlaybackQuality?.().totalVideoFrames;
        if (shown < 2 && clock.duration > .5) return stuck();
        play();
      };
      for (const reel of reels) {
        for (const type of ['playing', 'seeked', 'timeupdate', 'pause', 'ended']) reel.addEventListener(type, run);
        reel.addEventListener('error', stuck);
      }
      timing.now = () => clock.currentTime;
      $('player').hidden = false;
      seek(0);
    }
    render();
    run();
    // Reveal both sides together so the comparison never shows half a pair.
    for (const frame of solo) frame.classList.add('ready');
    done();
    if (video) {
      wanted = true;
      autoplay();
    }
  }).catch(fail);
}
