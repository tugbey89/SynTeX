import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffWords } from '../../../shared/diff.ts';
import { compareLatex } from './features.ts';

test('kelime farkı: değişmeyen kısımlar korunur, değişen kelimeler işaretlenir', () => {
  const ops = diffWords('The sample were annealed at 300 K.', 'The samples were annealed at 300 K.');
  assert.deepEqual(ops, [
    { op: 'eq', text: 'The ' },
    { op: 'del', text: 'sample' },
    { op: 'ins', text: 'samples' },
    { op: 'eq', text: ' were annealed at 300 K.' },
  ]);
  const joined = (o: typeof ops, skip: string) => o.filter((x) => x.op !== skip).map((x) => x.text).join('');
  const a = 'MoS$_2$ shows strong PL~\\cite{mak2010}.\nSecond line.';
  const b = 'Monolayer MoS$_2$ exhibits strong photoluminescence~\\cite{mak2010}.\nSecond line here.';
  const d = diffWords(a, b);
  assert.equal(joined(d, 'ins'), a);
  assert.equal(joined(d, 'del'), b);
});

test('LaTeX karşılaştırma: kaybolan atıf, etiket ve formül uyarılır', () => {
  const before = 'As shown in Fig.~\\ref{fig:pl}, $E_A$ shifts~\\cite{a,b}.\\label{eq:x}';
  assert.deepEqual(compareLatex(before, before), []);
  const w = compareLatex(before, 'As shown in Fig.~\\ref{fig:pl}, the energy shifts~\\cite{a,c}.');
  assert.ok(w.some((x) => x.includes('Kaybolan atıf: b')));
  assert.ok(w.some((x) => x.includes('Eklenen atıf: c')));
  assert.ok(w.some((x) => x.includes('Kaybolan etiket: eq:x')));
  assert.ok(w.some((x) => x.includes('$E_A$')));
});

test('kelime farkı: boşlukla ayrılmış değişiklikler tek blokta birleşir', () => {
  const ops = diffWords('Bu calismada sonuc onemli.', 'In this work the result is important.');
  assert.deepEqual(ops.map((o) => o.op), ['del', 'ins', 'eq']);
  assert.equal(ops[0].text, 'Bu calismada sonuc onemli');
  assert.equal(ops[1].text, 'In this work the result is important');
});
