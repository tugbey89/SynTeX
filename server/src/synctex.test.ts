import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forwardSearch, inverseSearch, parseSynctex } from './synctex.ts';

const SP = (65536 * 72.27) / 72; // sp per bp
const n = (bp: number) => Math.round(bp * SP); // SyncTeX writes integer sp

// Two text lines: line 5 (main.tex) and line 2 (sections/a.tex); 131 is a package file (unnamed)
const sample = `SyncTeX Version:1
Input:1:/p/main.tex
Input:7:/p/sections/a.tex
Input:131:
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
!100
{1
[131,1:0,0:${n(612)},${n(792)},0
(1,5:${n(72)},${n(100)}:${n(300)},${n(8)},${n(2)}
g1,5:${n(80)},${n(100)}
g1,6:${n(200)},${n(100)}
)
(7,2:${n(72)},${n(120)}:${n(300)},${n(8)},${n(2)}
g7,2:${n(90)},${n(120)}
)
]
}1
Postamble:
`;

test('SyncTeX: inputs become paths relative to the project', () => {
  const d = parseSynctex(sample, '/p');
  assert.deepEqual([...d.inputs.entries()], [
    [1, 'main.tex'],
    [7, 'sections/a.tex'],
  ]);
});

test('SyncTeX: inputs under the project folder\'s other name (its real path) count too', () => {
  // macOS: SynTeX knows the folder as /var/…, TeX records /private/var/…
  assert.equal(parseSynctex(sample, '/var/p').inputs.size, 0);
  assert.deepEqual([...parseSynctex(sample, ['/var/p', '/p']).inputs.values()], ['main.tex', 'sections/a.tex']);
});

test('SyncTeX: PDF → source gives the line of the node left of the click', () => {
  const d = parseSynctex(sample, '/p');
  assert.deepEqual(inverseSearch(d, 1, 100, 97), { file: 'main.tex', line: 5 });
  assert.deepEqual(inverseSearch(d, 1, 250, 97), { file: 'main.tex', line: 6 });
  assert.deepEqual(inverseSearch(d, 1, 150, 118), { file: 'sections/a.tex', line: 2 });
  // Margin: nearest line
  assert.deepEqual(inverseSearch(d, 1, 20, 125), { file: 'sections/a.tex', line: 2 });
  assert.equal(inverseSearch(d, 2, 10, 10), null);
});

test('SyncTeX: source → PDF gives the line box, or the next line if missing', () => {
  const d = parseSynctex(sample, '/p');
  const [b] = forwardSearch(d, 'sections/a.tex', 2);
  assert.equal(b.page, 1);
  assert.ok(Math.abs(b.x - 72) < 0.01 && Math.abs(b.y - 112) < 0.01 && Math.abs(b.w - 300) < 0.01 && Math.abs(b.h - 10) < 0.01);
  assert.equal(forwardSearch(d, 'main.tex', 3)[0].y, b.y - 20); // no 3 → 5
  assert.deepEqual(forwardSearch(d, 'yok.tex', 1), []);
});
