import assert from 'node:assert/strict';
import { appendFileSync, copyFileSync, cpSync, mkdtempSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { EXTENSION_ID, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import sample from '../demo/review.json' with { type: 'json' };
import { encodeDecisions } from '../web/wire.js';

const local = path => fileURLToPath(new URL('../' + path, import.meta.url));
const examples = sample.changes.map(c => ({ ...c, before: local('demo/' + c.before), after: local('demo/' + c.after) }));
const root = mkdtempSync(join(tmpdir(), 'vibereview-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

async function connect(t, home, capabilities = {}, env = {}, entry = local('src/index.js')) {
  const client = new Client({ name: 'review-test', version: '1' }, { capabilities });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [entry],
    env: { VIBEREVIEW_HOME: home, ...env },
  }));
  t.after(() => client.close());
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) throw new Error(result.content[0].text);
    return result.structuredContent;
  };
  return { client, call };
}

test('requires in-frame visual evidence and rejects a duplicate batch atomically', async t => {
  const { call } = await connect(t, join(root, 'validation'));
  const [first, second] = examples;
  const create = highlights => call('create_review', { title: 'UI', changes: [{ ...first, highlights }] });
  await assert.rejects(create([]), /highlights/);
  await assert.rejects(create([{ label: 'Bar', before: { x: 90, y: 1, width: 20, height: 10 } }]), /inside the frame/);
  const { reviewId } = await create(first.highlights);
  await assert.rejects(call('add_changes', { reviewId, changes: [second, first] }), /Duplicate/);
  assert.equal((await call('get_results', { reviewId })).total, 1);
});

test('captures survive source deletion and decisions round-trip through the viewer and MCP', async t => {
  const home = join(root, 'roundtrip');
  const { client, call } = await connect(t, home);
  const before = join(home, 'capture.jpg');
  copyFileSync(examples[0].before, before);
  const { reviewId } = await call('create_review', { title: 'UI', changes: [{ ...examples[0], before }] });
  unlinkSync(before);
  const show = (await client.listTools()).tools.find(t => t.name === 'show_review');
  assert.deepEqual(Object.keys(show.inputSchema.properties), ['reviewId']);
  const { target, next } = await call('show_review', { reviewId });
  assert.equal(target.kind, 'environment-port');
  assert.match(next, /preview_open/);
  const url = `http://localhost:${target.port}${target.path}`;
  const refresh = url + 'review?revision=1';
  assert.equal((await fetch(refresh)).status, 204);
  await call('add_changes', { reviewId, changes: [examples.at(-1)] });
  const { changes: [image, video] } = await (await fetch(refresh)).json();
  assert.deepEqual(image.highlights, examples[0].highlights);
  assert.equal((await fetch(url + 'media/' + image.before)).status, 200);
  const clip = await fetch(url + 'media/' + video.after, { headers: { Range: 'bytes=2-10' } });
  assert.equal(clip.status, 206);
  assert.equal((await clip.arrayBuffer()).byteLength, 9);
  // A wait that times out reports progress only, to keep polling cheap.
  assert.deepEqual(await call('get_results', { reviewId, waitSeconds: 1 }), { complete: false, pending: 2, approved: 0, rejected: 0 });

  const vote = (id, status, feedback) => fetch(url + 'decision', {
    method: 'POST', headers: { Origin: new URL(url).origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, status, feedback, version: 0 }),
  });
  const pending = call('get_results', { reviewId, waitSeconds: 5, limit: 1 });
  assert.equal((await vote(image.id, 'approved')).status, 200);
  assert.equal((await vote(video.id, 'rejected', '  Slow it down  ')).status, 200);
  assert.equal((await vote(video.id, 'approved')).status, 409);
  const result = await pending;
  assert.equal(result.complete, true);
  assert.equal(result.nextOffset, 1);
  assert.equal(result.changes[0].status, 'approved');

  const { call: resume } = await connect(t, home);
  assert.equal((await resume('list_reviews')).reviews[0].reviewId, reviewId);
  const page = await resume('get_results', { reviewId, offset: result.nextOffset });
  assert.deepEqual(page.changes, [{ id: video.id, status: 'rejected', feedback: 'Slow it down' }]);
  assert.equal(page.nextOffset, null);
});

