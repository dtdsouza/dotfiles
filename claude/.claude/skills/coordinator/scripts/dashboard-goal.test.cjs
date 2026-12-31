const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseGoal, buildItem } = require('./dashboard.cjs');

test('reads the goal under ## Goal and under # Goal', () => {
  assert.equal(parseGoal('## Goal\nShip the map.\n\nMore.\n\n## Context\nx'), 'Ship the map.');
  assert.equal(parseGoal('# Goal\n\nShip the map.\n\n# Context\nx'), 'Ship the map.');
  assert.equal(parseGoal('# Map task\n\n## Goal\nShip the map.\n'), 'Ship the map.');
});

test('stops at the next heading and falls back to the title', () => {
  assert.equal(parseGoal('# Goal\n## Context\nNot this.\n'), '');
  assert.equal(parseGoal('# Review the map\n\nText'), 'Review the map');
});

test('an item carries its group', () => {
  const item = buildItem({ meta: { id: 'x', name: 'x', createdAt: '2026-12-01T10:00:00Z' }, phase: '', notes: [], goal: '' }, undefined, { group: 'shop', label: 'Shop', source: 'prefix', confirmed: false, color: 205 });
  assert.deepEqual([item.groupId, item.groupLabel, item.groupSource, item.groupConfirmed, item.groupColor], ['shop', 'Shop', 'prefix', false, 205]);
});
