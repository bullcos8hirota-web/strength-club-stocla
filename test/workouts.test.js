// Workout の組み合わせ（基本・編集・切り替え）、チンアップ（自重・加重）、いつものセット数・回数の動作確認（Playwright）。外部通信なし。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { chromium } = require('playwright');
const { start } = require('./server.js');

const SHOTS = process.env.STOCLA_SHOTS || '';
const KEY = 'strength_club_stocla_v3';
let srv, browser;
test.before(async () => { srv = await start(); browser = await chromium.launch(); });
test.after(async () => { await browser.close(); srv.server.close(); });

async function open() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 2 : 1, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const external = [], errors = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (/^https?:$/.test(u.protocol) && u.origin !== new URL(srv.url).origin) external.push(r.url()); });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(srv.url);
  return { ctx, page, external, errors };
}
async function done(t) {
  assert.deepEqual(t.external, []);
  assert.deepEqual(t.errors, []);
  await t.ctx.close();
}
const names = (page) => page.$$eval('#exerciseList h3', (els) => els.map((e) => e.textContent));
const card = (page, name) => page.locator('#exerciseList > div', { has: page.locator('h3', { hasText: name }) });
const editorItems = (page, k) => page.$$eval(`[data-wo-card="${k}"] [data-wo-item]`, (els) => els.map((e) => e.getAttribute('data-wo-item')));
const stored = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
async function finishWith(page, clicks) {
  for (const c of clicks) await c.click();
  await page.click('#btnFinishWorkout');
  await page.waitForSelector('#messageModal:not(.hidden)');
  const body = await page.textContent('#msgBody');
  await page.locator('#msgButtons button').click();
  return body;
}
async function addToWorkout(page, k, id) {
  await page.selectOption(`#woAddSel_${k}`, id);
  await page.click(`[data-focus="add:${k}"]`);
}

test('新規: A = SQ/BP/DL、B = SQ/OHP/DL。保存で次回が B、さらに保存で A', async () => {
  const t = await open();
  const { page } = t;
  assert.equal(await page.textContent('#coverNextWorkout'), 'Workout A');
  assert.equal(await page.textContent('#coverExercisesPreview'), 'SQ / BP / DL');
  await page.click('#btnStartApp');
  assert.equal(await page.textContent('#currentWorkoutBadge'), 'Workout A');
  assert.deepEqual(await names(page), ['スクワット (ローバー)', 'ベンチプレス', 'デッドリフト']);
  // デッドリフトは 1×5
  assert.equal(await card(page, 'デッドリフト').locator('button.rounded-full').count(), 1);
  assert.match(await card(page, 'デッドリフト').textContent(), /目標 1×5/);

  await finishWith(page, [page.locator('#exerciseList button.rounded-full').first()]);
  assert.equal(await page.textContent('#workoutTitle'), 'Workout B');
  assert.equal(await page.textContent('#currentWorkoutBadge'), 'Workout B');
  assert.deepEqual(await names(page), ['スクワット (ローバー)', 'プレス', 'デッドリフト']);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'stocla-workout-b.png'), fullPage: true });
  await page.click('#btnShowCover');
  assert.equal(await page.textContent('#coverExercisesPreview'), 'SQ / OHP / DL');
  await page.click('#btnStartApp');

  await finishWith(page, [page.locator('#exerciseList button.rounded-full').first()]);
  assert.equal(await page.textContent('#workoutTitle'), 'Workout A');
  assert.deepEqual(await names(page), ['スクワット (ローバー)', 'ベンチプレス', 'デッドリフト']);
  // ヘッダーの切り替えは A ↔ B
  await page.click('#btnToggleWorkoutHeader');
  assert.equal(await page.textContent('#currentWorkoutBadge'), 'Workout B');
  await page.click('#btnToggleWorkoutHeader');
  assert.equal(await page.textContent('#currentWorkoutBadge'), 'Workout A');
  await done(t);
});

