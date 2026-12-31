#!/usr/bin/env node
'use strict';
// Read-only disk scan for macOS: what is big, what can be made again, what might be the only copy.
//
//   node scan.js [folder ...] [--keep PATH[,PATH]] [--min SIZE_MB] [--json FILE]
//
// Default folders: your home folder and /Applications. --keep marks paths (and everything inside
// them) that must never be offered. --min hides folders and files below that size (default 500).
// Deletes nothing, starts nothing, and skips other apps' private data.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const HOME = os.homedir();
const usage = () => fs.readFileSync(__filename, 'utf8').split('\n').slice(2, 9).map((l) => l.replace(/^\/\/ ?/, '')).join('\n');
const args = process.argv.slice(2);
if (args.includes('--help')) { console.log(usage()); process.exit(0); }
const take = (name) => {
  const i = args.indexOf(name);
  if (i === -1) return null;
  const [, value] = args.splice(i, 2);
  if (!value) { console.error(`${name} needs a value\n\n${usage()}`); process.exit(1); }
  return value;
};
const absolute = (p) => path.resolve(p.trim().replace(/^~(?=\/|$)/, HOME));
const keep = (take('--keep') || '').split(',').filter((p) => p.trim()).map(absolute);
const minimum = Number(take('--min') || 500) * 1e6;
const jsonFile = take('--json');
if (args.some((a) => a.startsWith('--')) || !(minimum >= 0)) { console.error(usage()); process.exit(1); }
const roots = args.length ? args.map(absolute) : [HOME, '/Applications'];
for (const p of [...roots, ...keep]) if (!fs.existsSync(p)) { console.error(`no such path: ${p}`); process.exit(1); }

// Private data of other apps and synced libraries: opening them asks the user for permission.
const SKIP = new Set(['Containers', 'Group Containers', 'Mail', 'Messages', 'Mobile Documents', 'CloudStorage', 'Photos',
  'Safari', 'Calendars', 'Reminders', 'Metadata', 'Biome', 'Suggestions', 'Daemon Containers', 'HomeKit', 'IdentityServices']
  .map((d) => path.join(HOME, 'Library', d)));
const isLibrary = (name) => /\.(photoslibrary|musiclibrary|tvlibrary|photolibrary)$/i.test(name);

// Folders a tool makes again. `needs` is a file that must sit beside them to be sure.
const REBUILT = {
  node_modules: { needs: 'package.json', how: 'install packages again' },
  '.venv': { how: 'create the environment again' }, venv: { how: 'create the environment again' },
  '.next': { how: 'next build' }, '.turbo': { how: 'next build' }, '.parcel-cache': { how: 'next build' },
  target: { needs: 'Cargo.toml', how: 'cargo build' }, Pods: { needs: 'Podfile', how: 'pod install' },
  '.gradle': { how: 'next Gradle build' },
};
// Shared caches, relative to home.
const CACHES = ['Library/Caches', '.cache', '.npm/_cacache', '.yarn/cache', '.bun/install/cache', '.cargo/registry', 'go/pkg/mod',
  '.gradle/caches', '.m2/repository', 'Library/pnpm/store', 'Library/Developer/Xcode/DerivedData',
  'Library/Developer/Xcode/iOS DeviceSupport', 'Library/Developer/CoreSimulator'].map((p) => path.join(HOME, p));
const ARCHIVE = /\.(zip|7z|rar|tar|tgz|tar\.\w+|dmg|pkg|xip)$/i;
const PRECIOUS = /\b(back-?ups?|exports?|recovery|wallet|vault|originals?|dump)\b/i;

const gb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
const short = (p) => (p === HOME || p.startsWith(`${HOME}/`) ? `~${p.slice(HOME.length)}` : p);
const day = (ms) => new Date(ms).toLocaleDateString('en-CA');
const inside = (p, parent) => p === parent || p.startsWith(`${parent}/`);
const kept = (p) => keep.some((k) => inside(p, k));
// Clones and packages that tools manage themselves, not the user's work.
const toolOwned = (p) => /\.app\/|\/lib\/node_modules\//.test(p) || (/^~\/\./.test(short(p)) && !/\/worktrees\//.test(p));

const folders = []; const files = []; const rebuilt = []; const caches = []; const repos = []; const unreadable = []; const skipped = [];
const hardLinks = new Set();
let count = 0;

