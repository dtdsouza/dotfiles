const { test } = require('node:test');
const assert = require('node:assert/strict');
const { findNoteRefs } = require('./dashboard-files-index.cjs');

test('a brace list with many combinations stays plain text instead of growing without limit', () => {
  assert.equal(findNoteRefs('~/r/report.{md,html}')[0].candidates.length, 2);
  assert.deepEqual(findNoteRefs(`~/r/${'{a,b}'.repeat(22)}.html`), []);
});
