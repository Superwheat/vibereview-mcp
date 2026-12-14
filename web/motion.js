// Motion for swipes and decisions. #pair is the card. It and the action
// buttons read data-lean and --p (progress toward a verdict, 0 to 1) from
// #workspace, so the whole card lights up green or red as it travels.
const $ = id => document.getElementById(id);
const workspace = $('workspace');
const pair = $('pair');
const queue = $('queue');
const details =['.heading', '#notes', '#comment', '#player'].map(selector => workspace.querySelector(selector));
const state = workspace.dataset;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const smooth = 'cubic-bezier(.2,.8,.2,1)';
const sides = { approved: 1, rejected: -1 };
let running = [];
let samples = [];

// Degrees of tilt for a swing measured in drag thresholds. Wide cards tilt
// less, so their corners stay clear of the toolbar.
function tilt(swing) {
  const limit = Math.min(14, Math.asin(Math.min(1, 120 / pair.clientWidth)) * 180 / Math.PI);
  return Math.min(limit, Math.max(-limit, swing * Math.min(4.5, limit / 2)));
}

// soft: show the verdict as a border only, so marks can be placed on clear captures.
function set(phase, lean, p, soft = false) {
  for (const [key, value] of Object.entries({ phase, lean, soft: soft ? 'true' : '' })) {
    if (value) state[key] = value;
    else delete state[key];
  }
  workspace.style.setProperty('--p', p);
}

function play(element, keyframes, options) {
  const animation = element.animate(keyframes, options);
  running.push(animation);
  return animation;
}

// Read the pose on screen, then stop the animations producing it.
function interrupt() {
  const style = getComputedStyle(pair);
  const pose = {
    transform: style.transform,
    opacity: Number(style.opacity),
    p: Number(getComputedStyle(workspace).getPropertyValue('--p')) || 0,
  };
  running.forEach(animation => animation.cancel());
  running = [];
  pair.style.transform = pair.style.opacity = '';
  return pose;
}

// Swipe speed in px/ms over the last tenth of a second, or 0 once it stops.
function velocity() {
  const first = samples[0];
  const last = samples.at(-1);
  if (!first || last.t === first.t || performance.now() - last.t > 60) return 0;
  return (last.x - first.x) / (last.t - first.t);
}

// Follow a horizontal drag of x pixels. Decided and held cards ignore it.
export function track(x, threshold) {
  if (state.phase === 'gone' || state.phase === 'hold') return;
  if (state.phase !== 'drag') {
    interrupt();
    samples = [];
  }
  const t = performance.now();
  samples.push({ x, t });
  while (samples.length > 2 && t - samples[0].t > 100) samples.shift();
  set('drag', x > 0 ? 'approved' : x < 0 ? 'rejected' : '', Math.min(Math.abs(x) / threshold, 1));
  if (!reduceMotion.matches) pair.style.transform = `translateX(${x}px) rotate(${tilt(x / threshold)}deg)`;
}

// Return an undecided card to rest, from a drag or from a held verdict.
export function settle(from = 'drag') {
  if (state.phase !== from) return;
  const { transform, p } = interrupt();
  set('settle', state.lean, 0, state.soft);
  play(workspace, [{ '--p': p }, { '--p': 0 }], { duration: 300, easing: 'ease-out' }).onfinish = () => {
    if (state.phase === 'settle') set('', '', 0);
  };
  if (!reduceMotion.matches) play(pair, [{ transform }, { transform: 'none' }], { duration: 380, easing: smooth });
}

// Keep the card still and outlined in a verdict's color while its feedback
// is written and marks are placed on it.
export function hold(status) {
  const { transform, p } = interrupt();
  set('hold', status, 1, true);
  play(workspace, [{ '--p': p }, { '--p': 1 }], { duration: 240, easing: 'ease-out' });
  if (!reduceMotion.matches && transform !== 'none') {
    play(pair, [{ transform }, { transform: 'none' }], { duration: 380, easing: smooth });
  }
}

// Apply a layout change, such as opening the feedback panel, and glide the
// card and its details from where they were instead of letting them jump.
export function glide(change) {
  const top = pair.offsetTop;
  change();
  const shift = top - pair.offsetTop;
  if (!shift || reduceMotion.matches) return;
  for (const element of [workspace.querySelector('.toolbar'), pair, ...details.slice(1)]) {
    element.animate([{ translate: `0 ${shift}px` }, { translate: '0 0' }], { duration: 320, easing: smooth });
  }
}