/** Adds up what a folder really uses on disk; returns { bytes, newest }. */
function walk(dir, depth, device, quiet) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { unreadable.push(dir); return { bytes: 0, newest: 0 }; }
  const names = new Set(entries.map((e) => e.name));
    let bytes = 0; let newest = 0; let biggestChild = 0;
  for (const entry of entries) {
    const p = path.join(dir, entry.name);
    if (SKIP.has(p) || isLibrary(entry.name)) { skipped.push(p); continue; }
    let st;
    try { st = fs.lstatSync(p); } catch { continue; }
    if (st.dev !== device) continue;
    if (st.isDirectory()) {
      const rule = REBUILT[entry.name];
      const isRebuilt = !quiet && rule && (!rule.needs || names.has(rule.needs)) && !toolOwned(p);
      const isCache = !quiet && CACHES.includes(p);
      const child = walk(p, depth + 1, device, quiet || isRebuilt || isCache);
      if (isRebuilt) rebuilt.push({ path: p, bytes: child.bytes, how: rule.how });
      else newest = Math.max(newest, child.newest);
      if (isCache) caches.push({ path: p, bytes: child.bytes });
      bytes += child.bytes;
      biggestChild = Math.max(biggestChild, child.bytes);
      continue;
    }
    if (++count % 250000 === 0) console.error(`${count} files...`);
    if (st.nlink > 1) { if (hardLinks.has(st.ino)) continue; hardLinks.add(st.ino); }
    const size = st.blocks * 512;
    bytes += size;
    newest = Math.max(newest, st.mtimeMs);
    if (!quiet && st.isFile() && size >= Math.min(minimum, 5e7)) {
      files.push({ path: p, bytes: size, length: st.size, modified: st.mtimeMs, unpacked: ARCHIVE.test(entry.name) && names.has(entry.name.replace(ARCHIVE, '')) });
    }
  }
  if (!quiet && names.has('.git') && !toolOwned(dir)) repos.push({ path: dir, bytes });
  // A folder that is nearly all one subfolder adds nothing: the subfolder is listed instead.
  if (!quiet && bytes >= minimum && depth > 0 && biggestChild < bytes * 0.8) folders.push({ path: dir, bytes, newest });
  return { bytes, newest };
}

const run = (cmd, argv) => new Promise((done) => {
  execFile(cmd, argv, { timeout: 60000, maxBuffer: 64e6 }, (err, out) => done(err ? null : out.trim()));
});
const lines = (out) => (out ? out.split('\n').length : 0);

async function inspectRepo({ path: dir, bytes }) {
  const git = (...a) => run('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', dir, ...a]);
  const worktree = fs.lstatSync(path.join(dir, '.git')).isFile();
  // Branches and stashes live in the main repository, so a worktree answers only for its own commit.
  const [status, unpushed, stash, remotes, branch] = await Promise.all([
    git('status', '--porcelain'), git('rev-list', 'HEAD', ...(worktree ? [] : ['--branches']), '--not', '--remotes'),
    worktree ? '' : git('stash', 'list'), git('remote'), git('branch', '--show-current')]);
  if (status === null) return { path: dir, bytes, worktree, branch, risks: ['git could not read it'] };
  const risks = [];
  if (!remotes) risks.push('no remote: only copy');
  if (status) risks.push(`${lines(status)} uncommitted`);
  if (remotes && unpushed) risks.push(`${lines(unpushed)} commits not pushed`);
  if (stash) risks.push(`${lines(stash)} stashed`);
  return { path: dir, bytes, worktree, branch, risks };
}

/** Files of the same length whose start, middle and end match. Good enough to look at, not to delete. */
function probableCopies() {
  const byLength = new Map();
  for (const f of files.filter((x) => x.length >= 1e8)) byLength.set(f.length, [...(byLength.get(f.length) || []), f]);
  const sample = ({ path: p, length }) => {
    const fd = fs.openSync(p, 'r');
    const parts = [0, length / 2, length - 65536].map((at) => { const b = Buffer.alloc(65536); fs.readSync(fd, b, 0, b.length, Math.floor(at)); return b; });
    fs.closeSync(fd);
    return Buffer.concat(parts).toString('latin1');
  };
  const groups = [];
  for (const same of [...byLength.values()].filter((g) => g.length > 1)) {
    const bySample = new Map();
    for (const f of same) { try { const k = sample(f); bySample.set(k, [...(bySample.get(k) || []), f]); } catch { unreadable.push(f.path); } }
    groups.push(...[...bySample.values()].filter((g) => g.length > 1));
  }
  return groups;
}

