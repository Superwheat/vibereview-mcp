// The rejection note: plain text with inline chips that reference marks.
// It is saved as text, where a chip becomes [mark N] with the mark's number.
const editor = document.getElementById('reason');
const pattern = /\[mark (\d+)\]/g;
let range;

const kind = mark => mark.points.length > 1 ? 'Outline' : 'Pin';

function chip(number, mark) {
  const element = document.createElement('span');
  element.className = 'chip';
  element.contentEditable = 'false';
  if (mark.id) element.dataset.mark = mark.id;
  const dot = document.createElement('b');
  dot.textContent = number;
  element.append(dot, kind(mark));
  return element;
}

// Text with [mark N] references as nodes, chips where the mark exists.
function nodes(text, marks) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const mark = marks[match[1] - 1];
    if (!mark) continue;
    parts.push(text.slice(last, match.index), chip(Number(match[1]), mark));
    last = match.index + match[0].length;
  }
  parts.push(text.slice(last));
  return parts.filter(part => part !== '');
}

export function showNote(element, text, marks = []) {
  element.replaceChildren(...nodes(text, marks));
}

export function setNote(text, marks) {
  showNote(editor, text, marks);
  range = null;
  blank();
}

export function noteText() {
  let text = '';
  const walk = node => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) text += child.data;
      else if (child.classList?.contains('chip')) text += `[mark ${child.firstChild.textContent}]`;
      else if (child.nodeName === 'BR') text += '\n';
      else {
        if (child.nodeName === 'DIV' && text && !text.endsWith('\n')) text += '\n';
        walk(child);
      }
    }
  };
  walk(editor);
  return text.slice(0, 4000);
}

// Chip ids still in the note, in order.
export const chipIds = () => [...editor.querySelectorAll('.chip')].map(element => Number(element.dataset.mark));

export function renumber(marks) {
  for (const element of editor.querySelectorAll('.chip')) {
    const index = marks.findIndex(mark => mark.id === Number(element.dataset.mark));
    if (index >= 0) element.firstChild.textContent = index + 1;
  }
}

export function dropChip(id) {
  for (const element of editor.querySelectorAll(`.chip[data-mark="${id}"]`)) {
    // Take the space added after the chip along with it.
    const next = element.nextSibling;
    if (next?.nodeType === Node.TEXT_NODE && next.data.startsWith(' ')) next.deleteData(0, 1);
    element.remove();
  }
  blank();
}

// Put a chip for a new mark where the caret was, or at the end.
export function insertChip(mark, number, focus) {
  const element = chip(number, mark);
  const at = range && editor.contains(range.startContainer) ? range : null;
  if (at) {
    at.deleteContents();
    at.insertNode(element);
  } else editor.append(element);
  const before = element.previousSibling?.textContent ?? '';
  if (before && !/\s$/.test(before)) element.before(' ');
  element.after(' ');
  const caret = document.createRange();
  caret.setStartAfter(element.nextSibling);
  range = caret;
  blank();
  if (focus) {
    editor.focus({ preventScroll: true });
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(caret.cloneRange());
  }
}

function blank() {
  editor.classList.toggle('blank', !editor.textContent.trim() && !editor.querySelector('.chip'));
}
editor.addEventListener('input', blank);
document.addEventListener('selectionchange', () => {
  const selection = getSelection();
  if (selection.rangeCount && editor.contains(selection.anchorNode)) range = selection.getRangeAt(0).cloneRange();
});
