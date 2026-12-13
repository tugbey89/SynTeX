// Runs after `npm install`: npm unpacks node-pty's prebuilt macOS `spawn-helper` without the
// executable bit, so the terminal can't start a shell on macOS ("posix_spawnp failed"), and the
// packaged app would ship it that way too. Sets the bit; does nothing if node-pty isn't installed.
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

let dir;
try {
  dir = dirname(createRequire(import.meta.url).resolve('node-pty/package.json'));
} catch {
  process.exit(0);
}
const prebuilds = join(dir, 'prebuilds');
const folders = existsSync(prebuilds) ? readdirSync(prebuilds).filter((d) => d.startsWith('darwin-')).map((d) => join(prebuilds, d)) : [];
for (const folder of [...folders, join(dir, 'build', 'Release')]) {
  const helper = join(folder, 'spawn-helper');
  if (existsSync(helper)) chmodSync(helper, 0o755);
}