async function main() {
  if (process.platform !== 'darwin') { console.error('This scan is for macOS.'); process.exit(1); }
  for (const root of roots) walk(root, 0, fs.lstatSync(root).dev, false);

  const checked = [];
  for (let i = 0; i < repos.length; i += 8) checked.push(...await Promise.all(repos.slice(i, i + 8).map(inspectRepo)));
  const copies = probableCopies();
  const snapshots = (await run('tmutil', ['listlocalsnapshots', '/']) || '').split('\n').filter((l) => l.startsWith('com.'));
  const docker = await run('docker', ['system', 'df']);
  const volumes = docker && await run('docker', ['system', 'df', '-v', '--format', '{{range .Volumes}}{{.Name}}\t{{.Size}}\t{{.Links}} containers\n{{end}}']);
  const disk = execFileSync('df', ['-k', HOME]).toString().split('\n')[1].split(/\s+/);

  const unsaved = checked.filter((r) => r.risks.length);
  const mark = (p) => {
    const notes = [];
    if (kept(p)) notes.push('KEEP');
    if (keep.some((k) => k !== p && inside(k, p))) notes.push('contains a KEEP path');
    if (PRECIOUS.test(short(p))) notes.push('maybe an only copy');
    const inHere = unsaved.filter((r) => inside(r.path, p)).length;
    if (inHere) notes.push(`${inHere} git folder${inHere > 1 ? 's' : ''} with unsaved work`);
    return notes.length ? `  [${notes.join('; ')}]` : '';
  };
  const bySize = (a, b) => b.bytes - a.bytes;
  const section = (title, rows, limit = 40) => {
    if (!rows.length) return;
    console.log(`\n== ${title}`);
    for (const r of rows.slice(0, limit)) console.log(r);
    if (rows.length > limit) console.log(`   ...and ${rows.length - limit} more`);
  };
  const row = (x, note = '') => `${gb(x.bytes).padStart(9)}  ${short(x.path)}${note ? `  (${note})` : ''}${mark(x.path)}`;
  const big = (list, floor) => list.filter((x) => x.bytes >= floor && !kept(x.path)).sort(bySize);

  console.log(`Free: ${gb(disk[3] * 1024)} of ${gb(disk[1] * 1024)}. Looked at ${count} files. Nothing was changed.`);
  section('CACHES (made again when needed)', big(caches, 1e8).map((x) => row(x)));
  section('MADE AGAIN BY A TOOL', big(rebuilt, 1e8).map((x) => row(x, x.how)));
  section('BIG FOLDERS (last change inside)', big(folders, minimum).map((x) => row(x, day(x.newest))));
  section('BIG FILES', big(files, minimum).map((x) => row(x, day(x.modified))));
  section('ARCHIVES WITH A FOLDER OF THE SAME NAME BESIDE THEM', big(files.filter((x) => x.unpacked), 0).map((x) => row(x)));
  section('PROBABLE COPIES (start, middle and end match)', copies.map((g) => `${gb(g[0].bytes).padStart(9)}  ${g.map((f) => short(f.path) + mark(f.path)).join('\n        =  ')}`));
  const gitRow = (r) => `${gb(r.bytes).padStart(9)}  ${short(r.path)}  [${r.branch || 'no branch'}]  ${r.risks.join(', ') || 'nothing unsaved'}`;
  section('WORKTREES', big(checked.filter((r) => r.worktree), 0).map(gitRow));
  section('REPOSITORIES WITH WORK THAT IS ONLY HERE (all of them: --json)', big(unsaved.filter((r) => !r.worktree), 1e8).map(gitRow), 25);
  section('DOCKER', docker ? [...docker.split('\n'), ...(volumes ? ['volumes (data, not cache):', ...volumes.split('\n').filter(Boolean)] : [])] : ['not running or not installed, so not measured']);
  section('LOCAL TIME MACHINE SNAPSHOTS (deleted files can stay in them for a day)', snapshots);
  section('KEEP LIST (left out of the lists above)', keep.map(short));
  section('NOT LOOKED INTO', [...skipped, ...unreadable].map(short), 15);

  if (jsonFile) {
    fs.writeFileSync(jsonFile, JSON.stringify({ free: disk[3] * 1024, caches, rebuilt, folders, files, copies, repos: checked, snapshots, keep, skipped, unreadable }, null, 1));
    console.log(`\nfull list: ${jsonFile}`);
  }
}

main();
