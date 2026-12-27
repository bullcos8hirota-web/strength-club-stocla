// Google ドライブ同期の統合（マージ）規則の単体テスト（ブラウザなし）。
const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeData, canonical } = require('../sync.js');

const T0 = '1970-01-01T00:00:00.000Z';
function data(over) {
  return Object.assign({
    schemaVersion: 2,
    updatedAt: T0,
    nextWorkout: 'A',
    nextWorkoutUpdatedAt: T0,
    exercises: {
      squat: { id: 'squat', weight: 60, failCount: 0, updatedAt: T0 },
      bench: { id: 'bench', weight: 50, failCount: 0, updatedAt: T0 },
    },
    history: [],
    deletedIds: {},
  }, over);
}
const rec = (id, date) => ({ id, date, workoutType: 'A', note: '', exercises: [] });

test('記録は id の和集合で、日付の新しい順', () => {
  const l = data({ history: [rec(1, '2026-12-01T12:00:00.000Z'), rec(3, '2026-12-03T12:00:00.000Z')] });
  const r = data({ history: [rec(2, '2026-12-02T12:00:00.000Z'), rec(1, '2026-12-01T12:00:00.000Z')] });
  const m = mergeData(l, r);
  assert.deepEqual(m.history.map((h) => h.id), [3, 2, 1]);
});

test('削除は tombstone で伝わり、片方にだけ残っていても消える', () => {
  const l = data({ history: [rec(1, '2026-12-01T12:00:00.000Z')], deletedIds: { 2: '2026-12-05T00:00:00.000Z' } });
  const r = data({ history: [rec(2, '2026-12-02T12:00:00.000Z'), rec(1, '2026-12-01T12:00:00.000Z')], deletedIds: { 9: '2026-12-04T00:00:00.000Z' } });
  const m = mergeData(l, r);
  assert.deepEqual(m.history.map((h) => h.id), [1]);
  assert.deepEqual(Object.keys(m.deletedIds), ['2', '9']);
});

test('種目の設定と nextWorkout は updatedAt が新しい側。同じなら端末側', () => {
  const l = data({
    nextWorkout: 'B', nextWorkoutUpdatedAt: '2026-12-01T00:00:00.000Z',
    exercises: { squat: { id: 'squat', weight: 65, updatedAt: '2026-12-10T00:00:00.000Z' }, bench: { id: 'bench', weight: 52.5, updatedAt: T0 } },
  });
  const r = data({
    nextWorkout: 'A', nextWorkoutUpdatedAt: '2026-12-02T00:00:00.000Z',
    exercises: { squat: { id: 'squat', weight: 62.5, updatedAt: '2026-12-09T00:00:00.000Z' }, bench: { id: 'bench', weight: 55, updatedAt: '2026-12-01T00:00:00.000Z' } },
  });
  const m = mergeData(l, r);
  assert.equal(m.exercises.squat.weight, 65);
  assert.equal(m.exercises.bench.weight, 55);
  assert.equal(m.nextWorkout, 'A');
  const tie = mergeData(data({ nextWorkout: 'B' }), data({ nextWorkout: 'A' }));
  assert.equal(tie.nextWorkout, 'B');
});

test('統合は何度やっても同じ（冪等・順番によらない記録の集合）', () => {
  const l = data({ history: [rec(1, '2026-12-01T12:00:00.000Z')], deletedIds: { 5: '2026-12-05T00:00:00.000Z' } });
  const r = data({ history: [rec(2, '2026-12-02T12:00:00.000Z'), rec(5, '2026-12-03T12:00:00.000Z')] });
  const m1 = mergeData(l, r);
  assert.equal(canonical(mergeData(m1, r)), canonical(m1));
  assert.equal(canonical(mergeData(m1, m1)), canonical(m1));
  assert.deepEqual(mergeData(r, l).history.map((h) => h.id), m1.history.map((h) => h.id));
});