// Copy the card in place to animate it away, then hide the card itself
// until enter() shows the next change in it.
function detach(lean, p) {
  const { left, top, width, height } = pair.getBoundingClientRect();
  const ghost = pair.cloneNode(true);
  ghost.removeAttribute('id');
  ghost.classList.add('ghost');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  if (lean) ghost.dataset.lean = lean;
  Object.assign(ghost.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  ghost.style.setProperty('--p', p);
  // A copied video would load again. Freeze the frame on screen instead.
  const videos = pair.querySelectorAll('video');
  ghost.querySelectorAll('video').forEach((copy, i) => {
    const canvas = document.createElement('canvas');
    canvas.width = videos[i].videoWidth;
    canvas.height = videos[i].videoHeight;
    canvas.getContext('2d').drawImage(videos[i], 0, 0);
    copy.removeAttribute('src');
    copy.replaceWith(canvas);
  });
  document.body.append(ghost);
  set('gone', '', 0);
  pair.style.opacity = '0';
  return ghost;
}

// Send a decided card off screen, leaving at the speed of the swipe if any.
export function fling(status) {
  const speed = state.phase === 'drag' ? velocity() * sides[status] : 0;
  const { transform, opacity, p } = interrupt();
  const ghost = detach(status, p);
  ghost.animate([{ '--p': p }, { '--p': 1 }], { duration: 160, easing: 'ease-out', fill: 'forwards' });
  if (reduceMotion.matches) {
    ghost.animate([{ opacity }, { opacity: 0 }], { duration: 200, fill: 'forwards' }).onfinish = () => ghost.remove();
    return;
  }
  const side = sides[status];
  const x = side * (innerWidth / 2 + pair.clientWidth * .6);
  const duration = 420;
  // The easing starts at the swipe's own speed, so the card never stalls or jumps.
  const distance = Math.max(1, Math.abs(x - new DOMMatrix(transform).e));
  const lead = Math.min(1, .25 * Math.max(0, speed) * duration / distance);
  ghost.animate([{ transform }, { transform: `translateX(${x}px) rotate(${tilt(side * 3)}deg)` }], {
    duration, easing: `cubic-bezier(.25,${lead.toFixed(3)},.5,1)`, fill: 'forwards',
  }).onfinish = () => ghost.remove();
  ghost.animate([{ opacity }, { opacity: 0 }], { duration: duration * .55, delay: duration * .45, easing: 'ease-in', fill: 'both' });
}

// Fade the card out where it is, for an undo that brings an earlier one back
// over it.
export function dissolve() {
  if (workspace.hidden) return;
  const { transform, opacity, p } = interrupt();
  const ghost = detach(state.lean, p);
  ghost.style.zIndex = '-1';
  const end = reduceMotion.matches ? transform : 'scale(.96)';
  ghost.animate([{ transform, opacity }, { transform: end, opacity: 0 }], {
    duration: 220, easing: 'ease-out', fill: 'forwards',
  }).onfinish = () => ghost.remove();
}

// Show the card display() just rendered: rising from the deck after a
// decision, back from the side it left after an undo, or with a short fade.
// After the last decision the summary fades in under the departing card.
export function enter(from) {
  interrupt();
  set('', '', 0);
  const motion = !reduceMotion.matches;
  const side = motion && sides[from];
  const delay = from === 'deck' ? 60 : 0;
  if (workspace.hidden) {
    play(queue, [{ opacity: 0 }, { opacity: 1 }], { duration: 320, delay, easing: 'ease-out', fill: 'backwards' });
  } else if (side) {
    play(pair, [
      { transform: `translateX(${side * (innerWidth / 2 + pair.clientWidth * .5)}px) rotate(${tilt(side * 3)}deg)`, opacity: 0 },
      { opacity: 1, offset: .3 },
      { transform: 'none', opacity: 1 },
    ], { duration: 500, easing: smooth });
  } else if (motion && from === 'deck') {
    play(pair, [{ transform: 'translateY(10px) scale(.96)', opacity: 0 }, { transform: 'none', opacity: 1 }],
      { duration: 440, delay, easing: smooth, fill: 'backwards' });
  } else {
    play(pair, [{ opacity: from ? 0 : .4 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
  }
  for (const element of details) {
    play(element, [{ opacity: 0 }, { opacity: 1 }], { duration: 280, delay, easing: 'ease-out', fill: 'backwards' });
  }
}
