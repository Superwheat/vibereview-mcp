import { api } from './api.js';
import { drawMarks } from './annotate.js';
import { settle, track } from './motion.js';

const $ = id => document.getElementById(id);
const pair = $('pair');
const frames = [...pair.querySelectorAll('.frame')];
const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const offset = (view, size, center) => size <= view ? (view - size) / 2 : clamp(view / 2 - size * center, view - size, 0);
let zoom = 1;
// A card opens framed on its changes. Highlights too far apart to frame together
// become areas the user steps through. Swiping works at an area's framing;
// zooming in further pans instead.
let views = [];
let view = 0;
let rest = { zoom: 1, centers: null };
let tween;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const panning = () => zoom > rest.zoom * 1.005;
let drag;
let lastTap;
let videos = [];
let centers;

function layout() {
  for (const [i, frame] of frames.entries()) {
    const media = frame.firstElementChild;
    if (!media) continue;
    const ratio = (media.naturalWidth || media.videoWidth) / (media.naturalHeight || media.videoHeight);
    if (!ratio) continue;
    const { clientWidth: w, clientHeight: h } = frame.parentElement;
    const width = Math.min(w, h * ratio) * zoom;
    const height = width / ratio;
    Object.assign(frame.style, {
      width: width + 'px', height: height + 'px',
      left: offset(w, width, centers[i].x) + 'px', top: offset(h, height, centers[i].y) + 'px',
    });
    placeMarkers([...frame.querySelectorAll('.marker')], width, height);
  }
}

// A number sits just outside its box, so it never covers the change it points to:
// above the box, else below, left or right of it, clear of the other boxes and
// numbers. Only when nothing fits does it go inside the box's corner.
function placeMarkers(markers, width, height) {
  const gap = 5;
  const rect = ({ x, y, width: w, height: h }) => ({
    left: x / 100 * width, top: y / 100 * height, right: (x + w) / 100 * width, bottom: (y + h) / 100 * height,
  });
  const boxes = markers.map(marker => rect(marker.box));
  const taken = [];
  const hits = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  markers.forEach((marker, i) => {
    const half = (marker.offsetWidth || 22) / 2;
    const { left, top, right, bottom } = boxes[i];
    const spots = [
      [left + half, top - gap - half], [left + half, bottom + gap + half],
      [left - gap - half, top + half], [right + gap + half, top + half],
    ].map(([cx, cy]) => ({ left: cx - half, top: cy - half, right: cx + half, bottom: cy + half }));
    const inside = spot => spot.left >= 0 && spot.right <= width && spot.top >= 0 && spot.bottom <= height;
    const clear = spot => !boxes.some(box => hits(spot, box)) && !taken.some(other => hits(spot, other));
    const spot = spots.find(s => inside(s) && clear(s)) ?? spots.find(inside)
      ?? { left: left + gap, top: top + gap, right: left + gap + 2 * half, bottom: top + gap + 2 * half };
    taken.push(spot);
    marker.style.left = clamp(spot.left + half, half, width - half) + 'px';
    marker.style.top = clamp(spot.top + half, half, height - half) + 'px';
  });
}
new ResizeObserver(layout).observe(pair);

const middle = b => ({ x: (b.x + b.width / 2) / 100, y: (b.y + b.height / 2) / 100 });
const fill = .8;
const deepest = 4;
// Frame boxes ([before, after] pairs) so they fill most of the view with a small
// margin, without enlarging past the point where captures turn soft.
function fit(pairs) {
  const union = side => {
    const boxes = pairs.map(pair => pair[side]);
    const x = Math.min(...boxes.map(b => b.x));
    const y = Math.min(...boxes.map(b => b.y));
    return {
      x, y,
      width: Math.max(...boxes.map(b => b.x + b.width)) - x,
      height: Math.max(...boxes.map(b => b.y + b.height)) - y,
    };
  };
  const areas = [union(0), union(1)];
  const width = Math.max(...areas.map(a => a.width));
  const height = Math.max(...areas.map(a => a.height));
  const value = clamp(Math.min(fill * 100 / width, fill * 100 / height), 1, deepest);
  return value < 1.05 ? { zoom: 1, centers: null } : { zoom: value, centers: areas.map(middle) };
}
// Merge highlights while the shared framing stays close to their own.
function plan(highlights) {
  let groups = highlights.map((h, i) => {
    const pairs = [[h.before, h.after ?? h.before]];
    return { members: [i], pairs, ...fit(pairs) };
  });
  while (groups.length > 1) {
    let best;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const pairs = [...groups[i].pairs, ...groups[j].pairs];
        const merged = fit(pairs);
        if (merged.zoom < .6 * Math.min(groups[i].zoom, groups[j].zoom)) continue;
        if (!best || merged.zoom > best.zoom) best = { ...merged, pairs, i, j };
      }
    }
    if (!best) break;
    const members = [...groups[best.i].members, ...groups[best.j].members].sort((a, b) => a - b);
    groups = groups.filter((_, k) => k !== best.i && k !== best.j);
    groups.push({ members, pairs: best.pairs, zoom: best.zoom, centers: best.centers });
  }
  return groups.sort((a, b) => a.members[0] - b.members[0]);
}
const near = target => Math.abs(zoom - target.zoom) < .01 && (!target.centers || centers.every((c, i) =>
  Math.abs(c.x - target.centers[i].x) < .002 && Math.abs(c.y - target.centers[i].y) < .002));
