import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { buildSync } from 'esbuild';

// MCP Apps run in a sandbox without access to the local preview server.
const web = file => readFileSync('web/' + file, 'utf8');
const font = readFileSync(new URL(import.meta.resolve('@fontsource-variable/geist/files/geist-latin-wght-normal.woff2')));
const css = web('style.css').replace('geist.woff2', 'data:font/woff2;base64,' + font.toString('base64'));
const logo = 'data:image/svg+xml;base64,' + Buffer.from(web('logo.svg')).toString('base64');
const icons = web('icons.svg').replaceAll('id="', 'id="vr-icon-');
const bundle = buildSync({
  entryPoints: ['scripts/embedded.js'], bundle: true, minify: true, write: false,
}).outputFiles[0].text;
const html = web('index.html')
  .replace('<html lang="en">', '<html lang="en" class="inline">')
  .replaceAll('logo.svg', logo)
  .replace('<link rel="stylesheet" href="style.css">', () => `<style>${css}</style>`)
  .replace('<script type="module" src="review.js"></script>', '')
  .replace('<body>', () => `<body><div hidden>${icons}</div>`)
  .replace('</body>', () => `<script>${bundle}</script></body>`)
  .replaceAll('icons.svg#', '#vr-icon-');
mkdirSync('dist', { recursive: true });
writeFileSync('dist/review.html', html);
