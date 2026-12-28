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

const BASIC = { order: ['A', 'B'], items: { A: ['squat', 'bench', 'deadlift'], B: ['squat', 'ohp', 'deadlift'] } };
const CUSTOM = { order: ['A', 'B', 'C'], items: { A: ['squat', 'bench', 'deadlift', 'chinup'], B: ['squat', 'ohp', 'deadlift'], C: ['squat', 'clean'] } };

test('組み合わせ（workouts）は workoutsUpdatedAt が新しい側。同じなら端末側', () => {
  const l = data({ workouts: BASIC, workoutsUpdatedAt: '2026-12-20T00:00:00.000Z' });
  const r = data({ workouts: CUSTOM, workoutsUpdatedAt: '2026-12-21T00:00:00.000Z' });
  const m = mergeData(l, r);
  assert.deepEqual(m.workouts, CUSTOM);
  assert.equal(m.workoutsUpdatedAt, '2026-12-21T00:00:00.000Z');
  // 逆向きでも新しい側
  assert.deepEqual(mergeData(r, l).workouts, CUSTOM);
  // 端末側が新しければ端末側
  const m2 = mergeData(data({ workouts: CUSTOM, workoutsUpdatedAt: '2026-12-22T00:00:00.000Z' }), data({ workouts: BASIC, workoutsUpdatedAt: '2026-12-21T00:00:00.000Z' }));
  assert.deepEqual(m2.workouts, CUSTOM);
  // 同じ時刻（どちらも初期値）なら端末側
  assert.deepEqual(mergeData(data({ workouts: CUSTOM, workoutsUpdatedAt: T0 }), data({ workouts: BASIC, workoutsUpdatedAt: T0 })).workouts, CUSTOM);
  // 片側にしかない（古い版が書いたファイル）ならそれを使う
  assert.deepEqual(mergeData(data({ workouts: CUSTOM, workoutsUpdatedAt: '2026-12-22T00:00:00.000Z' }), data()).workouts, CUSTOM);
  assert.deepEqual(mergeData(data(), data({ workouts: CUSTOM, workoutsUpdatedAt: '2026-12-22T00:00:00.000Z' })).workouts, CUSTOM);
  // 冪等
  assert.equal(canonical(mergeData(m, r)), canonical(m));
});

test('採った組み合わせにない次回（消した C など）は最初のワークアウトにする', () => {
  const l = data({ nextWorkout: 'C', nextWorkoutUpdatedAt: '2026-12-20T00:00:00.000Z', workouts: CUSTOM, workoutsUpdatedAt: '2026-12-19T00:00:00.000Z' });
  const r = data({ nextWorkout: 'B', nextWorkoutUpdatedAt: '2026-12-18T00:00:00.000Z', workouts: BASIC, workoutsUpdatedAt: '2026-12-21T00:00:00.000Z' });
  const m = mergeData(l, r);
  assert.deepEqual(m.workouts, BASIC);
  assert.equal(m.nextWorkout, 'A');
  // 次回が新しい組み合わせにあれば、そのまま
  assert.equal(mergeData(data({ nextWorkout: 'B', nextWorkoutUpdatedAt: '2026-12-20T00:00:00.000Z', workouts: BASIC }), r).nextWorkout, 'B');
});

test('種目マスタに増えた chinup も統合で落ちない', () => {
  const chin = { id: 'chinup', short: 'CU', weight: 5, bodyweight: true, sets: 3, reps: 10, updatedAt: '2026-12-25T00:00:00.000Z' };
  const l = data({ exercises: Object.assign({}, data().exercises, { chinup: chin }) });
  const r = data(); // chinup を知らない古い版のファイル
  assert.deepEqual(mergeData(l, r).exercises.chinup, chin);
  assert.deepEqual(mergeData(r, l).exercises.chinup, chin);
  assert.deepEqual(Object.keys(mergeData(l, r).exercises), ['bench', 'chinup', 'squat']);
});

test('補助種目（新しい種目）も統合で落ちない。片側にしかない種目はその側の値', () => {
  const acc = {
    triceps_ext: { id: 'triceps_ext', weight: 11.25, updatedAt: '2026-12-28T00:00:00.000Z' },
    barbell_curl: { id: 'barbell_curl', weight: 20, updatedAt: T0 },
    back_ext: { id: 'back_ext', weight: 2.5, bodyweight: true, updatedAt: '2026-12-28T00:00:00.000Z' },
    barbell_row: { id: 'barbell_row', weight: 42.5, updatedAt: '2026-12-28T00:00:00.000Z' },
    rdl: { id: 'rdl', weight: 60, updatedAt: T0 },
  };
  const l = data({ exercises: Object.assign({}, data().exercises, acc) });
  const r = data({ exercises: { squat: { id: 'squat', weight: 70, updatedAt: '2026-12-28T00:00:00.000Z' }, bench: data().exercises.bench } }); // 補助種目を知らない古い版
  for (const m of [mergeData(l, r), mergeData(r, l)]) {
    for (const k of Object.keys(acc)) assert.deepEqual(m.exercises[k], acc[k]);
    assert.equal(m.exercises.squat.weight, 70);
  }
  // どちらにもある補助種目は新しい側
  const r2 = data({ exercises: Object.assign({}, data().exercises, acc, { rdl: { id: 'rdl', weight: 65, updatedAt: '2026-12-29T00:00:00.000Z' } }) });
  assert.equal(mergeData(l, r2).exercises.rdl.weight, 65);
});