const framed = () => rest.zoom > 1 && near(rest);

// Glide to a framing instead of jumping, so the user sees where they went.
function glideTo(target) {
  cancelAnimationFrame(tween);
  const goal = { zoom: target.zoom, centers: target.centers ?? frames.map(() => ({ x: .5, y: .5 })) };
  if (reduceMotion.matches || !centers) return setZoom(goal.zoom, goal.centers);
  const start = { zoom, centers: centers.map(c => ({ ...c })) };
  const begin = performance.now();
  const step = now => {
    const t = Math.min(1, (now - begin) / 340);
    const e = 1 - (1 - t) ** 3;
    setZoom(start.zoom * (goal.zoom / start.zoom) ** e, start.centers.map((c, i) => ({
      x: c.x + (goal.centers[i].x - c.x) * e, y: c.y + (goal.centers[i].y - c.y) * e,
    })));
    if (t < 1) tween = requestAnimationFrame(step);
  };
  tween = requestAnimationFrame(step);
}
function reset() {
  glideTo(rest);
}
function show(index, { glide = true, cue = true } = {}) {
  view = (index + views.length) % views.length;
  rest = views[view];
  $('area').textContent = `${view + 1}/${views.length}`;
  const at = cue && highlightsAt[views[view].members.find(i => highlightsAt[i] !== undefined)];
  if (at !== undefined && at !== false) seek(at);
  if (glide) reset();
  else setZoom(rest.zoom, rest.centers);
}
let highlightsAt = [];
$('areaNext').onclick = () => show(view + 1);
$('areaPrevious').onclick = () => show(view - 1);
function setZoom(value, boxes) {
  zoom = value < 1.005 ? 1 : Math.min(value, 8);
  if (zoom === 1) centers = frames.map(() => ({ x: .5, y: .5 }));
  if (boxes) centers = boxes.map(b => 'width' in b ? middle(b) : { ...b });
  $('scale').textContent = Math.round(100 * zoom) + '%';
  $('minus').disabled = zoom === 1;
  $('plus').disabled = zoom === 8;
  pair.classList.toggle('panning', panning());
  const gesture = matchMedia('(pointer: coarse)').matches ? 'Double-tap' : 'Scroll';
  $('hint').textContent = panning()
    ? 'Drag to pan both views. Double-tap or press Esc to swipe again.'
    : views.length > 1
      ? `Swipe left to reject or right to approve. ${views.length} changed areas: press N or use the arrows above to see each.`
      : `Swipe left to reject or right to approve. Tap or hold and draw to point something out. ${gesture} to zoom.`;
  const inView = framed() ? views[view]?.members ?? [] : [];
  [...$('notes').children].forEach((button, i) => {
    const focused = inView.includes(i);
    button.setAttribute('aria-pressed', focused);
    button.querySelector('use').setAttribute('href', 'icons.svg#zoom-' + (focused ? 'out' : 'in'));
  });
  layout();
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
  centers = frames.map(frame => viewCenter(frame, .5 + x * shift, .5 + y * shift));
  setZoom(next);
}
// Back to the framed view; from there, the whole capture.
$('scale').onclick = () => {
  if (framed()) glideTo({ zoom: 1 });
  else reset();
};
$('plus').onclick = () => setZoom(zoom * 1.5);
$('minus').onclick = () => setZoom(zoom / 1.5);
$('highlights').onclick = () => {
  $('highlights').setAttribute('aria-pressed', !pair.classList.toggle('unmarked'));
};
$('expand').onclick = () => {
  const expanded = document.body.classList.toggle('expanded');
  $('expand').setAttribute('aria-pressed', expanded);
  $('expand').querySelector('use').setAttribute('href', 'icons.svg#' + (expanded ? 'minimize' : 'maximize'));
};

