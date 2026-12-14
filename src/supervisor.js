// Keeps the agent's stdio connection open while the MCP server runs in a worker.
// When VibeReview's files change, a fresh worker receives the client's original
// handshake and takes over new requests; the old one finishes what it started.
import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const entry = join(root, 'src', 'server.js');
const replayId = 'vibereview-reload';
const workers = new Set();
const owners = new Map();
const serverRequests = new Map();
let queue = [];
let initialize;
let current;
let nextId = 0;

const send = (stream, message) => stream.writable && stream.write(JSON.stringify(message) + '\n');
const toClient = message => send(process.stdout, message);
const log = text => process.stderr.write(`VibeReview: ${text}\n`);

function startWorker() {
  const child = spawn(process.execPath, [entry], {
    stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, VIBEREVIEW_WORKER: '1' },
  });
  const worker = { child, busy: new Set(), retired: false, exited: false };
  workers.add(worker);
  child.stdin.on('error', () => {});
  createInterface({ input: child.stdout }).on('line', line => fromWorker(worker, line));
  child.on('exit', () => {
    worker.exited = true;
    workers.delete(worker);
    // Requests that died with the worker fail instead of hanging.
    for (const id of worker.busy) {
      owners.delete(id);
      toClient({ jsonrpc: '2.0', id, error: { code: -32603, message: 'VibeReview restarted. Try again.' } });
    }
    worker.onExit?.();
    if (worker === current) crashed();
  });
  return worker;
}

function fromWorker(worker, line) {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if ('id' in message && !('method' in message)) {
    if (message.id === replayId && worker.onReady) return worker.onReady(message);
    worker.busy.delete(message.id);
    owners.delete(message.id);
    toClient(message);
    return retire(worker);
  }
  if ('id' in message) {
    // Worker request IDs restart at zero, so give the client unique ones.
    const id = `vibereview-${++nextId}`;
    serverRequests.set(id, { worker, id: message.id });
    return toClient({ ...message, id });
  }
  toClient(message);
}

function fromClient(line) {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (!current || current.exited || current.onReady) return queue.push(line);
  if (message.method === 'initialize') initialize = message;
  if ('id' in message && !('method' in message)) {
    const target = serverRequests.get(message.id);
    serverRequests.delete(message.id);
    if (target && !target.worker.exited) send(target.worker.child.stdin, { ...message, id: target.id });
  } else if ('id' in message) {
    current.busy.add(message.id);
    owners.set(message.id, current);
    send(current.child.stdin, message);
  } else if (message.method === 'notifications/cancelled') {
    const owner = owners.get(message.params?.requestId);
    if (owner) send(owner.child.stdin, message);
  } else {
    for (const worker of workers) if (!worker.onReady) send(worker.child.stdin, message);
  }
}

function retire(worker) {
  if (!worker.retired || worker.busy.size || worker.exited) return;
  worker.child.stdin.end();
  setTimeout(() => worker.child.kill(), 5000).unref();
}

// Start a worker, replay the handshake, then route new requests to it.
let reloading = false;
let again = false;
function reload() {
  if (reloading) return void (again = true);
  reloading = true;
  const worker = startWorker();
  worker.onReady = response => finish(response.error && response.error.message);
  worker.onExit = () => finish('it exited');
  const timer = setTimeout(() => finish('it did not answer'), 15000);
  send(worker.child.stdin, { ...initialize, id: replayId });

  function finish(problem) {
    if (!worker.onReady) return;
    clearTimeout(timer);
    worker.onReady = null;
    worker.onExit = null;
    if (problem) {
      log(`kept the running server because the updated one failed to start (${problem}).`);
      worker.child.kill();
    } else {
      send(worker.child.stdin, { jsonrpc: '2.0', method: 'notifications/initialized' });
      const old = current;
      current = worker;
      if (old && !old.exited) {
        old.retired = true;
        retire(old);
      }
      toClient({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
      const waiting = queue;
      queue = [];
      waiting.forEach(fromClient);
    }
    reloading = false;
    if (again) {
      again = false;
      reload();
    }
  }
}

const crashes = [];
function crashed() {
  crashes.push(Date.now());
  while (crashes[0] < Date.now() - 60000) crashes.shift();
  if (crashes.length > 5) {
    log('the server keeps stopping; giving up.');
    process.exit(1);
  }
  current = null;
  if (initialize) reload();
  else current = startWorker();
}

// Poll instead of watching: it also survives an installer replacing the folder.
function fingerprint(folder) {
  let text = '';
  const walk = dir => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const item of entries) {
      const path = join(dir, item.name);
      if (item.isDirectory()) walk(path);
      else {
        try {
          const { mtimeMs, size } = statSync(path);
          text += `${path}:${mtimeMs}:${size};`;
        } catch {}
      }
    }
  };
  walk(join(root, folder));
  return text;
}

// A checkout with esbuild rebuilds the embedded app when its sources change.
let canBuild = false;
try { canBuild = Boolean(import.meta.resolve('esbuild')); } catch {}
const seen = { server: fingerprint('src'), app: fingerprint('web') + fingerprint('scripts') };
let building = false;
setInterval(() => {
  const server = fingerprint('src');
  if (server !== seen.server) {
    seen.server = server;
    if (initialize && !reloading) log('server files changed; reloading.');
    if (initialize) reload();
  }
  const app = fingerprint('web') + fingerprint('scripts');
  if (app !== seen.app && canBuild && !building) {
    seen.app = app;
    building = true;
    const build = spawn(process.execPath, ['scripts/build.js'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
    build.on('exit', code => {
      building = false;
      if (code) log('could not rebuild the review app.');
    });
  }
}, 1000).unref();

process.stdout.on('error', () => process.exit(0));
current = startWorker();
createInterface({ input: process.stdin }).on('line', fromClient);
process.stdin.on('end', () => {
  for (const worker of workers) worker.child.stdin.end();
  setTimeout(() => process.exit(0), 3000).unref();
});
