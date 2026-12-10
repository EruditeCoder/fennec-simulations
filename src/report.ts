/**
 * A run as one HTML file with nothing to fetch, alone or set against an earlier run of the same simulation. The run's data rides in
 * a JSON block; the page's script draws it with textContent only, so nothing a run said can execute.
 *
 * A report holds what the agent wrote on every simulated day: keep it where you keep the runs.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { backwardDays, compareRuns, span } from './compare.ts';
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

/** a run in one or two sentences: its days and verdicts, its model calls, what it spent, and where it stopped */
export function runSummary(run: Run): string {
  const t = run.totals;
  return run.days.length + ' day' + (run.days.length === 1 ? '' : 's') + (run.checks.length ? ': ' + t.good + ' good, ' + t.bad + ' bad' : '') + '. ' + t.calls + ' model call' + (t.calls === 1 ? '' : 's') + (t.cached ? ', ' + t.cached + ' from the cache' : '')
    + (t.usd !== null ? '. Spent $' + t.usd.toFixed(4) : '') + '.' + (run.stopped ? ' Stopped on day ' + run.stopped.day + ': ' + run.stopped.why + '.' : '');
}

/* text from a run set in Markdown: on one line, no markup, and nothing that a table or a code span reads as its own */
const mdCell = (s: string): string => s.replace(/[\r\n]+/g, ' ').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!).replace(/([\\`*_|[\]])/g, '\\$1');
const reading = (v: number | null): string => (v === null ? '–' : String(Math.round(v * 1000) / 1000));

/**
 * The run as a short Markdown summary, for a terminal, a pull request or a CI job's summary: the totals, the days that turned bad or
 * good against the earlier run when there is one, each metric's first and last reading, and where the page is.
 */
export function renderMarkdown(run: Run, before?: Run | null, page?: string): string {
  const lines = ['## fennec-simulations: ' + mdCell(run.name + (run.variant ? ', ' + run.variant : '')), '', runSummary(run)];
  if (run.scenario?.name) lines.push('Scenario ' + mdCell(run.scenario.name) + ', seed ' + run.seed + '.');
  if (before) {
    const c = compareRuns(before, run);
    lines.push('', 'Against the earlier run' + (before.variant ? ' (' + mdCell(before.variant) + ')' : '') + ': ' + c.fixed + ' day' + (c.fixed === 1 ? '' : 's') + ' turned good, ' + c.broke + ' turned bad.');
    if (c.scenario?.length) lines.push('The two runs did not run the same scenario: ' + mdCell(c.scenario.join(' ')));
    const moved = c.days.filter(d => d.change === 'broke' || d.change === 'fixed');
    if (moved.length) {
      lines.push('', '| Day | Before | Now | Failed now |', '| ---: | --- | --- | --- |');
      for (const d of [...moved.filter(d => d.change === 'broke'), ...moved.filter(d => d.change === 'fixed')]) {
        const now = run.days[d.day - 1]!;
        lines.push('| ' + d.day + ' | ' + d.before + ' | ' + d.after + ' | ' + mdCell([...now.checks.filter(k => !k.pass).map(k => k.name + (k.note ? ' (' + k.note + ')' : '')), ...now.broken].join('; ')) + ' |');
      }
    }
  }
  const names = Object.keys(run.metrics);
  if (names.length) {
    const was = before ? compareRuns(before, run).metrics : [];
    lines.push('', '| Metric | First | Last |' + (before ? ' Before, last | Change |' : ''), '| --- | ---: | ---: |' + (before ? ' ---: | --- |' : ''));
    for (const name of names) {
      const s = span(run, name), m = was.find(x => x.name === name);
      lines.push('| ' + mdCell(name + (run.metrics[name]!.better === 'up' ? ' (higher is better)' : ' (lower is better)')) + ' | ' + reading(s.first) + ' | ' + reading(s.last) + ' |' + (before ? ' ' + reading(m?.before ?? null) + ' | ' + (m ? (m.change === 'unknown' ? 'not read' : m.change) : 'not read') + ' |' : ''));
    }
  }
  if (page) lines.push('', 'Report: `' + page.replace(/`/g, '') + '`');
  return lines.join('\n') + '\n';
}

/** writes run.json, report.html and report.md into a folder and returns the page's path */
export function writeRun(run: Run, dir: string, before?: Run | null): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'run.json'), JSON.stringify(run, null, 2));
  const page = join(dir, 'report.html');
  writeFileSync(page, renderRun(run, before));
  writeFileSync(join(dir, 'report.md'), renderMarkdown(run, before, shortPath(page)));
  return page;
}

/* a path as a person in this folder would type it, or whole when it is somewhere else */
const shortPath = (p: string): string => { const rel = relative(process.cwd(), p); return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : p; };

/** reads a run back: from a run.json, or from the folder that holds one */
export function loadRun(path: string): Run {
  const file = path.endsWith('.json') ? path : join(path, 'run.json');
  const run = JSON.parse(readFileSync(file, 'utf8')) as Run;
  if (run?.tool !== 'fennec-simulations' || run.v !== 1 || !Array.isArray(run.days)) throw new Error(file + ' is not a fennec-simulations run.');
  return run;
}
