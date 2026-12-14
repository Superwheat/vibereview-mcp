import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { stageMedia } from './media.js';

// The agent reads a pin as a point and a drawn outline as its bounding box.
// Numbers match the circles the user saw.
function describe({ side, points, at }, index) {
  const xs = points.map(point => point[0]);
  const ys = points.map(point => point[1]);
  const round = value => Math.round(value * 10) / 10;
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const shape = points.length === 1
    ? { pin: { x: xs[0], y: ys[0] } }
    : { outline: { x, y, width: round(Math.max(...xs) - x), height: round(Math.max(...ys) - y) } };
  return { number: index + 1, side, ...shape, ...(at === undefined ? {} : { at }) };
}

export class Store {
  waiting = new Set();

  constructor(folder) {
    this.media = join(folder, 'media');
    mkdirSync(this.media, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(folder, 'reviews.sqlite'));
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS reviews (
        reviewId TEXT PRIMARY KEY, title TEXT NOT NULL, createdAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS changes (
        seq INTEGER PRIMARY KEY, reviewId TEXT REFERENCES reviews, id TEXT NOT NULL,
        title TEXT NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL, highlights TEXT NOT NULL,
        status TEXT DEFAULT 'pending', feedback TEXT DEFAULT '', version INTEGER DEFAULT 0,
        marks TEXT DEFAULT '[]', UNIQUE (reviewId, id)
      );
      CREATE INDEX IF NOT EXISTS review_order ON changes(reviewId, seq);
      CREATE TABLE IF NOT EXISTS sessions (
        session TEXT PRIMARY KEY, reviewId TEXT NOT NULL, createdAt INTEGER NOT NULL
      );
      CREATE VIEW IF NOT EXISTS progress AS
        SELECT r.*, COUNT(*) AS total, SUM(status='pending') AS pending,
          SUM(status='approved') AS approved, SUM(status='rejected') AS rejected
        FROM reviews r JOIN changes USING (reviewId) GROUP BY r.reviewId;
    `);
    // Stores created before marks existed gain the column in place.
    if (!this.db.prepare('PRAGMA table_info(changes)').all().some(column => column.name === 'marks')) {
      this.db.exec(`ALTER TABLE changes ADD COLUMN marks TEXT DEFAULT '[]'`);
    }
  }

  // An embedded review keeps its session when the server reloads.
  openSession(reviewId) {
    const session = randomUUID();
    const now = Date.now();
    this.db.prepare('DELETE FROM sessions WHERE createdAt < ?').run(now - 30 * 86400000);
    this.db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(session, reviewId, now);
    return session;
  }

  sessionReview(session) {
    return this.db.prepare('SELECT reviewId FROM sessions WHERE session=?').get(session)?.reviewId;
  }

  list(limit, offset) {
    return this.db.prepare('SELECT * FROM progress ORDER BY createdAt DESC LIMIT ? OFFSET ?')
      .all(limit, offset);
  }

  summary(reviewId) {
    const summary = this.db.prepare('SELECT * FROM progress WHERE reviewId=?').get(reviewId);
    if (!summary) throw new Error('Review not found. Use list_reviews to find its ID.');
    return summary;
  }

  async add({ reviewId, title, changes }) {
    if (reviewId) this.summary(reviewId);
    const key = reviewId ?? randomUUID();
    return stageMedia(this.media, changes, (items, publish) => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        if (!reviewId) {
          this.db.prepare('INSERT INTO reviews VALUES (?,?,?)').run(key, title, new Date().toISOString());
        }
        const insert = this.db.prepare(`INSERT INTO changes (reviewId,id,title,before,after,highlights)
          VALUES (?,?,?,?,?,?) ON CONFLICT(reviewId,id) DO NOTHING`);
        for (const item of items) {
          const result = insert.run(key, item.id, item.title, item.before, item.after, JSON.stringify(item.highlights));
          if (!result.changes) throw new Error(`Duplicate change id: ${item.id}. Nothing was added.`);
        }
        publish();
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
      return this.summary(key);
    });
  }

  review(reviewId, revision) {
    // Both appends and decisions (including undo) increase this value.
    const meta = this.db.prepare(`SELECT title, (SELECT SUM(version + 1) FROM changes WHERE reviewId=?) AS revision
      FROM reviews WHERE reviewId=?`).get(reviewId, reviewId);
    if (meta.revision === revision) return;
    const rows = this.db.prepare(`SELECT id,title,before,after,highlights,status,feedback,marks,version
      FROM changes WHERE reviewId=? ORDER BY seq`).all(reviewId);
    return {
      title: meta.title,
      changes: rows.map(row => ({ ...row, highlights: JSON.parse(row.highlights), marks: JSON.parse(row.marks) })),
    };
  }

  hasMedia(reviewId, name) {
    return this.db.prepare('SELECT 1 FROM changes WHERE reviewId=? AND (before=? OR after=?)')
      .get(reviewId, name, name);
  }

  decide(reviewId, { id, version, status, feedback, marks = [] }) {
    const rejected = status === 'rejected';
    const row = this.db.prepare(`UPDATE changes SET status=?,feedback=?,marks=?,version=version+1
      WHERE reviewId=? AND id=? AND version=? RETURNING id,status,feedback,marks,version`)
      .get(status, rejected ? feedback : '', JSON.stringify(rejected ? marks : []), reviewId, id, version);
    return row && { ...row, marks: JSON.parse(row.marks) };
  }

  decideBatch(reviewId, decisions) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const wasPending = this.summary(reviewId).pending;
      const saved = decisions.map(input => this.decide(reviewId, input));
      if (saved.includes(undefined)) {
        this.db.exec('ROLLBACK');
        return null;
      }
      const { pending, approved, rejected } = this.summary(reviewId);
      this.db.exec('COMMIT');
      // A pending get_results already delivers completion to the agent.
      const waiting = [...this.waiting].some(input => input.reviewId === reviewId);
      const completion = wasPending && !pending ? { reviewId, approved, rejected, waiting } : null;
      return { saved, completion };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async results(input, signal) {
    const { reviewId, status, offset, limit, waitSeconds } = input;
    const deadline = Date.now() + waitSeconds * 1000;
    this.waiting.add(input);
    try {
      while (Date.now() < deadline && this.summary(reviewId).pending) {
        await sleep(500, undefined, { signal });
      }
    } finally {
      this.waiting.delete(input);
    }
    const { total, pending, approved, rejected } = this.summary(reviewId);
    const complete = pending === 0;
    // Waiting costs the agent tokens on every call: report progress only.
    if (waitSeconds && !complete) return { complete, pending, approved, rejected };
    const rows = this.db.prepare(`SELECT id,status,feedback,marks FROM changes
      WHERE reviewId=? AND (? IS NULL OR status=?) ORDER BY seq LIMIT ? OFFSET ?`)
      .all(reviewId, status ?? null, status ?? null, limit, offset);
    const changes = rows.map(({ id, status, feedback, marks }) => {
      const pointers = JSON.parse(marks).map(describe);
      return { id, status, ...(feedback && { feedback }), ...(pointers.length && { marks: pointers }) };
    });
    const end = offset + changes.length;
    const counts = { total, pending, approved, rejected };
    return { complete, ...counts, changes, nextOffset: end < (status ? counts[status] : total) ? end : null };
  }
}
