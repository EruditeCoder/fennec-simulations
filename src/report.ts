/**
 * A run as one HTML file with nothing to fetch, alone or set against an earlier run of the same simulation. The run's data rides in
 * a JSON block; the page's script draws it with textContent only, so nothing a run said can execute.
 *
 * A report holds what the agent wrote on every simulated day: keep it where you keep the runs.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { backwardDays, compareRuns } from './compare.ts';
import type { Run } from './simulate.ts';

const asset = (name: string): string => readFileSync(new URL('./page/' + name, import.meta.url), 'utf8');

/* U+2028 and U+2029 end a line in older script parsers, so they are written as escapes too (built from their code points) */
const LINE_ENDS = new RegExp('[' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
/** JSON that is safe inside a script element: no "<" survives, so no closing tag and no comment can be formed by the data */
export const safeJson = (v: unknown): string => JSON.stringify(v).replace(/</g, '\\u003c').replace(LINE_ENDS, c => '\\u' + c.charCodeAt(0).toString(16));

const escapeHtml = (s: string): string => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function renderRun(run: Run, before?: Run | null): string {
  const data = {
    run, before: before ?? null, cmp: before ? compareRuns(before, run) : null,
    backward: Object.fromEntries(Object.keys(run.metrics).map(m => [m, backwardDays(run, m)])),
  };
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex">',
    '<title>' + escapeHtml(run.name + (run.variant ? ', ' + run.variant : '') + ' · fennec-simulations') + '</title>',
    '<style>' + asset('page.css') + '</style>',
    '</head>',
    '<body>',
    '<header class="top"><span class="brand">fennec-simulations</span><button class="pick" id="theme" type="button"></button></header>',
    '<main></main>',
    '<script type="application/json" id="data">' + safeJson(data) + '</script>',
    '<script>' + asset('page.js') + '</script>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/** writes run.json and report.html into a folder and returns the page's path */
export function writeRun(run: Run, dir: string, before?: Run | null): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'run.json'), JSON.stringify(run, null, 2));
  const page = join(dir, 'report.html');
  writeFileSync(page, renderRun(run, before));
  return page;
}

/** reads a run back: from a run.json, or from the folder that holds one */
export function loadRun(path: string): Run {
  const file = path.endsWith('.json') ? path : join(path, 'run.json');
  const run = JSON.parse(readFileSync(file, 'utf8')) as Run;
  if (run?.tool !== 'fennec-simulations' || run.v !== 1 || !Array.isArray(run.days)) throw new Error(file + ' is not a fennec-simulations run.');
  return run;
}
