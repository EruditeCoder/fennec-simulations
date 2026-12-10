/*
 * The package as someone installs it: this repository and fennec-evals (beside it, until it is published) each built and packed,
 * both tarballs installed together into an empty folder with no network, and the installed command run.
 *
 * fennec-evals is built and packed from a copy in a temporary folder: its build empties its dist/ first, and `npm pack` builds
 * again, so doing either in place would pull the module out from under every other test running beside this one.
 *
 * Install scripts are off (--ignore-scripts). While this package depends on fennec-evals by `file:../fennec-evals`, npm installs
 * that dependency as a link to the folder beside it, and runs a linked folder's `prepare` (a build from scripts/, which a tarball
 * does not carry). Once fennec-evals is on npm and the dependency is a version, no link is made and no prepare runs.
 *
 * Slow (two builds, two packs, one install), so the mutation run leaves it out: FENNEC_SKIP_PACK=1.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');
const evals = join(root, '..', 'fennec-evals');
const skip = process.env.FENNEC_SKIP_PACK ? 'FENNEC_SKIP_PACK is set (the mutation run sets it)'
  : !existsSync(join(evals, 'package.json')) ? 'fennec-evals is not checked out beside this repository, and this package needs it until it is published'
  : false;

/* npm as the running npm when the tests were started by it (no shell in between), else whatever `npm` is on the path */
function npm(args: string[], cwd: string): string {
  const cli = process.env.npm_execpath;
  const r = cli && /npm-cli\.c?js$/.test(cli)
    ? spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })
    : spawnSync('npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' });
  assert.equal(r.status, 0, 'npm ' + args.join(' ') + ' in ' + cwd + ' failed:\n' + r.stdout + r.stderr);
  return r.stdout;
}

test('both packages pack, install together from their tarballs with no network, and the installed command runs', { skip, timeout: 600_000 }, () => {
  const packs = mkdtempSync(join(tmpdir(), 'fennec-packs-')), home = mkdtempSync(join(tmpdir(), 'fennec-install-'));
  const copyDir = mkdtempSync(join(tmpdir(), 'fennec-evals-copy-')), evalsCopy = join(copyDir, 'fennec-evals');
  try {
    cpSync(evals, evalsCopy, { recursive: true, filter: s => !/^(node_modules|dist|\.git)([\\/]|$)/.test(relative(evals, s)) });
    symlinkSync(join(evals, 'node_modules'), join(evalsCopy, 'node_modules'), 'junction');
    npm(['run', 'build'], evalsCopy);
    npm(['run', 'build'], root);
    const packed = (dir: string): string => join(packs, (JSON.parse(npm(['pack', '--json', '--pack-destination', packs], dir)) as Array<{ filename: string }>)[0]!.filename);
    const evalsTgz = packed(evalsCopy), simsTgz = packed(root);
    writeFileSync(join(home, 'package.json'), JSON.stringify({ name: 'trying-fennec', private: true, type: 'module' }));
    npm(['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', evalsTgz, simsTgz], home);

    const pkg = join(home, 'node_modules', 'fennec-simulations');
    for (const f of ['dist/cli.js', 'dist/index.js', 'dist/index.d.ts', 'dist/page/page.js', 'dist/page/page.css', 'schema/scenario.schema.json', 'README.md', 'LICENSE']) assert.ok(existsSync(join(pkg, f)), f + ' is installed');
    for (const f of ['src', 'test', 'scripts', 'examples']) assert.ok(!existsSync(join(pkg, f)), f + ' is not in the package');
    const version = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }).version;

    const bin = join(home, 'node_modules', '.bin', process.platform === 'win32' ? 'fennec-simulations.cmd' : 'fennec-simulations');
    const v = spawnSync(bin, ['--version'], { cwd: home, encoding: 'utf8', shell: process.platform === 'win32' });
    assert.deepEqual([v.status, v.stdout], [0, version + '\n']);
    const cli = join(pkg, 'dist', 'cli.js');
    assert.match(spawnSync(process.execPath, [cli, 'run', '--help'], { cwd: home, encoding: 'utf8' }).stdout, /Exit codes\n/);

    /* what an installed package's user imports: the library, and package.json through its export */
    const lib = spawnSync(process.execPath, ['--input-type=module', '-e', "import * as f from 'fennec-simulations'; import p from 'fennec-simulations/package.json' with { type: 'json' }; console.log(typeof f.simulate, typeof f.parseScenario, f.SCENARIO_KEYS.includes('$schema'), p.version);"], { cwd: home, encoding: 'utf8' });
    assert.deepEqual([lib.status, lib.stdout], [0, 'function function true ' + version + '\n'], lib.stderr);

    /* a run from the installed command, with its report page read from dist/page */
    writeFileSync(join(home, 'fennec.sim.mjs'), "export default { name: 'quiet', start: '2026-03-02T09:00:00Z', days: 2, setup: () => ({ n: 0 }), tick: w => { w.state.n++; }, metrics: { n: { read: w => w.state.n, better: 'up' } }, checks: [{ name: 'counted', run: (d, w) => w.state.n > 0 }] };\n");
    const run = spawnSync(process.execPath, [cli, 'run', '--out', 'runs/one'], { cwd: home, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(readFileSync(join(home, 'runs', 'one', 'report.html'), 'utf8'), /set against the variant/);
    assert.ok(existsSync(join(home, 'runs', 'one', 'report.md')));

    /* a Node that cannot run TypeScript is told that a .ts config needs it, not only that it does not know the extension */
    writeFileSync(join(home, 'fennec.sim.ts'), "export default { name: 'typed', start: '2026-03-02T09:00:00Z', days: 1, setup: (): object => ({}), tick: () => {} };\n");
    const ts = spawnSync(process.execPath, ['--no-experimental-strip-types', cli, 'run', '--config', 'fennec.sim.ts'], { cwd: home, encoding: 'utf8' });
    assert.equal(ts.status, 2);
    assert.match(ts.stderr, /fennec\.sim\.ts is TypeScript: a \.ts config needs Node 24 or later, with its TypeScript support on/);
  } finally {
    /* the temporary folders go whether the test passed or not. The copy's node_modules is a link to the real fennec-evals' own:
       the link is taken away first, so nothing below it is ever removed */
    const link = join(evalsCopy, 'node_modules');
    try { if (lstatSync(link).isSymbolicLink()) unlinkSync(link); } catch { /* never made */ }
    for (const d of [packs, home, copyDir]) rmSync(d, { recursive: true, force: true });
  }
});
