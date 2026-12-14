// How the embedded app sends decisions. Hosts may show the arguments in an
// approval prompt and print each field and list item on its own line, so the
// user reads one line per decision: "✗ vitals: note", "✓ currency" or
// "○ shortcuts" (back to pending). What they never need to read sits on one
// data line: per decision its version and marks, decisions separated by ";".
// A mark is its side (a or b), two characters per coordinate (tenths of a
// percent), then @seconds for video. The server decodes it in src/schema.js.
export const symbols = { approved: '✓', rejected: '✗', pending: '○' };
const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function pack(value) {
  const n = Math.round(value * 10);
  return digits[n >> 6] + digits[n & 63];
}

export function encodeDecisions(decisions) {
  const count = status => decisions.filter(d => d.status === status).length;
  const parts = Object.keys(symbols).filter(count).map(status => `${count(status)} ${status}`);
  const shape = ({ side, points, at }) => (side === 'after' ? 'a' : 'b') +
    points.map(([x, y]) => pack(x) + pack(y)).join('') + (at === undefined ? '' : '@' + at);
  return {
    summary: `Save ${decisions.length} decision${decisions.length === 1 ? '' : 's'}: ${parts.join(', ')}`,
    decisions: decisions.map(({ id, status, feedback }) => `${symbols[status]} ${id}${feedback ? ': ' + feedback : ''}`),
    data: decisions.map(({ version, marks = [] }) => [version, ...marks.map(shape)].join(' ')).join(';'),
  };
}

export function decodeMark(text) {
  const value = index => {
    const high = digits.indexOf(text[index]);
    const low = digits.indexOf(text[index + 1]);
    return high < 0 || low < 0 || index + 1 >= text.length ? NaN : (high * 64 + low) / 10;
  };
  const [shape, at] = text.split('@');
  const points = [];
  for (let i = 1; i < shape.length; i += 4) points.push([value(i), value(i + 2)]);
  return { side: { a: 'after', b: 'before' }[shape[0]], points, ...(at === undefined ? {} : { at: Number(at) }) };
}
