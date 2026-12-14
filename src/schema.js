import { z } from 'zod';
import { decodeMark, symbols } from '../web/wire.js';

const percent = z.number().min(0).max(100);
const box = z.object({
  x: percent, y: percent,
  width: percent.positive(), height: percent.positive(),
}).refine(b => b.x + b.width <= 100 && b.y + b.height <= 100, {
  message: 'Keep the entire highlight inside the frame (0–100 percent).',
});

const highlight = z.object({
  label: z.string().trim().min(1).max(180).describe('What changed inside this box, in plain language.'),
  before: box.describe('Tight box on the original. x and y start at top left. All values are percentages of the full frame.'),
  after: box.optional().describe('Matching box on the new capture if it moved or resized. Defaults to before.'),
  at: z.number().nonnegative().optional().describe('Video only. Time in seconds when this change is clearest.'),
});

export const title = z.string().trim().min(1).max(120);
const id = z.string().trim().min(1).max(100);
const media = z.string().min(1).describe('Absolute local path to a PNG, JPEG, WebP, MP4 or WebM capture.');
export const changes = z.array(z.object({
  id: id.describe('Unique stable key within this review, e.g. lobby-health-bar.'),
  title: title.describe('Short name of a single independently reviewable change.'),
  before: media,
  after: media,
  highlights: z.array(highlight).min(1).max(8).describe('Required visual pointers on both captures. Include the old or empty location for additions and removals.'),
})).min(1).max(100);

export const status = z.enum(['pending', 'approved', 'rejected']);
// A spot the user pinned (one point) or circled (a path) while rejecting.
const mark = z.object({
  side: z.enum(['before', 'after']),
  points: z.array(z.tuple([percent, percent])).min(1).max(64),
  at: z.number().nonnegative().optional(),
});
export const decision = z.object({
  id,
  version: z.int().nonnegative(),
  status,
  feedback: z.string().trim().max(4000).default(''),
  marks: z.array(mark).max(20).default([]),
});

// The embedded app sends decisions as readable lines plus one data line, so
// host approval prompts stay short. web/wire.js describes the format.
const statuses = Object.fromEntries(Object.entries(symbols).map(([status, symbol]) => [symbol, status]));
export const sentDecisions = {
  summary: z.string().max(200).optional().describe('One line for the person approving this save.'),
  decisions: z.array(z.string().min(3).max(4200)).min(1).describe('One per change: "✓ id", "✗ id: note" or "○ id".'),
  data: z.string().max(200000).describe('Versions and mark shapes, encoded.'),
};

// ids: the review's change IDs, so an ID that itself contains ": " still parses.
export function readDecisions({ decisions, data }, ids) {
  const rows = data.split(';');
  if (rows.length !== decisions.length) throw new Error('Decisions and data do not match.');
  return decisions.map((line, i) => {
    const status = statuses[line[0]];
    const rest = line.slice(2);
    const id = ids.filter(id => rest === id || rest.startsWith(id + ': ')).sort((a, b) => b.length - a.length)[0];
    const [version, ...marks] = rows[i].split(' ');
    if (!status || line[1] !== ' ' || id === undefined || !/^\d+$/.test(version)) throw new Error(`Unreadable decision: ${line}`);
    return decision.parse({ id, version: Number(version), status, feedback: rest.slice(id.length + 2), marks: marks.map(decodeMark) });
  });
}
