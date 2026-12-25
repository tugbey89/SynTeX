// Checking for and installing new versions of SynTeX.
// - Run from a git checkout (the development build, the dock launcher, `npm run dev`): fetches the
//   branch's upstream and compares. Updating is a fast-forward merge, `npm install` when a
//   package file changed, and a rebuild of the interface and the desktop bundle; the desktop app
//   then restarts itself.
// - The installed app: compares its version with the latest release in the public SynTeX
//   repository. Where the desktop app registered an installer (Windows installer, AppImage: see
//   desktop/src/updater.ts), SynTeX downloads the new version and installs it when it restarts;
//   elsewhere (macOS, unsigned) it links to the download.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError, ROOT } from './paths.ts';

export interface UpdateCommit {
  sha: string;
  subject: string;
}

export interface UpdateStatus {
  /** git: a git checkout; release: the installed app; none: neither can be checked */
  kind: 'git' | 'release' | 'none';
  /** The running version: a short commit id (git) or the version number */
  current: string;
  /** SynTeX's version number (package.json), also in a git checkout */
  version?: string;
  branch?: string;
  /** A newer version exists */
  available: boolean;
  /** New commits on the upstream branch, newest first (git) */
  commits: UpdateCommit[];
  behind: number;
  /** The newer version (release) */
  latest?: string;
  /** Where to download it (release) */
  url?: string;
  /** A newer release exists, but not yet for this platform (release) */
  pending?: string;
  /** SynTeX can install it itself */
  canApply: boolean;
  /** Why it can't, when an update is available */
  blockedBy?: string;
  /** The check failed (offline, no upstream…) */
  error?: string;
  checkedAt: number;
}

/**
 * Public GitHub repository whose releases the installed app compares with: the source repository
 * itself. Keep in step with `publish` in desktop/electron-builder.yml.
 */
const RELEASE_REPO = process.env.SYNTEX_UPDATE_REPO ?? 'tugbey89/SynTeX';
const CACHE_MS = 10 * 60_000;

/** Downloads and installs a release; provided by the desktop app where it can update itself. */
export interface ReleaseInstaller {
  /** Downloads the latest release; resolves with its version once it's ready to install. */
  download(): Promise<string>;
}

let installer: ReleaseInstaller | null = null;

/** Called by the desktop app (electron-updater) where the installed app can update itself. */
export function setReleaseInstaller(i: ReleaseInstaller | null) {
  installer = i;
  cached = null;
}

let cached: UpdateStatus | null = null;
let checking: Promise<UpdateStatus> | null = null;
let applying = false;

const isGitCheckout = () => process.env.SYNTEX_PACKAGED !== '1' && existsSync(join(ROOT, '.git'));

/** Runs a program in the repository; rejects with its error output. Never asks for a password. */
function run(cmd: string, args: string[], timeout: number): Promise<string> {
  const win = process.platform === 'win32';
  return new Promise((resolve, reject) => {
    execFile(
      win && cmd === 'npm' ? 'npm.cmd' : cmd,
      args,
      {
        cwd: ROOT,
        timeout,
        maxBuffer: 32 * 1024 * 1024,
        shell: win && cmd !== 'git',
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes',
          // The desktop app's own environment would make npm and vite run inside Electron.
          ELECTRON_RUN_AS_NODE: undefined,
        },
      },
      (err, stdout, stderr) => {
        if (err) {
          const tail = (stderr || stdout || err.message).trim().split('\n').slice(-12).join('\n');
          reject(new Error(`${cmd} ${args.join(' ')} failed:\n${tail}`));
        } else resolve(stdout.trim());
      },
    );
  });
}

const git = (args: string[], timeout = 20_000) => run('git', args, timeout);

/** The version in the checkout's package.json, read anew so it follows an update. */
function checkoutVersion(): string | undefined {
  try {
    return (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version?: string }).version;
  } catch {
    return undefined;
  }
}

