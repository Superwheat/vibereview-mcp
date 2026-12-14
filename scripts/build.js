import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

// MCP Apps run in a sandbox without access to the local preview server, so
// everything is inlined. dist/ui.html is the review UI; dist/review.html is the
// shell the host loads, which shows that UI in a frame and swaps in newer builds.
const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const web = file => read('web/' + file);
const bundle = (entry, define) => buildSync({
  entryPoints: [fileURLToPath(new URL(entry, root))], bundle: true, minify: true, write: false,
  format: 'esm', define,
}).outputFiles[0].text.replaceAll('</script', '<\\/script');

const font = readFileSync(new URL(import.meta.resolve('@fontsource-variable/geist/files/geist-latin-wght-normal.woff2')));
const css = web('style.css').replace('geist.woff2', 'data:font/woff2;base64,' + font.toString('base64'));
const logo = 'data:image/svg+xml;base64,' + Buffer.from(web('logo.svg')).toString('base64');
const icons = web('icons.svg').replaceAll('id="', 'id="vr-icon-');
const frame = bundle('scripts/frame.js');
const ui = web('index.html')
  .replace('<html lang="en">', '<html lang="en" class="inline">')
  .replaceAll('logo.svg', logo)
  .replace('<link rel="stylesheet" href="style.css">', () => `<style>${css}</style>`)
  .replace('<script type="module" src="review.js"></script>', '')
  .replace('<body>', () => `<body><div hidden>${icons}</div>`)
  .replace('</body>', () => `<script type="module">${frame}</script></body>`)
  .replaceAll('icons.svg#', '#vr-icon-');
const build = createHash('sha256').update(ui).digest('hex').slice(0, 12);

const shell = bundle('scripts/embedded.js', { UI_HTML: JSON.stringify(ui), UI_BUILD: JSON.stringify(build) });
const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="dark">
<style>
html, body { margin: 0; background: transparent; color: #a8a6b8; font: 14px system-ui, sans-serif }
html { overflow: hidden; scrollbar-width: thin; scrollbar-color: #45435a transparent }
html.scroll { overflow-y: auto }
iframe { display: block; width: 100%; height: 0; border: 0; background: transparent }
iframe.loading { position: absolute; left: 0; top: 0; opacity: 0; pointer-events: none }
.full iframe { height: 100vh }
#status { margin: 0; padding: 24px; text-align: center }
</style>
</head>
<body><p id="status">Loading review…</p><script type="module">${shell}</script></body>
</html>
`;
mkdirSync(new URL('dist/', root), { recursive: true });
writeFileSync(new URL('dist/ui.html', root), ui);
writeFileSync(new URL('dist/review.html', root), page);
