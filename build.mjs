#!/usr/bin/env node
// node build.mjs                    -> turns.html (the demo session)
// node build.mjs <session.jsonl>    -> out/<session>.html
// node build.mjs --latest [project] -> the session changed last (in folders whose name holds "project")
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDemo } from './src/demo.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// The records the parser reads; the rest (request blobs and such) would only bloat the page.
const USED = new Set(['api-request', 'api-request-shape', 'assistant', 'user', 'attachment', 'system', 'custom-title', 'ai-title']);

function latest(filter = '') {
  const root = path.join(os.homedir(), '.claude', 'projects');
  const files = [];
  for (const dir of fs.readdirSync(root)) {
    if (!dir.includes(filter) || !fs.statSync(path.join(root, dir)).isDirectory()) continue;
    for (const f of fs.readdirSync(path.join(root, dir))) if (f.endsWith('.jsonl')) files.push(path.join(root, dir, f));
  }
  return files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}

const [arg, filter] = process.argv.slice(2);
const source = arg === '--latest' ? latest(filter) : arg;
if (arg && !(source && fs.existsSync(source))) { console.error('No such session: ' + (source || filter || arg)); process.exit(1); }

const text = source
  ? fs.readFileSync(source, 'utf8').split('\n').filter((l) => { try { return USED.has(JSON.parse(l).type); } catch { return false; } }).join('\n')
  : buildDemo();
const LT = '\\' + 'u003c'; // "<" inside JSON, so no </script> in the data can end the page's script
const fill = { __DATA__: text.replaceAll('<', LT), __PARSER__: 'const TurnParser = (() => {\n' + fs.readFileSync(path.join(here, 'hooks/parser.js'), 'utf8').replace(/^export /gm, '') + '\nreturn { parse, lastTime };\n})();' };
let html = fs.readFileSync(path.join(here, 'src/viewer.html'), 'utf8').replace(/__DATA__|__PARSER__/g, (k) => fill[k]);
if (source) html = html.replace('<html lang="en">', '<html lang="en" data-start="end">');

const out = source ? path.join(here, 'out', path.basename(source, '.jsonl') + '.html') : path.join(here, 'turns.html');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log(out);
