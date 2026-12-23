#!/usr/bin/env node
// Publishes a version of the desktop app as a release of this repository (tugbey89/SynTeX), where installed
// copies find it (electron-updater: desktop/src/updater.ts) and people download it.
//
//   npm run release                    builds and publishes the version in desktop/package.json
//   npm run release -- 0.2.0           sets that version first (or: patch, minor, major), commits
//                                      "Release 0.2.0" and tags v0.2.0 in this repository
//   npm run release -- --notes "…"     release notes (default: commit subjects since the last v* tag)
//   npm run release -- --skip-build    publishes what desktop/release already holds for the version
//   npm run release -- --dry-run       builds and lists what would be published, publishes nothing
//   npm run release -- 0.2.0 --prepare
//                                      only sets the version, commits and tags it; builds nothing
//   npm run release -- --from-ci <run-id>
//                                      publishes the installers a CI run built (Linux, Windows, macOS
//                                      arm64 and x64) for the version in desktop/package.json, instead
//                                      of building here; --dry-run lists them
//
// Builds for the platform it runs on: run it on Windows and on Linux for the same version and both
// installers land in the same release (an existing release gets the new files added). Needs the
// GitHub CLI (gh), signed in with access to the repository, and Tectonic in bin/. The release is
// made from the tag v<version>, which it pushes first if GitHub doesn't have it yet.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
const fromCi = option('--from-ci');
const prepare = flag('--prepare');
const skipBuild = flag('--skip-build') || fromCi !== undefined || prepare;
let notes = option('--notes');
const bump = argv.shift();
if (argv.length) fail(`Unknown arguments: ${argv.join(' ')}`);
if (fromCi !== undefined && !/^\d+$/.test(fromCi)) fail(`"${fromCi}" isn't a CI run id (the number in the run's URL).`);
if (fromCi !== undefined && bump) fail('--from-ci publishes the version a CI run built: set it first with npm run release -- <version> --prepare, then push.');
if (prepare && (!bump || dryRun || fromCi !== undefined)) fail('--prepare needs a version (npm run release -- 0.2.0 --prepare) and nothing else.');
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
if (!dryRun && fromCi === undefined && run('git', ['status', '--porcelain', '--untracked-files=no'], { capture: true }).out) {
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
console.log(`SynTeX ${version} → ${repo}${existing ? ` (release ${tag} exists: adding ${fromCi !== undefined ? 'the CI run\'s' : 'this platform\'s'} files)` : ''}`);

if (bump && !dryRun) {
  run('git', ['commit', '--quiet', '-m', `Release ${version}`, '--', 'package.json', 'package-lock.json', 'desktop/package.json']);
  run('git', ['tag', '-a', tag, '-m', `SynTeX ${version}`]);
  console.log(`Committed "Release ${version}" and tagged ${tag} here (push them with: git push --follow-tags).`);
}
if (prepare) {
  console.log('Once CI has built that commit, publish its installers: npm run release -- --from-ci <run-id>');
  process.exit(0);
}

if (fromCi !== undefined) {
  // CI embeds the repository secrets of these names; without them ☁ Drive asks each computer for the settings.
  const secrets = run('gh', ['secret', 'list', '--repo', repo, '--json', 'name', '--jq', '.[].name'], { capture: true, allowFail: true });
  const missing = ['SYNTEX_GOOGLE_CLIENT_ID', 'SYNTEX_GOOGLE_CLIENT_SECRET'].filter((n) => !secrets.out.split(/\s+/).includes(n));
  if (missing.length) console.warn(`Note: ${repo} has no secret ${missing.join(' or ')} (or it can't be read), so CI's installers have no built-in Google Drive client settings.`);
} else if (!process.env.SYNTEX_GOOGLE_CLIENT_ID) {
  console.warn('Note: SYNTEX_GOOGLE_CLIENT_ID isn\'t set, so this build has no built-in Google Drive client settings.');
}

// --- Build (or download from CI) ----------------------------------------------

/** Downloads a CI run's artifacts (one folder each) into one folder; returns it. */
function downloadRun(id) {
  const info = run('gh', ['run', 'view', id, '--json', 'conclusion,headSha,headBranch,workflowName,url'], { capture: true });
  const r = JSON.parse(info.out);
  if (r.conclusion !== 'success') fail(`CI run ${id} (${r.url}) didn't succeed (${r.conclusion || 'still running'}).`);
  const tagged = run('git', ['rev-parse', '--verify', '--quiet', `${tag}^{commit}`], { capture: true, allowFail: true });
  if (tagged.ok && tagged.out !== r.headSha) {
    fail(`CI run ${id} built ${r.headSha.slice(0, 7)}, but ${tag} is ${tagged.out.slice(0, 7)}: use the run for the tagged commit.`);
  }
  builtRef = r.headSha;
  console.log(`Using the files of ${r.workflowName} run ${id} (${r.headBranch} @ ${r.headSha.slice(0, 7)}): ${r.url}`);
  const dir = mkdtempSync(join(tmpdir(), 'syntex-ci-'));
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  run('gh', ['run', 'download', id, '--dir', dir]);
  // gh puts each artifact in a folder of its own name; the files go to the release side by side.
  const seen = new Map();
  for (const artifact of readdirSync(dir)) {
    const sub = join(dir, artifact);
    if (!statSync(sub).isDirectory()) continue;
    for (const name of readdirSync(sub)) {
      // macOS links to the download instead of updating itself, so its feed isn't published (older
      // runs uploaded one per Mac artifact).
      if (name === 'latest-mac.yml') continue;
      if (seen.has(name)) fail(`${name} is in both the ${seen.get(name)} and ${artifact} artifacts.`);
      seen.set(name, artifact);
    }
  }
  return { dir, at: (name) => join(dir, seen.get(name), name), names: [...seen.keys()] };
}

let source;
let builtRef = 'HEAD'; // the commit the installers were built from, for the release notes
if (fromCi !== undefined) {
  source = downloadRun(fromCi);
} else {
  const target = { win32: 'dist:win', linux: 'dist:linux', darwin: 'dist:mac' }[process.platform];
  if (!target) fail(`No installer is built on ${process.platform}.`);
  if (!skipBuild) run('npm', ['run', target]);
  source = { dir: RELEASE_DIR, at: (name) => join(RELEASE_DIR, name), names: existsSync(RELEASE_DIR) ? readdirSync(RELEASE_DIR) : [] };
}

// The installer, its blockmap (for downloading only what changed) and the update feed (latest*.yml).
const names = source.names;
const installers = names.filter((n) => n.includes(`-${version}-`) && /\.(exe|AppImage|dmg|zip)$/.test(n));
if (!installers.length) fail(`No installer for ${version} in ${fromCi !== undefined ? `CI run ${fromCi}` : RELEASE_DIR}.`);
const blockmaps = names.filter((n) => installers.some((i) => n === `${i}.blockmap`));
const feeds = names.filter((n) => /^latest(-\w+)?\.yml$/.test(n));
for (const feed of feeds) {
  const text = readFileSync(source.at(feed), 'utf8');
  const v = /^version:\s*(\S+)/m.exec(text)?.[1];
  if (v !== version) fail(`${feed} is for version ${v}, not ${version}: build again.`);
  for (const [, file] of text.matchAll(/^\s*(?:-\s*url|path):\s*(\S+)/gm)) {
    if (!installers.includes(file)) fail(`${feed} names ${file}, which isn't among the installers to publish.`);
  }
}
// Windows and Linux installers update themselves from their feed; macOS links to the download.
for (const [installer, feed] of [[/\.exe$/, 'latest.yml'], [/\.AppImage$/, 'latest-linux.yml']]) {
  if (installers.some((i) => installer.test(i)) && !feeds.includes(feed)) {
    const why = fromCi !== undefined ? 'the run didn\'t upload it (CI keeps it since commit 457287a)' : 'is `publish` set in electron-builder.yml?';
    fail(`No ${feed} for ${installers.find((i) => installer.test(i))}: ${why}`);
  }
}
for (const i of installers) {
  if (!blockmaps.includes(`${i}.blockmap`)) console.warn(`Note: ${i} has no .blockmap, so updates to it download the whole file.`);
}
const files = [...installers, ...blockmaps, ...feeds];
console.log(`\nTo publish:\n${files.map((f) => `  ${f}`).join('\n')}`);

if (dryRun) {
  console.log('\n--dry-run: nothing published.');
  process.exit(0);
}

// --- Publish ------------------------------------------------------------------

const paths = files.map((f) => source.at(f));
// The release belongs to the tag v<version> of this repository: push it if GitHub lacks it, so gh
// doesn't make a new tag from the default branch instead.
if (!run('git', ['ls-remote', '--exit-code', '--tags', 'origin', `refs/tags/${tag}`], { capture: true, allowFail: true }).ok) {
  console.log(`Pushing tag ${tag} (push its commit to master too: git push --follow-tags).`);
  run('git', ['push', 'origin', `refs/tags/${tag}`]);
}
if (existing) {
  run('gh', ['release', 'upload', tag, ...paths, '--repo', repo, '--clobber']);
} else {
  if (notes === undefined) {
    const previous = run('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*', '--exclude', tag, builtRef], { capture: true, allowFail: true });
    const range = previous.ok ? `${previous.out}..${builtRef}` : null;
    const log = range ? run('git', ['log', '--format=- %s', '--no-merges', range], { capture: true }).out : '';
    notes = log ? `## What's new\n\n${log.split('\n').filter((l) => !/^- Release \d/.test(l)).join('\n')}` : `SynTeX ${version}.`;
  }
  notes += '\n\n**Windows:** run `SynTeX-Setup-*.exe` (no admin rights needed). **Linux:** make the `.AppImage` executable and run it. '
    + '**macOS:** open the `.dmg` (`arm64` for Apple silicon, `x64` for Intel) and drag SynTeX to Applications; the first time, right-click it → Open.\n'
    + 'Installed Windows and Linux copies update themselves: Help → Check for Updates…';
  run('gh', ['release', 'create', tag, ...paths, '--repo', repo, '--title', `SynTeX ${version}`, '--notes', notes, '--latest', '--verify-tag']);
}
const url = run('gh', ['release', 'view', tag, '--repo', repo, '--json', 'url', '--jq', '.url'], { capture: true }).out;
console.log(`\nPublished: ${url}`);
