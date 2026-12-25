// Reading and writing the project's text files.
//
// SynTeX works with UTF-8 text and \n line ends. Files made elsewhere may be otherwise: old Windows
// editors save Turkish text as Windows-1254, PowerShell writes UTF-16, and many files end their lines
// with \r\n. Reading turns all of them into ordinary text; writing keeps the file's line ends, and
// keeps the original bytes of a file that wasn't UTF-8 in .syntex/trash before it becomes UTF-8
// (which is what Tectonic reads).
import { isUtf8 } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/** \n line ends only (the editor's; it also takes a lone \r for a line end) */
export const toLF = (s: string) => s.replace(/\r\n?/g, '\n');

const isUtf16 = (b: Buffer) => b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff));

/** The text in a file's bytes: UTF-8, UTF-16 with its byte order mark, else Windows-1254 (Turkish; nearly the same as Western European). */
export function decodeText(buf: Buffer): string {
  if (isUtf16(buf)) return new TextDecoder(buf[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(buf);
  return isUtf8(buf) ? buf.toString('utf8') : new TextDecoder('windows-1254').decode(buf);
}

/** Whether most lines end with \r\n */
export function usesCRLF(text: string): boolean {
  let crlf = 0;
  let lf = 0;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) {
    if (text[i - 1] === '\r') crlf++;
    else lf++;
  }
  return crlf > lf;
}

/** A text file as the editor sees it: decoded, with \n line ends. */
export const readTextFile = async (full: string) => toLF(decodeText(await readFile(full)));
export const readTextFileSync = (full: string) => toLF(decodeText(readFileSync(full)));

/**
 * Writes a text file of the project in `dir`, without a pause in between, so nothing else in this
 * process can write it meanwhile. An existing file keeps its line ends unless `crlf` says otherwise.
 */
export function writeTextFile(dir: string, rel: string, text: string, crlf?: boolean, existingBuf?: Buffer | null) {
  const full = join(dir, rel);
  const old = existingBuf !== undefined ? existingBuf : existsSync(full) ? readFileSync(full) : null;
  if (old && !isUtf8(old)) {
    const trash = join(dir, '.syntex', 'trash');
    mkdirSync(trash, { recursive: true });
    writeFileSync(join(trash, `${new Date().toISOString().replace(/[:.]/g, '-')}_${rel.replace(/[\\/]/g, '__')}`), old);
  }
  mkdirSync(dirname(full), { recursive: true });
  const lf = toLF(text);
  const out = (crlf ?? (!!old && usesCRLF(decodeText(old)))) ? lf.replace(/\n/g, '\r\n') : lf;
  const tmp = join(dirname(full), `.${basename(full)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, out, 'utf8');
    renameSync(tmp, full);
  } catch (err) {
    rmSync(tmp, { force: true });
    // Windows Defender/indexers can transiently lock the destination during rename; fall back to in-place write.
    if (process.platform === 'win32') writeFileSync(full, out, 'utf8');
    else throw err;
  }
}
