const assert = require('node:assert');
const { test } = require('node:test');

const layout = async (commits) => {
  const { Graph } = await import('../media/graph.js');
  const graph = new Graph();
  return commits.map(([sha, ...parents]) => graph.add({ sha, parents }));
};

test('a straight history uses one lane and one colour', async () => {
  const rows = await layout([['c', 'b'], ['b', 'a'], ['a']]);
  assert.deepEqual(rows.map(({ lane, color }) => [lane, color]), [[0, 0], [0, 0], [0, 0]]);
});

test('a merged branch gets its own lane and joins at the fork', async () => {
  const [merge, feature, main, base] = await layout([['m', 'b', 'f'], ['f', 'a'], ['b', 'a'], ['a']]);
  assert.deepEqual(merge.down.map(({ lane }) => lane), [0, 1]);
  assert.equal(feature.lane, 1);
  assert.equal(main.lane, 0);
  assert.deepEqual(base.up.map(({ lane }) => lane), [0, 1]);
  assert.deepEqual(base.down, []);
});

test('lines never break between rows', async () => {
  const commits = Array.from({ length: 300 }, (_, i) => [i, i + 1, ...(i % 3 ? [] : [i + 7]), ...(i % 11 ? [] : [i + 20])].filter((id, index) => !index || id < 300));
  const rows = await layout(commits);
  const lanes = (parts) => [...new Set(parts.map(({ lane, color }) => `${lane}:${color}`))].sort();
  for (let i = 1; i < rows.length; i++) {
    assert.deepEqual(lanes([...rows[i].through, ...rows[i].up]), lanes([...rows[i - 1].through, ...rows[i - 1].down]));
  }
});
