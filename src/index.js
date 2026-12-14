#!/usr/bin/env node
// The agent connects to a supervisor that keeps its connection open and runs the
// server in a worker it replaces whenever VibeReview's files change.
if (process.argv[2] === '--demo' || process.env.VIBEREVIEW_WORKER) await import('./server.js');
else await import('./supervisor.js');