test('編集: A にチンアップ・並べ替え・C を作って PC → 表紙・ヘッダー・画面・過去記録に反映。A→B→C→A。基本に戻す', async () => {
  const t = await open();
  const { page } = t;
  await page.click('#btnOpenWorkoutsCover');
  await page.waitForSelector('#workoutsModal:not(.hidden)');
  assert.deepEqual(await editorItems(page, 'A'), ['squat', 'bench', 'deadlift']);
  assert.deepEqual(await editorItems(page, 'B'), ['squat', 'ohp', 'deadlift']);
  // 候補には、すでに入っている種目は出ない（重複不可）
  const candA = await page.$$eval('#woAddSel_A option', (els) => els.map((e) => e.value));
  assert.deepEqual(candA, ['ohp', 'clean', 'chinup', 'triceps_ext', 'barbell_curl', 'back_ext', 'barbell_row', 'rdl']);

  await addToWorkout(page, 'A', 'chinup');
  assert.deepEqual(await editorItems(page, 'A'), ['squat', 'bench', 'deadlift', 'chinup']);
  assert.equal(await page.locator('[data-focus="down:A:chinup"]').isDisabled(), true);
  await page.click('[data-focus="up:A:chinup"]');
  assert.deepEqual(await editorItems(page, 'A'), ['squat', 'bench', 'chinup', 'deadlift']);
  // キーボードで続けて操作できるよう、動かしたボタンにフォーカスが戻る
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-focus')), 'up:A:chinup');
  await page.click('[data-focus="down:A:bench"]');
  await page.click('[data-focus="up:A:bench"]');
  assert.deepEqual(await editorItems(page, 'A'), ['squat', 'bench', 'chinup', 'deadlift']);

  // C を作る。空のままでは保存できない
  await page.click('#btnWoAddWorkout');
  assert.ok(await page.isVisible('[data-wo-card="C"]'));
  assert.equal(await page.locator('#btnWoSave').isDisabled(), true);
  assert.match(await page.textContent('#woError'), /Workout C に種目を1つ以上/);
  await addToWorkout(page, 'C', 'clean');
  await addToWorkout(page, 'C', 'squat');
  await page.click('[data-focus="up:C:squat"]');
  assert.deepEqual(await editorItems(page, 'C'), ['squat', 'clean']);
  assert.equal(await page.locator('#btnWoSave').isDisabled(), false);
  if (SHOTS) {
    await page.locator('#workoutsModal > div').evaluate((el) => { el.scrollTop = 0; });
    await page.screenshot({ path: path.join(SHOTS, 'stocla-workouts-editor.png') });
  }
  await page.click('#btnWoSave');
  await page.waitForSelector('#workoutsModal.hidden', { state: 'attached' });

  // 表紙・ヘッダー・ワークアウト画面
  assert.equal(await page.textContent('#coverExercisesPreview'), 'SQ / BP / CU / DL');
  await page.click('#btnStartApp');
  assert.equal(await page.textContent('#currentWorkoutBadge'), 'Workout A');
  assert.deepEqual(await names(page), ['スクワット (ローバー)', 'ベンチプレス', 'チンアップ', 'デッドリフト']);
  const s1 = await stored(page);
  assert.deepEqual(s1.workouts, { order: ['A', 'B', 'C'], items: { A: ['squat', 'bench', 'chinup', 'deadlift'], B: ['squat', 'ohp', 'deadlift'], C: ['squat', 'clean'] } });
  assert.ok(Date.parse(s1.workoutsUpdatedAt) > 0);

  // 切り替えは A → B → C → A
  await page.click('#btnToggleWorkoutHeader');
  assert.equal(await page.textContent('#currentWorkoutBadge'), 'Workout B');
  await page.click('#btnToggleWorkoutHeader');
  assert.equal(await page.textContent('#currentWorkoutBadge'), 'Workout C');
  assert.equal(await page.textContent('#workoutTitle'), 'Workout C');
  assert.deepEqual(await names(page), ['スクワット (ローバー)', 'パワークリーン']);
  // 保存しても C の次は A
  await finishWith(page, [page.locator('#exerciseList button.rounded-full').first()]);
  assert.equal(await page.textContent('#currentWorkoutBadge'), 'Workout A');
  await page.click('#btnToggleWorkoutHeader');
  await page.click('#btnToggleWorkoutHeader');
  await page.click('#btnToggleWorkoutHeader');
  assert.equal(await page.textContent('#currentWorkoutBadge'), 'Workout A');

  // 履歴タブの組み合わせと、過去の記録を追加
  await page.click('#navHistory');
  assert.match(await page.textContent('[data-workout-summary="C"]'), /SQ \/ PC/);
  assert.match(await page.textContent('[data-workout-summary="A"]'), /SQ \/ BP \/ CU \/ DL.*次回/);
  await page.click('#btnOpenAddHistory');
  assert.deepEqual(await page.$$eval('#pastWorkoutType option', (els) => els.map((e) => e.value)), ['A', 'B', 'C']);
  await page.selectOption('#pastWorkoutType', 'C');
  assert.ok(await page.isVisible('#pastW_clean'));
  assert.ok(await page.isVisible('#pastW_squat'));
  assert.equal(await page.locator('#pastW_bench').count(), 0);
  await page.fill('#pastDate', '2026-12-20');
  await page.click('#btnSavePastHistory');
  await page.waitForSelector('#historyList >> text=2026/12/20');
  assert.equal((await stored(page)).history.find((h) => h.date.startsWith('2026-12-20')).workoutType, 'C');

  // 制限: 1つのワークアウトは最大6種目、ワークアウトは最大6つ、最低1つは残す
  await page.click('#btnOpenWorkoutsHistory');
  await addToWorkout(page, 'A', 'ohp');
  await addToWorkout(page, 'A', 'clean');
  assert.equal((await editorItems(page, 'A')).length, 6);
  assert.equal(await page.locator('[data-focus="add:A"]').isDisabled(), true);
  for (let i = 0; i < 3; i++) await page.click('#btnWoAddWorkout');
  assert.deepEqual(await page.$$eval('[data-wo-card]', (els) => els.map((e) => e.getAttribute('data-wo-card'))), ['A', 'B', 'C', 'D', 'E', 'F']);
  assert.equal(await page.locator('#btnWoAddWorkout').isDisabled(), true);
  for (const k of ['B', 'C', 'D', 'E', 'F']) await page.click(`[data-focus="del:${k}"]`);
  assert.equal(await page.locator('[data-focus="del:A"]').isDisabled(), true);
  // キャンセルすると何も変わらない
  await page.click('#btnWoCancel');
  assert.deepEqual((await stored(page)).workouts.order, ['A', 'B', 'C']);

  // 基本に戻す（確認を挟む → 保存で反映）
  await page.click('#btnOpenWorkoutsHeader');
  await page.click('#btnWoReset');
  await page.waitForSelector('#messageModal:not(.hidden)');
  assert.match(await page.textContent('#msgBody'), /A: SQ \/ BP \/ DL/);
  await page.click('#msgButtons >> text=キャンセル');
  assert.equal(await page.locator('[data-wo-card="C"]').count(), 1);
  await page.click('#btnWoReset');
  await page.click('#msgButtons >> text=基本に戻す');
  assert.equal(await page.locator('[data-wo-card="C"]').count(), 0);
  assert.deepEqual(await editorItems(page, 'A'), ['squat', 'bench', 'deadlift']);
  await page.click('#btnWoSave');
  const s2 = await stored(page);
  assert.deepEqual(s2.workouts, { order: ['A', 'B'], items: { A: ['squat', 'bench', 'deadlift'], B: ['squat', 'ohp', 'deadlift'] } });
  assert.equal(s2.history.length, 2); // 記録は消えない
  assert.deepEqual(await page.$$eval('#pastWorkoutType option', (els) => els.map((e) => e.value)), ['A', 'B']);
  await page.click('#navWorkout');
  assert.deepEqual(await names(page), ['スクワット (ローバー)', 'ベンチプレス', 'デッドリフト']);
  await done(t);
});

