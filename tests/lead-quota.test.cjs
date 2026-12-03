const test = require('node:test');
const assert = require('node:assert/strict');
const { createLeadLimiter } = require('../lead-quota');

test('one source has ten submissions and an expired window recovers quota', () => {
  const limited = createLeadLimiter();
  for (let i = 0; i < 10; i++) assert.equal(limited('source-a', 0), false);
  assert.equal(limited('source-a', 10), true);
  assert.equal(limited('source-b', 10), false);
  assert.equal(limited('source-a', 3600000), false);
});

test('total accepted work is capped across distinct sources', () => {
  const limited = createLeadLimiter();
  for (let i = 0; i < 60; i++) assert.equal(limited('source-' + i, 0), false);
  assert.equal(limited('new-source', 10), true);
  assert.equal(limited('new-source', 3600000), false);
});

test('denied attempts do not extend a source window', () => {
  const limited = createLeadLimiter();
  for (let i = 0; i < 10; i++) assert.equal(limited('source-a', 0), false);
  for (let i = 0; i < 20; i++) assert.equal(limited('source-a', 3599999), true);
  assert.equal(limited('source-a', 3600000), false);
});
