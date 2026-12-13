import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyEdits, merge3, textEdits } from '../../../shared/merge.ts';
import { docIndex, editRequests, newSmartCharacters, readDoc, type DocsDocument, type DocsRequest } from './doctext.ts';

/** A Docs API document whose body holds `text` as one paragraph per line, as Docs returns it. */
export function docOf(text: string, revisionId = 'r1'): DocsDocument {
  const content: NonNullable<DocsDocument['body']>['content'] = [{ startIndex: 0, endIndex: 1 }];
  let i = 1;
  for (const line of (text + '\n').split('\n').slice(0, -1)) {
    const run = line + '\n';
    content.push({ startIndex: i, endIndex: i + run.length, paragraph: { elements: [{ startIndex: i, endIndex: i + run.length, textRun: { content: run } }] } });
    i += run.length;
  }
  return { revisionId, body: { content } };
}

/** Applies Docs requests to a Doc's text, the way Docs does (index 1 = first character). */
export function applyRequests(text: string, requests: DocsRequest[]): string {
  let body = text + '\n';
  for (const r of requests) {
    if ('deleteContentRange' in r) {
      const { startIndex, endIndex } = r.deleteContentRange.range;
      assert.ok(startIndex >= 1 && endIndex <= body.length, `delete ${startIndex}-${endIndex} is outside the body (${body.length})`);
      body = body.slice(0, startIndex - 1) + body.slice(endIndex - 1);
    } else {
      const at = r.insertText.location.index - 1;
      assert.ok(at >= 0 && at < body.length, `insert at ${at + 1} is outside the body`);
      body = body.slice(0, at) + r.insertText.text + body.slice(at);
    }
  }
  return body.slice(0, -1);
}

test('Doc text: paragraphs joined, final newline dropped, soft line breaks become newlines', () => {
  assert.equal(readDoc(docOf('a\nb')).text, 'a\nb');
  assert.equal(readDoc(docOf('a\nb\n')).text, 'a\nb\n');
  assert.equal(readDoc(docOf('')).text, '');
  const soft: DocsDocument = {
    revisionId: 'x',
    body: { content: [{ startIndex: 1, endIndex: 8, paragraph: { elements: [{ startIndex: 1, endIndex: 8, textRun: { content: 'ab\u000bcd\n' } }] } }] },
  };
  assert.equal(readDoc(soft).text, 'ab\ncd');
  // Contiguous runs collapse into one index segment
  assert.equal(readDoc(docOf('x\ny\nz')).segments.length, 1);
});

test('Doc indices are UTF-16 units: Turkish letters count one, emoji two', () => {
  const text = 'Şekil 😀 ğüç\nikinci';
  const d = readDoc(docOf(text));
  assert.equal(d.text, text);
  assert.equal(docIndex(d, 0), 1);
  assert.equal(docIndex(d, text.indexOf('ğ')), 1 + 'Şekil 😀 '.length);
  assert.equal('Şekil 😀 '.length, 9); // the emoji is two units
  assert.equal(docIndex(d, text.length), 1 + text.length);
});

test('Doc text with an image in the middle: indices skip it', () => {
  const doc: DocsDocument = {
    revisionId: 'x',
    body: {
      content: [
        {
          startIndex: 1,
          endIndex: 7,
          paragraph: {
            elements: [
              { startIndex: 1, endIndex: 3, textRun: { content: 'ab' } },
              { startIndex: 3, endIndex: 4 }, // inline image
              { startIndex: 4, endIndex: 7, textRun: { content: 'cd\n' } },
            ],
          },
        },
      ],
    },
  };
  const d = readDoc(doc);
  assert.equal(d.text, 'abcd');
  assert.equal(docIndex(d, 2), 4);
  assert.equal(docIndex(d, 4), 6);
});

test('edits → batchUpdate requests, last first, reproduce the new text', () => {
  const cases: [string, string][] = [
    ['Merhaba dünya\nikinci satır\n', 'Merhaba güzel dünya\nikinci satır\nüçüncü\n'],
    ['a\nb\nc', 'c'],
    ['', 'yeni dosya\n'],
    ['silinecek\n', ''],
    ['emoji 😀 burada\n', 'emoji 😃 burada\n'],
    ['\\section{Giriş}\nMoS$_2$ is.\n\\cite{a}\n', '\\section{Introduction}\nMoS$_2$ is a TMD.\n\\cite{a,b}\n'],
    ['x\r\ny', 'x\ny'],
  ];
  for (const [a, b] of cases) {
    const d = readDoc(docOf(a));
    const reqs = editRequests(d, b);
    assert.equal(applyRequests(a, reqs), b.replace(/\r/g, ''), JSON.stringify([a, b]));
    const starts = reqs.map((r) => ('deleteContentRange' in r ? r.deleteContentRange.range.startIndex : r.insertText.location.index));
    assert.deepEqual(starts, [...starts].sort((x, y) => y - x), 'requests run from the end to the start');
  }
  // Only the changed word is sent, not the whole line.
  const reqs = editRequests(readDoc(docOf('The sample was annealed.')), 'The samples was annealed.');
  assert.deepEqual(reqs, [{ insertText: { location: { index: 11 }, text: 's' } }]);
});

test('text edits never split an emoji', () => {
  const e = textEdits('a😀b', 'a😃b');
  assert.equal(e.length, 1);
  assert.equal(e[0].to - e[0].from, 2);
  assert.equal(applyEdits('a😀b', e), 'a😃b');
});

test('three-way merge: separate changes combine, overlapping ones keep the local text', () => {
  const base = 'one\ntwo\nthree\nfour\n';
  assert.deepEqual(merge3(base, 'ONE\ntwo\nthree\nfour\n', 'one\ntwo\nthree\nFOUR\n'), { text: 'ONE\ntwo\nthree\nFOUR\n', conflicts: 0 });
  // Same line, different words: merged word by word
  assert.deepEqual(merge3('the red fox jumps\n', 'the big red fox jumps\n', 'the red fox leaps\n'), { text: 'the big red fox leaps\n', conflicts: 0 });
  // Same word changed on both sides: local wins, counted
  const m = merge3('color: red\n', 'color: blue\n', 'color: green\n');
  assert.equal(m.text, 'color: blue\n');
  assert.equal(m.conflicts, 1);
  // Insertions at the same place from both sides
  const ins = merge3('a\nc\n', 'a\nb1\nc\n', 'a\nb2\nc\n');
  assert.equal(ins.conflicts, 1);
  assert.equal(ins.text, 'a\nb1\nc\n');
  // Identical changes aren't conflicts
  assert.deepEqual(merge3('x\n', 'y\n', 'y\n'), { text: 'y\n', conflicts: 0 });
  // Deletion on one side, edit elsewhere on the other
  assert.deepEqual(merge3('a\nb\nc\nd\n', 'a\nc\nd\n', 'a\nb\nc\nD\n'), { text: 'a\nc\nD\n', conflicts: 0 });
});

test('typographic characters that arrive from Docs are found by line', () => {
  assert.deepEqual(newSmartCharacters('a "quote"\nb -- c\n', 'a \u201cquote\u201d\nb -- c\n'), [1]);
  assert.deepEqual(newSmartCharacters('x\ny\n', 'x\ny \u2014 z\nw\u2026\n'), [2, 3]);
  // Already there before: not reported again
  assert.deepEqual(newSmartCharacters('G\u00fczel \u201cmetin\u201d\n', 'G\u00fczel \u201cmetin\u201d ve fazlas\u0131\n'), []);
});