test('次回のワークアウトを消すと最初のワークアウトに。実施中の入力が消えるときは確認する', async () => {
  const t = await open();
  const { page } = t;
  await page.click('#btnStartApp');
  // 実施中（1セット完了）
  await page.locator('#exerciseList button.rounded-full').first().click();
  assert.equal(await page.textContent('#completedSetsCount'), '1');
  // 実施中でない B を変えるだけなら確認なし・入力も残る
  await page.click('#btnOpenWorkoutsHeader');
  await addToWorkout(page, 'B', 'chinup');
  await page.click('#btnWoSave');
  await page.waitForSelector('#workoutsModal.hidden', { state: 'attached' });
  assert.ok(await page.isHidden('#messageModal'));
  assert.equal(await page.textContent('#completedSetsCount'), '1');
  // 実施中の A を変えると確認。キャンセルなら何も変わらない
  await page.click('#btnOpenWorkoutsHeader');
  await page.click('[data-focus="rm:A:deadlift"]');
  await page.click('#btnWoSave');
  await page.waitForSelector('#messageModal:not(.hidden)');
  assert.match(await page.textContent('#msgBody'), /実施中の入力.*消えます/);
  await page.click('#msgButtons >> text=キャンセル');
  assert.ok(await page.isVisible('#workoutsModal'));
  assert.deepEqual((await stored(page)).workouts.items.A, ['squat', 'bench', 'deadlift']);
  await page.click('#btnWoSave');
  await page.click('#msgButtons >> text=入力を消して保存');
  assert.equal(await page.textContent('#completedSetsCount'), '0');
  assert.deepEqual(await names(page), ['スクワット (ローバー)', 'ベンチプレス']);
  // 次回の B を消すと A に
  await page.click('#btnToggleWorkoutHeader');
  assert.equal(await page.textContent('#currentWorkoutBadge'), 'Workout B');
  await page.click('#btnOpenWorkoutsHeader');
  await page.click('[data-focus="del:B"]');
  await page.click('#btnWoSave');
  assert.equal(await page.textContent('#currentWorkoutBadge'), 'Workout A');
  assert.equal((await stored(page)).nextWorkout, 'A');
  // 1つだけなら切り替えても A のまま
  await page.click('#btnToggleWorkoutHeader');
  assert.equal(await page.textContent('#currentWorkoutBadge'), 'Workout A');
  // Escape で閉じる（保存しない）
  await page.click('#btnOpenWorkoutsHeader');
  await page.click('#btnWoAddWorkout');
  await page.keyboard.press('Escape');
  assert.ok(await page.isHidden('#workoutsModal'));
  assert.deepEqual((await stored(page)).workouts.order, ['A']);
  await done(t);
});

