import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cancelPick, finishPick, pickRequest, pickResult, startPick } from './pick.ts';

test('choosing from Drive in the browser: request, report, collect once', () => {
  const id = startPick({ kind: 'folder' });
  assert.deepEqual(pickRequest(id), { kind: 'folder' });
  assert.equal(pickResult(id), null, 'still waiting');

  finishPick(id, [
    { id: 'folder-1', name: 'SynTeX – paper', mimeType: 'application/vnd.google-apps.folder' },
    { id: 'folder-2', name: 'other', mimeType: 'application/vnd.google-apps.folder' },
  ]);
  assert.throws(() => finishPick(id, []), /already made/, 'only one answer');
  assert.throws(() => pickRequest(id), /already made/);
  assert.deepEqual(pickResult(id), [{ id: 'folder-1', name: 'SynTeX – paper', mimeType: 'application/vnd.google-apps.folder' }], 'one folder');
  assert.throws(() => pickResult(id), /expired/, 'forgotten once collected');
});

test('choosing files: parent kept, bad ids dropped, cancel and unknown ids', () => {
  const id = startPick({ kind: 'files', parent: 'abc_DEF-1' });
  assert.deepEqual(pickRequest(id), { kind: 'files', parent: 'abc_DEF-1' });
  finishPick(id, [{ id: 'f1', name: 'main.tex', mimeType: 'x' }, { id: '../evil', name: 'x' }, null, 'junk']);
  assert.deepEqual(pickResult(id)?.map((d) => d.id), ['f1']);

  assert.equal(pickRequest(startPick({ kind: 'files', parent: 'a/b' })).parent, undefined, 'odd parent ignored');

  const cancelled = startPick({ kind: 'folder' });
  finishPick(cancelled, []);
  assert.deepEqual(pickResult(cancelled), [], 'cancelled in the browser');

  const abandoned = startPick({ kind: 'folder' });
  cancelPick(abandoned);
  assert.throws(() => pickRequest(abandoned), /expired/);
  assert.throws(() => pickResult('made-up'), /expired/);
});