async function checkGit(): Promise<UpdateStatus> {
  const base = { kind: 'git' as const, version: checkoutVersion(), available: false, commits: [], behind: 0, canApply: false, checkedAt: Date.now() };
  try {
    const current = await git(['rev-parse', '--short', 'HEAD']);
    const branch = await git(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (branch === 'HEAD') return { ...base, current, error: 'This copy of SynTeX isn\'t on a branch, so there\'s nothing to compare with.' };
    let upstream: string;
    try {
      upstream = await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    } catch {
      return { ...base, current, branch, error: `The branch "${branch}" isn't connected to a remote branch (git push -u), so there's nothing to compare with.` };
    }
    try {
      await git(['fetch', '--quiet', upstream.split('/')[0]], 60_000);
    } catch (e) {
      return { ...base, current, branch, error: `Couldn't reach the repository: ${(e as Error).message.split('\n').pop()}` };
    }
    const behind = Number(await git(['rev-list', '--count', 'HEAD..@{u}']));
    const ahead = Number(await git(['rev-list', '--count', '@{u}..HEAD']));
    const log = behind ? await git(['log', '--format=%h%x1f%s', '-n', '30', 'HEAD..@{u}']) : '';
    const commits = log
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [sha, subject] = l.split('\x1f');
        return { sha, subject };
      });
    let blockedBy: string | undefined;
    if (behind && ahead) {
      blockedBy = `This copy has ${ahead} commit${ahead === 1 ? '' : 's'} of its own that the new version doesn't have; update it with git in a terminal (git pull).`;
    } else if (behind) {
      const changed = (await git(['status', '--porcelain', '--untracked-files=no'])).split('\n').filter(Boolean);
      if (changed.length) {
        const names = changed.slice(0, 4).map((l) => l.slice(3));
        blockedBy = `SynTeX's own files have changes that aren't committed (${names.join(', ')}${changed.length > 4 ? ', …' : ''}). Commit or discard them, then update.`;
      }
    }
    return { ...base, current, branch, behind, commits, available: behind > 0, canApply: behind > 0 && !blockedBy, blockedBy };
  } catch (e) {
    return { ...base, current: '', error: `Couldn't check git status: ${(e as Error).message.split('\n').pop()}` };
  }
}

/** "v0.2.0" vs "v0.2.0-beta.1": compares major.minor.patch numerically; stable beats pre-release. */
export function newer(latest: string, current: string): boolean {
  const split = (v: string) => {
    const clean = v.replace(/^v/i, '').split('+')[0];
    const dash = clean.indexOf('-');
    const core = (dash >= 0 ? clean.slice(0, dash) : clean).split('.').map((x) => Number.parseInt(x, 10) || 0);
    const pre = dash >= 0 ? clean.slice(dash + 1).split('.') : null;
    return { core, pre };
  };
  const a = split(latest);
  const b = split(current);
  for (let i = 0; i < Math.max(a.core.length, b.core.length); i++) {
    const da = a.core[i] ?? 0;
    const db = b.core[i] ?? 0;
    if (da !== db) return da > db;
  }
  if (!a.pre && b.pre) return true;
  if (a.pre && !b.pre) return false;
  if (!a.pre && !b.pre) return false;
  for (let i = 0; i < Math.max(a.pre!.length, b.pre!.length); i++) {
    const pa = a.pre![i];
    const pb = b.pre![i];
    if (pa === undefined) return false;
    if (pb === undefined) return true;
    const na = /^\d+$/.test(pa) ? Number(pa) : null;
    const nb = /^\d+$/.test(pb) ? Number(pb) : null;
    if (na !== null && nb !== null) {
      if (na !== nb) return na > nb;
    } else if (pa !== pb) {
      return pa > pb;
    }
  }
  return false;
}

/**
 * This platform's files in a release: the installer people download, and the update feed
 * electron-updater reads before it downloads (latest.yml, latest-linux.yml). scripts/release.mjs
 * publishes each platform from its own computer, so for a while a release can lack one of them.
 */
const PLATFORM_FILES: Partial<Record<NodeJS.Platform, { name: string; installer: RegExp; feed?: string }>> = {
  win32: { name: 'Windows', installer: /\.exe$/i, feed: 'latest.yml' },
  linux: { name: 'Linux', installer: /\.AppImage$/i, feed: 'latest-linux.yml' },
  darwin: { name: 'macOS', installer: /\.(dmg|zip)$/i },
};

