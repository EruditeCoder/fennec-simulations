/*
 * The package as someone installs it: this repository built and packed, installed together with fennec-evals into an empty folder
 * with no network, and the installed command run. fennec-evals is packed from the copy npm installed here (node_modules), which
 * is what a user gets from the registry.
 *
 * Slow (a build, two packs, one install), so the mutation run leaves it out: FENNEC_SKIP_PACK=1.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const evals = join(root, 'node_modules', 'fennec-evals');
const skip = process.env.FENNEC_SKIP_PACK ? 'FENNEC_SKIP_PACK is set (the mutation run sets it)'
  : !existsSync(join(evals, 'package.json')) ? 'fennec-evals is not installed: run npm install first'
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
  try {
    npm(['run', 'build'], root);
    /* the installed fennec-evals already holds its built dist/: it is packed as it is, with no build script run */
    const packed = (dir: string, extra: string[] = []): string => join(packs, (JSON.parse(npm(['pack', '--json', '--pack-destination', packs, ...extra], dir)) as Array<{ filename: string }>)[0]!.filename);
    const evalsTgz = packed(evals, ['--ignore-scripts']), simsTgz = packed(root);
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
    /* the temporary folders go whether the test passed or not */
    for (const d of [packs, home]) rmSync(d, { recursive: true, force: true });
  }
});
