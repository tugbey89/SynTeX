#!/usr/bin/env node
// Publishes a version of the desktop app to the public SynTeX-releases repository, where installed
// copies find it (electron-updater: desktop/src/updater.ts) and people download it.
//
//   npm run release                    builds and publishes the version in desktop/package.json
//   npm run release -- 0.2.0           sets that version first (or: patch, minor, major), commits
//                                      "Release 0.2.0" and tags v0.2.0 in this repository
//   npm run release -- --notes "…"     release notes (default: commit subjects since the last v* tag)
//   npm run release -- --skip-build    publishes what desktop/release already holds for the version
//   npm run release -- --dry-run       builds and lists what would be published, publishes nothing
//
// Builds for the platform it runs on: run it on Windows and on Linux for the same version and both
// installers land in the same release (an existing release gets the new files added). Needs the
// GitHub CLI (gh), signed in with access to the releases repository, and Tectonic in bin/.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RELEASE_DIR = join(ROOT, 'desktop', 'release');

/** Keep in step with `publish` in desktop/electron-builder.yml. */
function releaseRepo() {
  const yml = readFileSync(join(ROOT, 'desktop', 'electron-builder.yml'), 'utf8');
  const owner = /^\s+owner:\s*(\S+)/m.exec(yml)?.[1];
  const repo = /^\s+repo:\s*(\S+)/m.exec(yml)?.[1];
  if (!owner || !repo) fail('No publish owner/repo found in desktop/electron-builder.yml.');
  return `${owner}/${repo}`;
}

function fail(msg) {
  console.error(`\nrelease: ${msg}`);
  process.exit(1);
}

/** Runs a program; output goes to the terminal unless `capture`. Exits on failure unless `allowFail`. */
function run(cmd, args, { capture = false, allowFail = false } = {}) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    // npm is npm.cmd on Windows
    shell: process.platform === 'win32' && cmd === 'npm',
  });
  if (r.error) fail(`${cmd} couldn't be started: ${r.error.message}`);
  if (r.status !== 0 && !allowFail) {
    fail(`${cmd} ${args.join(' ')} failed${capture ? `:\n${(r.stderr || r.stdout).trim()}` : ''}`);
  }
  return { ok: r.status === 0, out: (r.stdout ?? '').trim() };
}

// --- Arguments ----------------------------------------------------------------

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return false;
  argv.splice(i, 1);
  return true;
};
const option = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  if (v === undefined) fail(`${name} needs a value.`);
  argv.splice(i, 2);
  return v;
};
const dryRun = flag('--dry-run');
const skipBuild = flag('--skip-build');
let notes = option('--notes');
const bump = argv.shift();
if (argv.length) fail(`Unknown arguments: ${argv.join(' ')}`);
if (bump && !/^(patch|minor|major|\d+\.\d+\.\d+(-[\w.]+)?)$/.test(bump)) fail(`"${bump}" isn't a version (1.2.3) or patch/minor/major.`);

const repo = releaseRepo();
const readVersion = () => JSON.parse(readFileSync(join(ROOT, 'desktop', 'package.json'), 'utf8')).version;

// --- Checks -------------------------------------------------------------------

if (!run('gh', ['auth', 'status'], { capture: true, allowFail: true }).ok) {
  fail('The GitHub CLI isn\'t signed in: run `gh auth login` first.');
}
if (!run('gh', ['repo', 'view', repo, '--json', 'name'], { capture: true, allowFail: true }).ok) {
  fail(`The releases repository ${repo} can't be reached with this GitHub account.`);
}
if (!dryRun && run('git', ['status', '--porcelain', '--untracked-files=no'], { capture: true }).out) {
  fail('This repository has uncommitted changes: commit them first, so the release matches a commit.');
}
const tectonic = join(ROOT, 'bin', process.platform === 'win32' ? 'tectonic.exe' : 'tectonic');
if (!skipBuild && !existsSync(tectonic)) fail(`${tectonic} is missing; it is bundled with the app (see README).`);

// --- Version ------------------------------------------------------------------