test('チンアップ: 初期値 3×10、計算機なし、0 で「自重」、+ で +2.5kg、全セット 10 回で次回 +2.5kg', async () => {
  const t = await open();
  const { page } = t;
  await page.click('#btnOpenWorkoutsCover');
  await addToWorkout(page, 'A', 'chinup');
  // 編集画面のいつものセット数・回数は 3 / 10
  assert.equal(await page.textContent('[data-wo-sets="chinup"]'), '3');
  assert.equal(await page.textContent('[data-wo-reps="chinup"]'), '10');
  assert.equal(await page.locator('[data-focus="reps+:chinup"]').isDisabled(), true); // 回数は最大 10
  await page.click('#btnWoSave');
  await page.click('#btnStartApp');

  const ch = card(page, 'チンアップ');
  assert.match(await ch.textContent(), /背中・腕 • 目標 3×10/);
  assert.equal(await ch.locator('button.rounded-full').count(), 3);
  assert.deepEqual(await ch.locator('button.rounded-full').allTextContents(), ['10REPS', '10REPS', '10REPS']);
  assert.equal(await ch.locator('button', { hasText: '計算機' }).count(), 0);
  assert.equal(await card(page, 'スクワット').locator('button', { hasText: '計算機' }).count(), 1);
  assert.equal(await page.textContent('[data-weight-display="chinup"]'), '自重');
  await ch.locator('button', { hasText: '＋' }).first().click();
  assert.equal(await page.textContent('[data-weight-display="chinup"]'), '+2.5kg');
  assert.equal((await stored(page)).exercises.chinup.weight, 2.5);
  await card(page, 'チンアップ').locator('button', { hasText: '−' }).first().click();
  assert.equal(await page.textContent('[data-weight-display="chinup"]'), '自重');
  await card(page, 'チンアップ').locator('button', { hasText: '−' }).first().click();
  assert.equal((await stored(page)).exercises.chinup.weight, 0); // 0 より下がらない
  // 丸ボタン: タップで 10 回 → 再タップで 9 回
  const first = card(page, 'チンアップ').locator('button.rounded-full').first();
  await first.click();
  assert.equal(await card(page, 'チンアップ').locator('button.rounded-full').first().textContent(), '10DONE');
  await card(page, 'チンアップ').locator('button.rounded-full').first().click();
  assert.equal(await card(page, 'チンアップ').locator('button.rounded-full').first().textContent(), '9DONE');
  await card(page, 'チンアップ').locator('button.rounded-full').first().click(); // 8 回
  await page.waitForTimeout(50);
  if (SHOTS) {
    await card(page, 'チンアップ').scrollIntoViewIfNeeded();
    await page.evaluate(() => document.getElementById('toast').classList.add('hidden'));
    await page.screenshot({ path: path.join(SHOTS, 'stocla-chinup.png') });
  }
  // 1セット目を 10 回に戻す: 0 回 → 未完了 → もう一度タップで 10 回
  for (let i = 0; i < 9; i++) await card(page, 'チンアップ').locator('button.rounded-full').first().click();
  assert.equal(await card(page, 'チンアップ').locator('button.rounded-full').first().textContent(), '10REPS');
  const circles = () => card(page, 'チンアップ').locator('button.rounded-full');
  const body = await finishWith(page, [circles().nth(0), circles().nth(1), circles().nth(2)]);
  assert.match(body, /チンアップ: 達成 → 次回 \+2\.5kg \(\+2\.5kg\)/);
  const s = await stored(page);
  assert.equal(s.exercises.chinup.weight, 2.5);
  const rec = s.history[0].exercises.find((e) => e.id === 'chinup');
  assert.equal(rec.weight, 0);
  assert.deepEqual(rec.sets.map((x) => x.repsDone), [10, 10, 10]);
  await page.click('#navHistory');
  assert.match(await page.textContent('#historyList'), /チンアップ自重 \(3S\)達成/);
  await page.selectOption('#graphExerciseSelect', 'chinup');
  assert.match(await page.textContent('#graphStats'), /初回: 自重/);
  // 過去の記録: 0（自重）がそのまま保存される
  await page.click('#btnOpenAddHistory');
  await page.selectOption('#pastWorkoutType', 'A');
  assert.equal(await page.inputValue('#pastW_chinup'), '2.5');
  await page.fill('#pastW_chinup', '0');
  await page.fill('#pastDate', '2026-12-01');
  await page.click('#btnSavePastHistory');
  const past = (await stored(page)).history.find((h) => h.date.startsWith('2026-12-01'));
  assert.equal(past.exercises.find((e) => e.id === 'chinup').weight, 0);
  // A の画面では加重 +2.5kg（次回は B なので切り替える）
  await page.click('#navWorkout');
  assert.equal(await page.textContent('#currentWorkoutBadge'), 'Workout B');
  await page.click('#btnToggleWorkoutHeader');
  assert.equal(await page.textContent('[data-weight-display="chinup"]'), '+2.5kg');
  await done(t);
});