function annotate({ before, after = before, label, at }, index) {
  const boxes = [before, after];
  const marker = document.createElement('span');
  marker.className = 'marker';
  marker.textContent = index + 1;
  boxes.forEach(({ x, y, width, height }, side) => {
    const mark = document.createElement('div');
    mark.className = 'mark';
    mark.setAttribute('aria-hidden', 'true');
    Object.assign(mark.style, { left: x + '%', top: y + '%', width: width + '%', height: height + '%' });
    const pin = marker.cloneNode(true);
    pin.setAttribute('aria-hidden', 'true');
    pin.box = { x, y, width, height };
    frames[side].append(mark, pin);
  });
  const button = document.createElement('button');
  button.className = 'plain';
  button.title = 'Focus on this change';
  button.boxes = boxes;
  button.innerHTML = '<svg><use href="icons.svg#zoom-in"/></svg>';
  button.prepend(marker, label);
  button.onclick = () => {
    if (at !== undefined) seek(at);
    const area = views.findIndex(v => v.members.includes(index));
    if (area === view && framed()) return glideTo({ zoom: 1 });
    if (views[area].zoom === 1) return glideTo({ zoom: 1 });
    show(area, { cue: false });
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
// Clips start on their own once the pair is visible and has finished moving in;
// browsers interrupt playback that starts on hidden or moving video.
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

pair.onpointerdown = event => {
  if (!event.isPrimary || event.button !== 0 || $('approve').disabled) return;
  cancelAnimationFrame(tween);
  pair.setPointerCapture(event.pointerId);
  drag = {
    id: event.pointerId, x: event.clientX, y: event.clientY,
    view: event.target.closest('.viewport'),
    origins: frames.map(frame => viewCenter(frame)),
  };
};
pair.onpointermove = event => {
  if (drag?.id !== event.pointerId) return;
  const x = event.clientX - drag.x;
  const y = event.clientY - drag.y;
  if (panning()) {
    centers = frames.map((frame, i) => ({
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
  if (tap && lastTap && event.timeStamp - lastTap.timeStamp < 320 &&
      Math.hypot(event.clientX - lastTap.clientX, event.clientY - lastTap.clientY) < 22) {
    if (panning()) reset();
    else zoomAt(drag.view, event, Math.min(8, Math.max(2.5, zoom * 2)));
    lastTap = null;
  } else lastTap = tap ? event : null;
  release(!panning() && Math.abs(dx) > Math.abs(dy) * 1.3 ? dx : 0);
};

// Treat the inertial tail of a two-finger scroll as part of the same swipe.
let wheelX = 0;
let wheelEnd;
pair.addEventListener('wheel', event => {
  if (drag) return;
  const view = event.target.closest('.viewport');
  if (view && Math.abs(event.deltaY) > Math.abs(event.deltaX) * 1.3) {
    if ($('approve').disabled || (zoom === 1 && event.deltaY > 0 && !event.ctrlKey)) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.clientHeight : 1;
    const delta = event.deltaY * unit * (event.ctrlKey ? .01 : .003);
    zoomAt(view, event, zoom * Math.exp(-delta));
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

export function compare(item, loaded, fail) {
  drag = null;
  lastTap = null;
  pause();
  videos = [];
  $('player').hidden = true;
  $('notes').replaceChildren();
  for (const frame of frames) {
    const src = frame.firstElementChild?.src;
    if (src?.startsWith('blob:')) URL.revokeObjectURL(src);
    frame.replaceChildren();
    frame.classList.remove('ready');
  }
  if (!item) return;
  const video = /\.(webm|mp4)$/.test(item.before);
  const captures = frames.map((frame, i) => {
    const side = i ? 'after' : 'before';
    const media = document.createElement(video ? 'video' : 'img');
    media.muted = true;
    media.playsInline = true;
    media.alt = `${item.title} — ${side}`;
    const caption = frame.closest('figure').querySelector('figcaption span');
    caption.textContent = 'Loading…';
    frame.append(media);
    return new Promise((resolve, reject) => {
      media.onerror = () => reject(new Error(`Cannot display the ${side} capture. Check the file format and codec.`));
      media[video ? 'onloadeddata' : 'onload'] = () => {
        if (!media.isConnected) return;
        const w = media.naturalWidth || media.videoWidth;
        const h = media.naturalHeight || media.videoHeight;
        caption.textContent = `${w} × ${h}`;
        resolve({ media, ratio: w / h });
      };
      api.attach(media, item[side]).catch(reject);
    });
  });
  item.highlights.forEach(annotate);
  drawMarks(item.marks ?? []);
  cancelAnimationFrame(tween);
  highlightsAt = item.highlights.map(h => h.at);
  views = plan(item.highlights);
  $('areas').hidden = views.length < 2;
  centers = frames.map(() => ({ x: .5, y: .5 }));
  show(0, { glide: false, cue: false });
  Promise.all(captures).then(results => {
    if (!results[0].media.isConnected) return;
    pair.style.setProperty('--ratio', Math.min(...results.map(r => r.ratio)));
    if (video) {
      videos = results.map(r => r.media).sort((a, b) => b.duration - a.duration);
      const clock = videos[0];
      $('seek').max = clock.duration;
      clock.ontimeupdate = () => { if (clock.isConnected) showTime(); };
      // Clips play on their own and loop together: the longer clip restarts both.
      clock.onended = () => { if (clock.isConnected) play(); };
      $('player').hidden = false;
      seek(0);
    }
    layout();
    // Reveal both sides together so the comparison never shows half a pair.
    for (const frame of frames) frame.classList.add('ready');
    loaded();
    if (video) {
      wanted = true;
      autoplay();
    }
  }).catch(fail);
}
