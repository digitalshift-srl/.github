#!/usr/bin/env node
// Kit doctor: does a site still use something Site Kit has dropped? Reads scripts/retired.json (next to this file).
// The Site Kit is the reference: anything listed here is drift to fix, never a pattern to copy.
//
//   node kit-doctor.mjs [DIR]          one site (default: the current folder)
//   node kit-doctor.mjs --all          every digitalshift-srl site cloned in ~/Developer, as on GitHub's main branch
//   node kit-doctor.mjs --github       in CI: one ::warning:: per finding (never fails the build)
//   node kit-doctor.mjs --hook [DIR]   Claude Code SessionStart: prints a note for Claude, silent when clean or not a site
//
// No dependencies. Exit code 0 always: it reports, it doesn't block.
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';

const { retired } = JSON.parse(readFileSync(new URL('./retired.json', import.meta.url), 'utf8'));
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const dirs = args.filter((a) => !a.startsWith('--'));

const isSite = (d) => existsSync(join(d, 'astro.config.mjs')) && existsSync(join(d, 'src/site.config.ts'));
const SKIP = new Set(['node_modules', 'dist', '.git', '.astro', 'site-kit-outbox']);

function textFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  if (statSync(dir).isFile()) return [dir];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) textFiles(p, out);
    else if (/\.(ts|mjs|js|astro|json|jsonc|md|html|css)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
}

export function check(site) {
  const found = [];
  for (const r of retired) {
    const d = r.detect, hits = [];
    if (d.pattern) {
      const re = new RegExp(d.pattern);
      for (const f of d.files.flatMap((x) => textFiles(join(site, x)))) {
        const lines = readFileSync(f, 'utf8').split('\n');
        const i = lines.findIndex((l) => re.test(l));
        if (i >= 0) hits.push(`${f.slice(site.length + 1)}:${i + 1}`);
      }
    }
    if (d.absent) {
      const re = new RegExp(d.absent);
      for (const f of d.files) if (existsSync(join(site, f)) && !re.test(readFileSync(join(site, f), 'utf8'))) hits.push(f);
    }
    if (d.missing && (!d.exists || existsSync(join(site, d.exists))) && !existsSync(join(site, d.missing))) hits.push(`no ${d.missing}`);
    if (d.missingAny) { const m = d.missingAny.filter((f) => !existsSync(join(site, f))); if (m.length) hits.push(`no ${m.join(', ')}`); }
    if (hits.length) found.push({ ...r, hits });
  }
  return found;
}

const line = (f) => `- ${f.what} (retired ${f.since}, ${f.kitPr}): ${f.hits.slice(0, 3).join(', ')}\n  use instead: ${f.use}`;

if (flag('--all')) {
  const dev = join(homedir(), 'Developer');
  const git = (d, ...a) => execFileSync('git', ['-C', d, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  for (const name of readdirSync(dev).sort()) {
    const d = join(dev, name);
    if (name === 'site-kit' || name === 'wt' || !statSync(d).isDirectory() || !existsSync(join(d, '.git'))) continue;
    let origin = ''; try { origin = git(d, 'remote', 'get-url', 'origin'); } catch {}
    if (!/digitalshift-srl\//.test(origin) || /retired|archive/i.test(origin)) continue;
    // Check what is on GitHub's main branch, not the local checkout (it may be an old branch).
    const tmp = mkdtempSync(join(tmpdir(), 'kit-doctor-'));
    try {
      git(d, 'fetch', '-q', 'origin');
      const ref = (() => { try { return git(d, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'); } catch { return 'origin/main'; } })();
      execFileSync('sh', ['-c', `git -C "${d}" archive "${ref}" | tar -x -C "${tmp}"`], { stdio: 'ignore' });
      if (!isSite(tmp)) continue;
      const f = check(tmp);
      console.log(`${name}: ${f.length ? f.map((x) => x.id).join(', ') : 'up to date'}`);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  }
} else {
  const site = dirs[0] ?? process.cwd();
  if (!isSite(site)) { if (!flag('--hook')) console.log(`${site}: not a Site Kit site`); process.exit(0); }
  const found = check(site);
  if (flag('--github')) {
    for (const f of found) console.log(`::warning title=Kit drift: ${f.id}::${f.what} (retired ${f.since}). ${f.hits.slice(0, 3).join(', ')}. Use: ${f.use}`);
    if (!found.length) console.log('Kit doctor: nothing retired in this site.');
  } else if (flag('--hook')) {
    if (found.length) console.log(`Kit drift in ${basename(site)}: this site still uses things Site Kit has dropped. The Site Kit (~/Developer/site-kit, pull it first) is the reference. Never build on or copy these, never mention them as current; flag them and use the kit's way:\n${found.map(line).join('\n')}`);
  } else {
    console.log(found.length ? `${basename(site)}: ${found.length} retired item(s)\n${found.map(line).join('\n')}` : `${basename(site)}: nothing retired`);
  }
}