async function checkRelease(): Promise<UpdateStatus> {
  const current = process.env.SYNTEX_APP_VERSION ?? '0.0.0';
  const base = { kind: 'release' as const, current, version: current, available: false, commits: [], behind: 0, canApply: false, checkedAt: Date.now() };
  try {
    const res = await fetch(`https://api.github.com/repos/${RELEASE_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'SynTeX' },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) return { ...base, error: 'No published release was found to compare with.' };
    if (!res.ok) return { ...base, error: `GitHub answered ${res.status}.` };
    const r = (await res.json()) as { tag_name?: string; html_url?: string; assets?: { name?: string }[] };
    const latest = r.tag_name ?? '';
    if (!latest || !newer(latest, current)) return { ...base, latest };
    const names = (r.assets ?? []).map((a) => a.name ?? '');
    const platform = PLATFORM_FILES[process.platform];
    if (platform && !names.some((n) => platform.installer.test(n))) {
      // Published for another platform first: this one's installer follows.
      return { ...base, latest, url: r.html_url, pending: `SynTeX ${latest} is out, but not yet for ${platform.name}.` };
    }
    const hasFeed = !platform?.feed || names.includes(platform.feed);
    return { ...base, latest, url: r.html_url, available: true, canApply: !!installer && hasFeed };
  } catch {
    return { ...base, error: 'Couldn\'t reach GitHub to check for a new version.' };
  }
}

export async function checkForUpdates(force = false): Promise<UpdateStatus> {
  if (!force && cached && Date.now() - cached.checkedAt < CACHE_MS) return cached;
  if (checking) return checking;
  checking = (async () => {
    if (isGitCheckout()) cached = await checkGit();
    else if (process.env.SYNTEX_PACKAGED === '1') cached = await checkRelease();
    else cached = { kind: 'none', current: process.env.SYNTEX_APP_VERSION ?? '', version: process.env.SYNTEX_APP_VERSION, available: false, commits: [], behind: 0, canApply: false, checkedAt: Date.now(), error: 'This copy of SynTeX can\'t check for updates.' };
    return cached;
  })().finally(() => {
    checking = null;
  });
  return checking;
}

/**
 * Installs the update. In a git checkout: fast-forward, `npm install` if a package file changed,
 * rebuild; returns the new commit ids. In the installed app: downloads the new version, which is
 * installed when SynTeX restarts. Either way the caller restarts SynTeX.
 */
export async function applyUpdate(): Promise<{ from: string; to: string }> {
  if (applying) throw new HttpError(409, 'An update is already being installed.');
  applying = true;
  try {
    const s = await checkForUpdates(true);
    if (s.kind === 'release') {
      if (!s.available) throw new HttpError(400, s.error ?? 'SynTeX is already up to date.');
      if (!installer) throw new HttpError(400, 'This copy of SynTeX can\'t install updates itself; download the new version instead.');
      try {
        return { from: s.current, to: await installer.download() };
      } catch (e) {
        throw new HttpError(502, `Downloading the new version failed: ${(e as Error).message}`);
      }
    }
    if (s.kind !== 'git') throw new HttpError(400, 'This copy of SynTeX can\'t update itself.');
    if (!s.available) throw new HttpError(400, 'SynTeX is already up to date.');
    if (!s.canApply) throw new HttpError(409, s.blockedBy ?? 'This update can\'t be installed here.');
    const from = await git(['rev-parse', 'HEAD']);
    await git(['merge', '--ff-only', '--quiet', '@{u}'], 60_000);
    const to = await git(['rev-parse', 'HEAD']);
    const changed = (await git(['diff', '--name-only', from, to])).split('\n');
    try {
      if (changed.some((f) => /(^|\/)package(-lock)?\.json$/.test(f))) await run('npm', ['install', '--no-audit', '--no-fund'], 10 * 60_000);
      // The interface, and the desktop bundle that holds the server (launch.sh would rebuild these
      // at the next start too, but `npm run desktop` from a shortcut or the installed launcher
      // doesn't always go through it).
      await run('npm', ['run', 'build', '-w', 'web'], 5 * 60_000);
      if (existsSync(join(ROOT, 'desktop', 'build.mjs'))) await run('npm', ['run', 'bundle', '-w', 'desktop'], 5 * 60_000);
    } catch (e) {
      throw new HttpError(500, `The new version was downloaded, but preparing it failed. ${(e as Error).message}`);
    }
    return { from: from.slice(0, 7), to: to.slice(0, 7) };
  } finally {
    cached = null;
    applying = false;
  }
}