test('いつものセット数・回数: デッドリフトを 3 セットにすると次回の画面が 3 セット。その日の ± はその日だけ', async () => {
  const t = await open();
  const { page } = t;
  await page.click('#btnStartApp');
  const dl = () => card(page, 'デッドリフト');
  assert.equal(await dl().locator('button.rounded-full').count(), 1);
  // その日の画面の ± はその日だけ
  await dl().locator('button[aria-label*="セット数を増やす"]').click();
  assert.equal(await dl().locator('button.rounded-full').count(), 2);
  assert.equal((await stored(page)).exercises.deadlift.sets, 1);
  await page.reload();
  await page.click('#btnStartApp');
  assert.equal(await dl().locator('button.rounded-full').count(), 1);

  // 編集画面で いつものセット数 3、スクワットの回数を 3 に
  await page.click('#btnOpenWorkoutsHeader');
  assert.equal(await page.textContent('[data-wo-sets="deadlift"]'), '1');
  assert.equal(await page.textContent('[data-wo-reps="deadlift"]'), '5');
  assert.equal(await page.locator('[data-focus="sets-:deadlift"]').isDisabled(), true); // 1 より下げられない
  await page.click('[data-focus="sets+:deadlift"]');
  await page.click('[data-focus="sets+:deadlift"]');
  assert.equal(await page.textContent('[data-wo-sets="deadlift"]'), '3');
  for (let i = 0; i < 2; i++) await page.click('[data-focus="reps-:squat"]');
  assert.equal(await page.textContent('[data-wo-reps="squat"]'), '3');
  // セット数は最大 10
  for (let i = 0; i < 12; i++) if (!(await page.locator('[data-focus="sets+:bench"]').isDisabled())) await page.click('[data-focus="sets+:bench"]');
  assert.equal(await page.textContent('[data-wo-sets="bench"]'), '10');
  for (let i = 0; i < 7; i++) await page.click('[data-focus="sets-:bench"]');
  assert.equal(await page.textContent('[data-wo-sets="bench"]'), '3');
  if (SHOTS) {
    await page.locator('[data-wo-ex="deadlift"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, 'stocla-workouts-settings.png') });
  }
  await page.click('#btnWoSave');
  await page.waitForSelector('#workoutsModal.hidden', { state: 'attached' });
  const s = await stored(page);
  assert.equal(s.exercises.deadlift.sets, 3);
  assert.equal(s.exercises.deadlift.reps, 5);
  assert.equal(s.exercises.squat.reps, 3);
  assert.equal(s.exercises.bench.sets, 3);
  assert.ok(Date.parse(s.exercises.deadlift.updatedAt) > 0);
  assert.equal(s.workoutsUpdatedAt, '1970-01-01T00:00:00.000Z'); // 組み合わせは変えていない
  // 今日の画面（未実施）にも反映
  assert.equal(await dl().locator('button.rounded-full').count(), 3);
  assert.match(await card(page, 'スクワット').textContent(), /目標 3×3/);
  // 次回（B）も 3 セット
  await finishWith(page, [page.locator('#exerciseList button.rounded-full').first()]);
  assert.equal(await page.textContent('#workoutTitle'), 'Workout B');
  assert.equal(await dl().locator('button.rounded-full').count(), 3);
  assert.match(await dl().textContent(), /目標 3×5/);
  await page.reload();
  await page.click('#btnStartApp');
  assert.equal(await dl().locator('button.rounded-full').count(), 3);
  await done(t);
});

const ACCESSORY_IDS = ['chinup', 'triceps_ext', 'barbell_curl', 'back_ext', 'barbell_row', 'rdl'];
const groupsOf = (page, sel) => page.$$eval(`${sel} optgroup`, (gs) => gs.map((g) => ({ label: g.label, ids: [...g.querySelectorAll('option')].map((o) => o.value) })));

test('チンアップ: 保存済みの古い名前「チンニング」・略称 CH もアプリ側の名前に。新しい種目はマスタに足すが組み合わせには入れない', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const old = {
    schemaVersion: 3, updatedAt: '2026-12-27T00:00:00.000Z', nextWorkout: 'A', nextWorkoutUpdatedAt: '2026-12-27T00:00:00.000Z',
    workouts: { order: ['A', 'B'], items: { A: ['squat', 'bench', 'chinup', 'deadlift'], B: ['squat', 'ohp', 'deadlift'] } },
    workoutsUpdatedAt: '2026-12-27T00:00:00.000Z',
    exercises: {
      chinup: { id: 'chinup', short: 'CH', name: 'チンニング', sub: '背中・腕', category: 'main', weight: 5, increment: 2.5, sets: 3, reps: 10, failCount: 0, bodyweight: true, updatedAt: '2026-12-27T00:00:00.000Z' },
      ohp: { id: 'ohp', short: 'OHP', name: 'オーバーヘッドプレス', sub: '肩・体幹プレス', weight: 35, increment: 2.5, sets: 3, reps: 5, failCount: 0, updatedAt: '2026-12-27T00:00:00.000Z' },
    },
    history: [], deletedIds: {},
  };
  await ctx.addInitScript((d) => { if (!localStorage.getItem('strength_club_stocla_v3')) localStorage.setItem('strength_club_stocla_v3', d); }, JSON.stringify(old));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(srv.url);
  assert.equal(await page.textContent('#coverExercisesPreview'), 'SQ / BP / CU / DL');
  const s = await stored(page);
  assert.equal(s.exercises.chinup.name, 'チンアップ');
  assert.equal(s.exercises.chinup.short, 'CU');
  assert.equal(s.exercises.chinup.category, 'accessory'); // 種類もアプリ側の値
  assert.equal(s.exercises.chinup.weight, 5); // 重さは残る
  assert.equal(s.exercises.ohp.name, 'プレス');
  assert.equal(s.exercises.ohp.weight, 35);
  // 新しい補助種目はマスタに足すが、組み合わせは今のまま
  for (const k of ['triceps_ext', 'barbell_curl', 'back_ext', 'barbell_row', 'rdl']) {
    assert.equal(s.exercises[k].category, 'accessory', k);
    assert.equal(s.exercises[k].updatedAt, '1970-01-01T00:00:00.000Z');
  }
  for (const k of ['squat', 'bench', 'deadlift', 'ohp', 'clean']) assert.equal(s.exercises[k].category, 'main', k);
  assert.deepEqual(s.workouts, old.workouts);
  await page.click('#btnStartApp');
  assert.deepEqual(await names(page), ['スクワット (ローバー)', 'ベンチプレス', 'チンアップ', 'デッドリフト']);
  assert.equal(await page.textContent('[data-weight-display="chinup"]'), '+5kg');
  assert.deepEqual(await page.$$eval('[data-accessory-badge]', (els) => els.map((e) => e.getAttribute('data-accessory-badge'))), ['chinup']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('補助種目: 編集画面の「補助種目」グループから追加。計算機・自重表示・「補助」表示・刻み。グラフの選択肢', async () => {
  const t = await open();
  const { page } = t;
  await page.click('#btnOpenWorkoutsCover');
  // 追加の選択肢は optgroup で「メイン種目」「補助種目」に分かれる
  assert.deepEqual(await groupsOf(page, '#woAddSel_A'), [
    { label: 'メイン種目', ids: ['ohp', 'clean'] },
    { label: '補助種目', ids: ACCESSORY_IDS },
  ]);
  assert.deepEqual(await page.$$eval('#woAddSel_A optgroup[label="補助種目"] option', (os) => os.map((o) => o.textContent)),
    ['CU  チンアップ', 'TE  トライセプスエクステンション', 'BC  バーベルカール', 'BE  バックエクステンション', 'ROW  バーベルロウ', 'RDL  RDL（ルーマニアンデッドリフト）']);
  await addToWorkout(page, 'A', 'back_ext');
  await addToWorkout(page, 'A', 'barbell_row');
  // 追加した種目は候補から消える
  assert.deepEqual(await page.$$eval('#woAddSel_A optgroup[label="補助種目"] option', (os) => os.map((o) => o.value)), ['chinup', 'triceps_ext', 'barbell_curl', 'rdl']);
  await page.click('#btnWoAddWorkout');
  for (const id of ['squat', 'triceps_ext', 'barbell_curl', 'rdl', 'chinup']) await addToWorkout(page, 'C', id);
  assert.deepEqual(await editorItems(page, 'A'), ['squat', 'bench', 'deadlift', 'back_ext', 'barbell_row']);
  assert.deepEqual(await editorItems(page, 'C'), ['squat', 'triceps_ext', 'barbell_curl', 'rdl', 'chinup']);
  // いつものセット数・回数の初期値
  for (const [id, sets, reps] of [['triceps_ext', '3', '10'], ['barbell_curl', '3', '10'], ['back_ext', '3', '10'], ['barbell_row', '3', '8'], ['rdl', '3', '8'], ['chinup', '3', '10']]) {
    assert.equal(await page.textContent(`[data-wo-sets="${id}"]`), sets, id);
    assert.equal(await page.textContent(`[data-wo-reps="${id}"]`), reps, id);
  }
  if (SHOTS) {
    await page.locator('[data-wo-card="C"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, 'stocla-editor-accessory.png') });
  }
  await page.click('#btnWoSave');
  assert.equal(await page.textContent('#coverExercisesPreview'), 'SQ / BP / DL / BE / ROW');
  await page.click('#btnStartApp');

  const calc = (name) => card(page, name).locator('button', { hasText: '計算機' }).count();
  // A: バックエクステンションは自重系（計算機なし・「自重」）、バーベルロウは計算機あり
  assert.equal(await calc('バックエクステンション'), 0);
  assert.equal(await page.textContent('[data-weight-display="back_ext"]'), '自重');
  await card(page, 'バックエクステンション').locator('button', { hasText: '＋' }).first().click();
  assert.equal(await page.textContent('[data-weight-display="back_ext"]'), '+2.5kg');
  assert.equal(await calc('バーベルロウ'), 1);
  assert.match(await card(page, 'バーベルロウ').textContent(), /背中 • 目標 3×8/);
  assert.equal(await page.textContent('[data-weight-display="barbell_row"]'), '40kg');
  assert.equal(await calc('スクワット'), 1);
  assert.deepEqual(await page.$$eval('[data-accessory-badge]', (els) => els.map((e) => e.getAttribute('data-accessory-badge') + ':' + e.textContent)), ['back_ext:補助', 'barbell_row:補助']);
  await card(page, 'バーベルロウ').locator('button', { hasText: '計算機' }).click();
  assert.match(await page.textContent('#plateModalTitle'), /バーベルロウ \(40kg\)/);
  await page.locator('#plateModal [data-close-modal="plateModal"]').first().click();

  // C: トライセプスエクステンション・チンアップは計算機なし、バーベルカール・RDL は計算機あり
  await page.click('#btnToggleWorkoutHeader');
  await page.click('#btnToggleWorkoutHeader');
  assert.equal(await page.textContent('#workoutTitle'), 'Workout C');
  assert.deepEqual(await names(page), ['スクワット (ローバー)', 'トライセプスエクステンション', 'バーベルカール', 'RDL（ルーマニアンデッドリフト）', 'チンアップ']);
  assert.equal(await calc('トライセプスエクステンション'), 0);
  assert.equal(await page.textContent('[data-weight-display="triceps_ext"]'), '10kg');
  assert.match(await card(page, 'トライセプスエクステンション').textContent(), /刻み幅: ±1\.25kg/);
  assert.equal(await calc('バーベルカール'), 1);
  assert.equal(await calc('RDL'), 1);
  assert.equal(await calc('チンアップ'), 0);
  assert.equal(await page.locator('[data-accessory-badge]').count(), 4);
  assert.equal(await card(page, 'スクワット').locator('[data-accessory-badge]').count(), 0);
  if (SHOTS) {
    await page.evaluate(() => document.getElementById('toast').classList.add('hidden'));
    await card(page, 'トライセプスエクステンション').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, 'stocla-workout-accessory.png') });
  }
  // 全セットで目標回数（10回）→ 次回はその種目の刻み（1.25kg）だけ重く
  const te = () => card(page, 'トライセプスエクステンション').locator('button.rounded-full');
  const body = await finishWith(page, [te().nth(0), te().nth(1), te().nth(2)]);
  assert.match(body, /トライセプスエクステンション: 達成 → 次回 11\.25kg \(\+1\.25kg\)/);
  const s = await stored(page);
  assert.equal(s.exercises.triceps_ext.weight, 11.25);
  assert.equal(s.exercises.triceps_ext.failCount, 0);
  assert.equal(s.exercises.rdl.failCount, 1); // 未達は失敗回数が増え、重さはそのまま
  assert.equal(s.exercises.rdl.weight, 60);

  // グラフの選択肢は種目のデータから作り、補助種目も選べる
  await page.click('#navHistory');
  assert.deepEqual(await groupsOf(page, '#graphExerciseSelect'), [
    { label: 'メイン種目', ids: ['squat', 'bench', 'deadlift', 'ohp', 'clean'] },
    { label: '補助種目', ids: ACCESSORY_IDS },
  ]);
  assert.equal(await page.inputValue('#graphExerciseSelect'), 'squat');
  await page.selectOption('#graphExerciseSelect', 'triceps_ext');
  assert.match(await page.textContent('#graphStats'), /初回: 10kg/);
  await page.selectOption('#graphExerciseSelect', 'back_ext');
  assert.match(await page.textContent('#graphContainer'), /まだありません/);
  await done(t);
});

test('補助種目: 3回続けて届かないとデロード表示。自重で 0kg のときは出さない', async () => {
  const t = await open();
  const { page } = t;
  await page.evaluate((k) => {
    const d = JSON.parse(localStorage.getItem(k));
    d.workouts.items.A = ['barbell_row', 'back_ext'];
    d.exercises.barbell_row.failCount = 3;
    d.exercises.back_ext.failCount = 3;
    localStorage.setItem(k, JSON.stringify(d));
  }, KEY);
  await page.reload();
  await page.click('#btnStartApp');
  assert.match(await card(page, 'バーベルロウ').textContent(), /10%デロード（35kg）を推奨/);
  assert.doesNotMatch(await card(page, 'バックエクステンション').textContent(), /デロード/);
  await done(t);
});
