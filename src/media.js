import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, renameSync, unlinkSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const isVideo = name => /\.(mp4|webm)$/.test(name);

function format(bytes) {
  const hex = bytes.toString('hex', 0, 8);
  if (hex === '89504e470d0a1a0a') return 'png';
  if (hex.startsWith('ffd8ff')) return 'jpg';
  if (hex.startsWith('52494646') && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (bytes.toString('ascii', 4, 8) === 'ftyp') return 'mp4';
  if (hex.startsWith('1a45dfa3')) return 'webm';
  throw new Error('Expected PNG, JPEG, WebP, MP4 or WebM.');
}

// Keep immutable captures even if the agent later overwrites its working files.
// Stream each distinct source once per batch, including large video recordings.
export async function stageMedia(folder, items, commit) {
  const sources = new Map();
  const staged = new Map();

  async function snapshot(path) {
    if (sources.has(path)) return sources.get(path);
    if (!isAbsolute(path) || !(await stat(path)).isFile()) {
      throw new Error(`Expected an absolute local file path: ${path}`);
    }
    const temp = join(folder, randomUUID());
    const hash = createHash('sha256');
    let type;
    staged.set(temp, null);
    await pipeline(createReadStream(path), async function* (stream) {
      for await (const chunk of stream) {
        type ??= format(chunk);
        hash.update(chunk);
        yield chunk;
      }
    }, createWriteStream(temp, { flags: 'wx' }));
    if (!type) throw new Error(`Empty capture: ${path}`);
    const name = `${hash.digest('hex')}.${type}`;
    staged.set(temp, join(folder, name));
    sources.set(path, name);
    return name;
  }

  try {
    const prepared = [];
    for (const item of items) {
      const before = await snapshot(item.before);
      const after = await snapshot(item.after);
      if (before === after) throw new Error(`${item.id}: the two captures are identical.`);
      if (isVideo(before) !== isVideo(after)) throw new Error(`${item.id}: pair two images or two videos.`);
      if (!isVideo(before) && item.highlights.some(h => h.at !== undefined)) {
        throw new Error(`${item.id}: "at" is only for videos.`);
      }
      prepared.push({ ...item, before, after });
    }
    return commit(prepared, () => {
      for (const [temp, dest] of staged) {
        if (!existsSync(dest)) renameSync(temp, dest);
      }
    });
  } finally {
    for (const temp of staged.keys()) if (existsSync(temp)) unlinkSync(temp);
  }
}
