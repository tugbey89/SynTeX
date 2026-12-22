// Writing SynTeX's own settings files (keys, linked folders, project settings …).
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

let seq = 0;

/**
 * Writes JSON to a temporary file and puts it in place of the old one, so a crash or a full disk
 * never leaves half a file. An existing file that can't be read as JSON (edited by hand, damaged) is
 * read as empty elsewhere, so writing would lose what's in it: it's kept as `<file>.unreadable`.
 */
export async function writeJson(file: string, data: unknown, mode = 0o600) {
  await mkdir(dirname(file), { recursive: true });
  const old = await readFile(file, 'utf8').catch(() => null);
  if (old?.trim()) {
    try {
      JSON.parse(old);
    } catch {
      await copyFile(file, `${file}.unreadable`).catch(() => {});
    }
  }
  const tmp = `${file}.${process.pid}-${++seq}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { mode });
    // On Windows a virus scanner or indexer may hold the old file for a moment.
    for (let i = 0; ; i++) {
      try {
        await rename(tmp, file);
        return;
      } catch (e) {
        if (i >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
        await new Promise((r) => setTimeout(r, 20 * 2 ** i));
      }
    }
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}
