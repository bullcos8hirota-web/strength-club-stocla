// ストクラ PWA の動作確認（Playwright）。外部への通信がないこと、記録・保存・履歴、オフライン起動、PWA の部品を確かめる。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { start, ROOT } = require('./server.js');

const SHOTS = process.env.STOCLA_SHOTS || '';
let srv, browser;
test.before(async () => { srv = await start(); browser = await chromium.launch(); });
test.after(async () => { await browser.close(); srv.server.close(); });

function watch(page) {
  const external = [], errors = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (/^https?:$/.test(u.protocol) && u.origin !== new URL(srv.url).origin) external.push(r.url()); });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return { external, errors };
}

test('静的: CDN・Google Fonts を使わない。manifest・アイコン・sw の ASSETS がそろっている', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /cdn\.tailwindcss|fonts\.googleapis|fonts\.gstatic|https?:\/\/(?!www\.w3\.org)/);
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(m.display, 'standalone');
  assert.ok(m.icons.some((i) => i.sizes === '192x192') && m.icons.some((i) => i.sizes === '512x512'));
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  for (const [, f] of sw.matchAll(/'\.\/([^']+)'/g)) assert.ok(fs.existsSync(path.join(ROOT, f)), `ASSETS の ${f} がない`);
});

test('記録 → 保存 → 履歴。外部への通信・エラーなし。オフラインでも開ける', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const page = await ctx.newPage();
  const w = watch(page);
  await page.goto(srv.url);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'stocla-cover.png') });
  // config.js のクライアント ID が空なので、同期の画面は出さない（端末内だけで動く）
  assert.ok(await page.isHidden('#coverSync'));
  assert.ok(await page.isHidden('#headerSync'));
  assert.equal(await page.evaluate(() => window.STOCLA_CONFIG.GOOGLE_CLIENT_ID), '');
  await page.click('#btnStartApp');
  await page.waitForSelector('#coverScreen.hidden', { state: 'attached' });
  // スタイルが効いている（Tailwind をビルドした CSS が読まれている）
  const bg = await page.$eval('header', (el) => getComputedStyle(el).backgroundColor);
  assert.equal(bg, 'rgb(17, 45, 78)');
  const font = await page.$eval('body', (el) => getComputedStyle(el).fontFamily);
  assert.match(font, /^Inter/);
  // 最初の種目の1セット目を完了 → タイマーが動く
  await page.locator('#exerciseList button.rounded-full').first().click();
  assert.equal(await page.textContent('#completedSetsCount'), '1');
  assert.equal(await page.textContent('#btnTimerToggle'), '停止');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'stocla-workout.png') });
  await page.click('#btnFinishWorkout');
  await page.waitForSelector('#messageModal:not(.hidden)');
  assert.match(await page.textContent('#msgTitle'), /完了/);
  await page.locator('#msgButtons button').click();
  await page.click('#navHistory');
  await page.waitForSelector('#historyList >> text=Workout A');
  // 再読み込みしても記録が残る（localStorage）
  await page.reload();
  await page.click('#btnStartApp');
  await page.click('#navHistory');
  await page.waitForSelector('#historyList >> text=Workout A');
  // service worker が有効になったら、オフラインでも開ける
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.evaluate(() => navigator.serviceWorker.controller !== null).then((ok) => assert.ok(ok, 'SW が制御していない'));
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForSelector('#btnStartApp');
  const bgOff = await page.$eval('header', (el) => getComputedStyle(el).backgroundColor);
  assert.equal(bgOff, 'rgb(17, 45, 78)');
  await ctx.setOffline(false);
  assert.deepEqual(w.external, []);
  assert.deepEqual(w.errors, []);
  await ctx.close();
});

test('古い形の端末データ（schemaVersion なし）も読めて、新しい形にして書き戻す', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const old = {
    nextWorkout: 'B',
    exercises: { squat: { id: 'squat', short: 'SQ', name: 'スクワット (ローバー)', sub: '下半身・体幹', weight: 102.5, increment: 2.5, sets: 3, reps: 5, failCount: 1 }, ohp: { id: 'ohp', short: 'OHP', name: 'オーバーヘッドプレス', sub: '肩・体幹プレス', weight: 40, increment: 2.5, sets: 3, reps: 5, failCount: 0 } },
    history: [{ id: 1700000000000, date: '2026-11-01T12:00:00.000Z', workoutType: 'A', note: 'old', exercises: [{ id: 'squat', name: 'スクワット (ローバー)', weight: 100, passed: true, sets: [] }] }],
  };
  await ctx.addInitScript((d) => { if (!localStorage.getItem('strength_club_stocla_v3')) localStorage.setItem('strength_club_stocla_v3', d); }, JSON.stringify(old));
  const page = await ctx.newPage();
  const w = watch(page);
  await page.goto(srv.url);
  assert.equal(await page.textContent('#coverNextWorkout'), 'Workout B');
  // 組み合わせがない古いデータは基本で補う（B は SQ / OHP / DL。以前の SQ / OHP / PC ではない）
  assert.equal(await page.textContent('#coverExercisesPreview'), 'SQ / OHP / DL');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('strength_club_stocla_v3')));
  assert.equal(saved.schemaVersion, 3);
  assert.deepEqual(saved.workouts, { order: ['A', 'B'], items: { A: ['squat', 'bench', 'deadlift'], B: ['squat', 'ohp', 'deadlift'] } });
  assert.equal(saved.workoutsUpdatedAt, '1970-01-01T00:00:00.000Z');
  assert.equal(saved.nextWorkout, 'B');
  assert.equal(saved.history.length, 1);
  assert.equal(saved.exercises.chinup.weight, 0);
  assert.equal(saved.exercises.squat.weight, 102.5);
  assert.ok(Date.parse(saved.exercises.squat.updatedAt) > 0);
  assert.equal(saved.exercises.bench.updatedAt, '1970-01-01T00:00:00.000Z');
  assert.deepEqual(saved.deletedIds, {});
  await page.click('#btnStartApp');
  await page.click('#navHistory');
  await page.waitForSelector('#historyList >> text=2026/11/1');
  assert.match(await page.textContent('#historyList'), /100kg/);
  await page.click('#navWorkout');
  assert.equal(await page.textContent('#workoutTitle'), 'Workout B');
  assert.deepEqual(await page.$$eval('#exerciseList h3', (els) => els.map((e) => e.textContent)), ['スクワット (ローバー)', 'プレス', 'デッドリフト']);
  assert.equal(await page.textContent('[data-weight-display="squat"]'), '102.5kg');
  await page.click('#navHistory');
  // 削除すると tombstone が残る
  await page.click('#historyList >> text=削除');
  await page.click('#msgButtons >> text=削除する');
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('strength_club_stocla_v3')));
  assert.deepEqual(after.history, []);
  assert.ok('1700000000000' in after.deletedIds);
  assert.deepEqual(w.external, []);
  assert.deepEqual(w.errors, []);
  await ctx.close();
});