test('MCP Apps present a self-contained review and return feedback without a preview server', async t => {
  const { client, call } = await connect(t, join(root, 'embedded'), {
    extensions: { [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] } },
  });
  const { tools } = await client.listTools();
  const { resourceUri } = tools.find(t => t.name === 'show_review')._meta.ui;
  const reads = tools.find(t => t.name === 'review_ui');
  const writes = tools.find(t => t.name === 'save_decisions');
  assert.deepEqual(reads._meta.ui.visibility, ['app']);
  assert.equal(reads.annotations.readOnlyHint, true);
  assert.deepEqual(writes._meta.ui.visibility, ['app']);
  assert.equal(writes.annotations.readOnlyHint, false);
  const { contents: [app] } = await client.readResource({ uri: resourceUri });
  assert.equal(app.mimeType, RESOURCE_MIME_TYPE);
  assert.doesNotMatch(app.text, /<script[^>]+ src=|<form\b/i);

  const { reviewId } = await call('create_review', { title: 'UI', changes: examples.slice(0, 2) });
  const shown = await client.callTool({ name: 'show_review', arguments: { reviewId } });
  assert.equal(shown.structuredContent.display, 'embedded');
  assert.equal(shown.structuredContent.target, undefined);
  const { session } = shown._meta;
  const ui = async request => (await call('review_ui', { session, request })).value;
  const { changes: [item, second] } = await ui({ revision: 0 });
  const { data } = await ui({ name: item.before, offset: 0 });
  assert.ok(data.length > 0);
  const decisions = [
    { id: item.id, version: 0, status: 'rejected', feedback: 'More contrast' },
    { id: second.id, version: 0, status: 'approved' },
  ];
  await assert.rejects(ui({ decision: decisions[0] }));
  // The app sends what the host's approval prompt shows: one line per decision.
  const save = async (...decisions) => (await call('save_decisions', { session, ...encodeDecisions(decisions) })).value;
  assert.deepEqual(encodeDecisions(decisions), {
    summary: 'Save 2 decisions: 1 approved, 1 rejected',
    decisions: [`✗ ${item.id}: More contrast`, `✓ ${second.id}`],
    data: '0;0',
  });
  assert.equal(await save(decisions[0], { ...decisions[1], version: 1 }), null);
  assert.equal((await call('get_results', { reviewId })).pending, 2);
  assert.equal((await save(decisions[0])).completion, null);
  assert.deepEqual((await save(decisions[1])).completion, { reviewId, approved: 1, rejected: 1, waiting: false });
  const result = await call('get_results', { reviewId });
  assert.equal(result.changes[0].feedback, 'More contrast');
  assert.equal(result.approved, 1);
  // Editing a completed review must not send a duplicate completion message.
  const marks = [
    { side: 'after', points: [[12.5, 40]] },
    { side: 'before', points: [[10, 10], [30, 12], [28, 25]], at: 1.5 },
  ];
  const edited = await save({ ...decisions[0], version: 1, feedback: 'Brighter at [mark 1] and [mark 2]', marks });
  assert.equal(edited.completion, null);
  assert.deepEqual(edited.saved[0].marks, marks);
  assert.deepEqual((await ui({ revision: 0 })).changes[0].marks, marks);
  assert.deepEqual((await call('get_results', { reviewId })).changes[0].marks, [
    { number: 1, side: 'after', pin: { x: 12.5, y: 40 } },
    { number: 2, side: 'before', outline: { x: 10, y: 10, width: 20, height: 15 }, at: 1.5 },
  ]);
  const raw = (lines, data) => call('save_decisions', { session, decisions: lines, data });
  const line = `✗ ${item.id}: x`;
  for (const data of ['2 aQAAA', '2 cAAAA', '2 aAA', '2 a', 'two', '2;0']) await assert.rejects(raw([line], data));
  await assert.rejects(raw([`? ${item.id}`], '2'));
  await assert.rejects(raw(['✗ unknown: x'], '2'));
  // Approving drops marks along with the note.
  assert.deepEqual((await save({ ...decisions[0], version: 2, status: 'approved', marks })).saved[0].marks, []);
  await save({ ...decisions[0], version: 3, feedback: 'Brighter' });
  await call('add_changes', { reviewId, changes: [examples[2]] });
  const waiting = call('get_results', { reviewId, waitSeconds: 5 });
  const last = await save({ ...decisions[1], id: examples[2].id });
  assert.equal(last.completion.waiting, true);
  assert.equal((await waiting).complete, true);
});

test('T3 Code shows the review in chat even when its agent does not advertise MCP Apps', async t => {
  const { client, call } = await connect(t, join(root, 't3'), {}, { T3CODE_THREAD_ID: 'thread' });
  const { reviewId } = await call('create_review', { title: 'UI', changes: examples.slice(0, 1) });
  const shown = await client.callTool({ name: 'show_review', arguments: { reviewId } });
  assert.equal(shown.structuredContent.display, 'embedded');
  assert.equal(shown.structuredContent.target, undefined);
  const { changes } = (await call('review_ui', { session: shown._meta.session, request: { revision: 0 } })).value;
  assert.equal(changes.length, 1);
});

test('edited server files reload behind the open connection without losing work in flight', async t => {
  const copy = join(root, 'copy');
  for (const folder of ['src', 'web', 'dist', 'demo']) cpSync(local(folder), join(copy, folder), { recursive: true });
  copyFileSync(local('package.json'), join(copy, 'package.json'));
  symlinkSync(local('node_modules'), join(copy, 'node_modules'), 'junction');
  const { client, call } = await connect(t, join(root, 'reload'), {
    extensions: { [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] } },
  }, {}, join(copy, 'src', 'index.js'));
  let changed = false;
  client.setNotificationHandler((await import('@modelcontextprotocol/sdk/types.js')).ToolListChangedNotificationSchema, () => { changed = true; });
  const { reviewId } = await call('create_review', { title: 'UI', changes: examples.slice(0, 1) });
  const { session } = (await client.callTool({ name: 'show_review', arguments: { reviewId } }))._meta;
  // The embedded app can download the UI build it is told about.
  const first = await client.callTool({ name: 'review_ui', arguments: { session, request: { ui: 0 } } });
  assert.equal(first.structuredContent.value.build, first.structuredContent.build);
  assert.match(first.structuredContent.value.text, /^<!doctype html>/i);

  const waiting = call('get_results', { reviewId, waitSeconds: 4 });
  appendFileSync(join(copy, 'src', 'server.js'), '\n// edited\n');
  const deadline = Date.now() + 10000;
  while (!changed && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(changed, 'the client hears that the tools changed');
  // The old worker finishes the wait it started; the new one keeps the session.
  assert.deepEqual(await waiting, { complete: false, pending: 1, approved: 0, rejected: 0 });
  const { value } = await call('review_ui', { session, request: { revision: 0 } });
  assert.equal(value.changes.length, 1);
  assert.equal((await call('get_results', { reviewId })).pending, 1);
});
