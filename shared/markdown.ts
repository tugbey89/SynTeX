/** The small part of Markdown that AI answers use. Anything else stays as plain text. */

export type Block =
  | { t: 'p' | 'heading' | 'code' | 'math'; text: string }
  | { t: 'item'; text: string; marker: string; depth: number };

export type Inline = { t: 'text' | 'code' | 'bold' | 'italic'; text: string } | { t: 'math'; text: string; display: boolean };

/** Also takes an answer still being written: an unclosed code block runs to the end. */
export function parseMarkdown(src: string): Block[] {
  const out: Block[] = [];
  const lines = src.replace(/\r/g, '').split('\n');
  let open: { t: 'p' | 'item'; text: string } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(line);
    // CommonMark: backtick fence info strings cannot contain backticks (avoids swallowing inline ```foo```).
    if (fence && !(fence[2][0] === '`' && fence[3].includes('`'))) {
      const body: string[] = [];
      const close = new RegExp(`^\\s*${fence[2][0]}{${fence[2].length},}\\s*$`);
      for (i++; i < lines.length && !close.test(lines[i]); i++) {
        // A block inside a list item is indented with it
        body.push(lines[i].startsWith(fence[1]) ? lines[i].slice(fence[1].length) : lines[i]);
      }
      out.push({ t: 'code', text: body.join('\n') });
      open = null;
      continue;
    }
    const math = /^\s*(\$\$|\\\[)/.exec(line);
    if (math) {
      const end = math[1] === '$$' ? '$$' : '\\]';
      const firstRest = line.slice(math[0].length);
      const inlineClose = firstRest.indexOf(end);
      // Only treat as block math if there is no trailing prose after an inline closing delimiter on the same line.
      if (inlineClose < 0 || !firstRest.slice(inlineClose + end.length).trim()) {
        const rest = [firstRest, ...lines.slice(i + 1)];
        const n = rest.findIndex((l) => l.trimEnd().endsWith(end));
        if (n >= 0) {
          out.push({ t: 'math', text: rest.slice(0, n + 1).join('\n').trimEnd().slice(0, -end.length) });
          i += n;
          open = null;
          continue;
        }
      }
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const item = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/.exec(line);
    if (!line.trim()) open = null;
    else if (heading) {
      out.push({ t: 'heading', text: heading[1] });
      open = null;
    } else if (item) {
      const b = { t: 'item' as const, text: item[3], marker: /\d/.test(item[2]) ? item[2] : '•', depth: Math.min(4, Math.floor(item[1].length / 2)) };
      out.push(b);
      open = b;
    } else if (open) open.text += `\n${line.trim()}`;
    else {
      const b = { t: 'p' as const, text: line.trim() };
      out.push(b);
      open = b;
    }
  }
  return out;
}

// Links to the project's files (agents write them as [main.tex](file:///…)) show as the file's name.
// Code first, so "$" and "*" inside it mean nothing. A "$" next to a space or before a digit's
// price ("$4 / $20") doesn't delimit math.
const INLINE =
  /(`+)([\s\S]*?[^`])\1(?!`)|\$\$([\s\S]+?)\$\$|\\\(([\s\S]+?)\\\)|(?<![\\$])\$(?![\s$])((?:\\[\s\S]|[^$\\])*?)(?<!\s)\$(?![\d$])|\*\*(?=\S)([\s\S]*?\S)\*\*|(?<![\w*])\*(?=[^\s*])([^*]*[^\s*])\*(?![\w*])|(?<!\\\w*)\[([^[\]\n]+)\]\((?!https?:)[^()\s]+\)/g;

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let at = 0;
  for (const m of s.matchAll(INLINE)) {
    if (m.index > at) out.push({ t: 'text', text: s.slice(at, m.index) });
    if (m[2] !== undefined) out.push({ t: 'code', text: m[2].trim() || m[2] });
    else if (m[3] !== undefined) out.push({ t: 'math', text: m[3], display: true });
    else if (m[4] !== undefined || m[5] !== undefined) out.push({ t: 'math', text: m[4] ?? m[5], display: false });
    else if (m[6] !== undefined) out.push({ t: 'bold', text: m[6] });
    else if (m[7] !== undefined) out.push({ t: 'italic', text: m[7] });
    else out.push({ t: 'code', text: m[8].replace(/`/g, '') });
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push({ t: 'text', text: s.slice(at) });
  return out;
}