if (bump) {
  // Root and desktop share the version; npm also updates package-lock.json.
  run('npm', ['version', bump, '--no-git-tag-version', '--allow-same-version', '--workspaces=false'], { capture: true });
  const v = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  run('npm', ['version', v, '--no-git-tag-version', '--allow-same-version', '-w', 'desktop'], { capture: true });
}
const version = readVersion();
const tag = `v${version}`;
const existing = run('gh', ['release', 'view', tag, '--repo', repo, '--json', 'tagName'], { capture: true, allowFail: true }).ok;
console.log(`SynTeX ${version} → ${repo}${existing ? ` (release ${tag} exists: adding this platform's files)` : ''}`);

if (bump && !dryRun) {
  run('git', ['commit', '--quiet', '-m', `Release ${version}`, '--', 'package.json', 'package-lock.json', 'desktop/package.json']);
  run('git', ['tag', '-a', tag, '-m', `SynTeX ${version}`]);
  console.log(`Committed "Release ${version}" and tagged ${tag} here (push them with: git push --follow-tags).`);
}

if (!process.env.SYNTEX_GOOGLE_CLIENT_ID) {
  console.warn('Note: SYNTEX_GOOGLE_CLIENT_ID isn\'t set, so this build has no built-in Google Drive client settings.');
}

// --- Build --------------------------------------------------------------------

const target = { win32: 'dist:win', linux: 'dist:linux', darwin: 'dist:mac' }[process.platform];
if (!target) fail(`No installer is built on ${process.platform}.`);
if (!skipBuild) run('npm', ['run', target]);

// The installer, its blockmap (for downloading only what changed) and the update feed (latest*.yml).
const names = existsSync(RELEASE_DIR) ? readdirSync(RELEASE_DIR) : [];
const installers = names.filter((n) => n.includes(`-${version}-`) && /\.(exe|AppImage|dmg|zip)$/.test(n));
if (!installers.length) fail(`No installer for ${version} in ${RELEASE_DIR}.`);
const blockmaps = names.filter((n) => installers.some((i) => n === `${i}.blockmap`));
const feeds = names.filter((n) => /^latest(-\w+)?\.yml$/.test(n));
for (const feed of feeds) {
  const text = readFileSync(join(RELEASE_DIR, feed), 'utf8');
  const v = /^version:\s*(\S+)/m.exec(text)?.[1];
  if (v !== version) fail(`${feed} is for version ${v}, not ${version}: build again.`);
  for (const [, file] of text.matchAll(/^\s*(?:-\s*url|path):\s*(\S+)/gm)) {
    if (!installers.includes(file)) fail(`${feed} names ${file}, which isn't among the installers to publish.`);
  }
}
if (process.platform !== 'darwin' && !feeds.length) fail('No update feed (latest*.yml) was built: is `publish` set in electron-builder.yml?');
const files = [...installers, ...blockmaps, ...feeds];
console.log(`\nTo publish:\n${files.map((f) => `  ${f}`).join('\n')}`);

if (dryRun) {
  console.log('\n--dry-run: nothing published.');
  process.exit(0);
}

// --- Publish ------------------------------------------------------------------

const paths = files.map((f) => join(RELEASE_DIR, f));
if (existing) {
  run('gh', ['release', 'upload', tag, ...paths, '--repo', repo, '--clobber']);
} else {
  if (notes === undefined) {
    const previous = run('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*', '--exclude', tag, 'HEAD'], { capture: true, allowFail: true });
    const range = previous.ok ? `${previous.out}..HEAD` : null;
    const log = range ? run('git', ['log', '--format=- %s', '--no-merges', range], { capture: true }).out : '';
    notes = log ? `## What's new\n\n${log.split('\n').filter((l) => !/^- Release \d/.test(l)).join('\n')}` : `SynTeX ${version}.`;
  }
  notes += '\n\n**Windows:** run `SynTeX-Setup-*.exe` (no admin rights needed). **Linux:** make the `.AppImage` executable and run it.\nInstalled copies update themselves: Help → Check for Updates…';
  run('gh', ['release', 'create', tag, ...paths, '--repo', repo, '--title', `SynTeX ${version}`, '--notes', notes, '--latest']);
}
const url = run('gh', ['release', 'view', tag, '--repo', repo, '--json', 'url', '--jq', '.url'], { capture: true }).out;
console.log(`\nPublished: ${url}`);
