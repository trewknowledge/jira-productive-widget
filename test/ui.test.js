import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatClock, formatMinutes, parseMinutes } from '../ui/src/time.js';
import { groupByBudget, resolveLast } from '../ui/src/services.js';

test('reads the ways people type time', () => {
  for (const [text, minutes] of [['1h 30m', 90], ['1h30', 90], ['1H30M', 90], ['90m', 90], ['1:30', 90], ['1.5', 90], ['1,5', 90], ['.5h', 30], ['2', 120], ['0:45', 45]]) {
    assert.equal(parseMinutes(text), minutes, text);
  }
  for (const text of ['', 'abc', '1:75', '-1', '1h30x', '1.5m']) assert.ok(Number.isNaN(parseMinutes(text)), text);
});

test('formats time', () => {
  assert.deepEqual([0, 45, 60, 90].map(formatMinutes), ['0m', '45m', '1h', '1h 30m']);
  assert.equal(formatClock(3725000), '1:02:05');
});

const svc = (id, name, budget, start, end) => ({ id, name, section: null, budget: { id: budget, name: budget, start, end } });
const dec = svc('1', 'Dev', 'Acme (2026/12)', '2026-12-01', '2026-12-31');
const jan = svc('2', 'Dev', 'Acme (2027/01)', '2027-01-01', '2027-01-31');
const birch = svc('3', 'Dev', 'Birch (2027/01)', '2027-01-01', '2027-01-31');
const last = { serviceId: '1', service: 'Dev', budget: 'Acme (2026/12)' };

test('moves a remembered service to the new month, for the same client only', () => {
  assert.equal(resolveLast([dec, jan, birch], last, '2026-12-20').id, '1');
  assert.equal(resolveLast([dec, jan, birch], last, '2027-01-04').id, '2');
  assert.equal(resolveLast([dec, birch], last, '2027-01-04'), null);
  assert.equal(resolveLast([jan, { ...jan, id: '9' }], last, '2027-01-04'), null, 'two matches: let the person choose');
  assert.equal(resolveLast([dec], null, '2026-12-20'), null);
});

test('search matches words across budget and service', () => {
  const groups = groupByBudget([dec, jan, birch], 'dev acme');
  assert.deepEqual(groups.map((g) => g.name), ['Acme (2026/12)', 'Acme (2027/01)']);
});

test('nests sections inside their budget and leaves the rest loose', () => {
  const inBuild = { ...dec, id: '7', name: 'QA', section: 'Build' };
  const [acme] = groupByBudget([dec, inBuild, { ...inBuild, id: '8', name: 'Design' }], '');
  assert.deepEqual(acme.services.map((s) => s.name), ['Dev']);
  assert.deepEqual(acme.sections.map((x) => [x.name, x.services.map((s) => s.name)]), [['Build', ['QA', 'Design']]]);
  assert.equal(groupByBudget([dec, inBuild], 'build')[0].services.length, 0);
});
