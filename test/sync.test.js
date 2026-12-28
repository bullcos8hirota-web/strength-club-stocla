// Google ドライブ同期の動作確認（Playwright）。本物の Google には通信しない:
// accounts.google.com/gsi/client には偽の GIS を、www.googleapis.com には偽のドライブを返し、それ以外の外部通信は止めて記録する。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { chromium } = require('playwright');
const { start } = require('./server.js');

const SHOTS = process.env.STOCLA_SHOTS || '';
const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

// 偽の Google Identity Services（token model だけ）
const FAKE_GIS = `
window.google = { accounts: { oauth2: {
  initTokenClient: function (cfg) {
    window.__gisInit = { client_id: cfg.client_id, scope: cfg.scope };
    return { requestAccessToken: function (opts) {
      var prompt = opts && opts.prompt;
      (window.__gisCalls = window.__gisCalls || []).push(prompt);
      setTimeout(function () {
        if (prompt === '' && window.__gisSilentFail) { cfg.callback({ error: 'interaction_required' }); return; }
        cfg.callback({ access_token: 'tok-' + Math.random().toString(36).slice(2), expires_in: 3599, scope: cfg.scope, token_type: 'Bearer' });
      }, 20);
    } };
  },
  revoke: function (t, cb) { window.__revoked = t; if (cb) cb({ successful: true }); }
} } };
`;

// 偽の Drive API v3（appDataFolder だけ）。1人の会員のドライブとして、すべてのブラウザ文脈で共有する
function fakeDrive() {
  const files = new Map();
  const log = [];
  const expired = new Set();
  const seen = new Set();
  let n = 0;
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE' };
  const json = (route, status, body) => route.fulfill({ status, headers: Object.assign({ 'Content-Type': 'application/json' }, cors), body: JSON.stringify(body) });
  async function handle(route) {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const auth = (await req.headerValue('authorization')) || '';
    const tok = auth.replace(/^Bearer /, '');
    log.push(`${req.method()} ${url.pathname}${url.search}`);
    if (!tok.startsWith('tok-') || expired.has(tok)) return json(route, 401, { error: { code: 401, message: 'Invalid Credentials' } });
    seen.add(tok);
    const m = url.pathname.match(/^\/(upload\/)?drive\/v3\/files(?:\/([^/]+))?$/);
    if (!m) return json(route, 404, {});
    const [, upload, id] = m;
    const now = new Date().toISOString();
    if (req.method() === 'GET' && !id) {
      assert.equal(url.searchParams.get('spaces'), 'appDataFolder');
      assert.equal(url.searchParams.get('q'), "name='stocla-data.json'");
      return json(route, 200, { files: [...files.values()].map((f) => ({ id: f.id, modifiedTime: f.modifiedTime })) });
    }
    if (req.method() === 'GET' && id && url.searchParams.get('alt') === 'media') {
      const f = files.get(id);
      return f ? route.fulfill({ status: 200, headers: Object.assign({ 'Content-Type': 'application/json' }, cors), body: f.content }) : json(route, 404, {});
    }
    if (req.method() === 'POST' && upload && url.searchParams.get('uploadType') === 'multipart') {
      const boundary = (await req.headerValue('content-type')).match(/boundary=(.+)$/)[1];
      const parts = req.postData().split('--' + boundary).slice(1, -1).map((p) => p.split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, ''));
      const metaPart = JSON.parse(parts[0]);
      assert.deepEqual(metaPart.parents, ['appDataFolder']);
      assert.equal(metaPart.name, 'stocla-data.json');
      const f = { id: 'file' + (++n), name: metaPart.name, content: parts[1], modifiedTime: now };
      files.set(f.id, f);
      return json(route, 200, { id: f.id, modifiedTime: now });
    }
    if (req.method() === 'PATCH' && upload && id && url.searchParams.get('uploadType') === 'media') {
      const f = files.get(id);
      if (!f) return json(route, 404, {});
      f.content = req.postData();
      f.modifiedTime = now;
      return json(route, 200, { id, modifiedTime: now });
    }
    if (req.method() === 'DELETE' && id) { files.delete(id); return route.fulfill({ status: 204, headers: cors }); }
    return json(route, 400, {});
  }
  return {
    files, log, handle,
    data() { const f = [...files.values()][0]; return f ? JSON.parse(f.content) : null; },
    expireAll() { for (const t of seen) expired.add(t); },
  };
}

let srv, browser, drive;
const blocked = [];
test.before(async () => { srv = await start(); browser = await chromium.launch(); drive = fakeDrive(); });
test.after(async () => { await browser.close(); srv.server.close(); });

async function newDevice() {
  // service worker は止める（page.route ですべての通信を確実に見るため。SW 自体は e2e.test.js で確かめている）
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 2 : 1, serviceWorkers: 'block' });
  await ctx.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(srv.url).origin) {
      if (url.pathname === '/config.js') {
        return route.fulfill({ status: 200, contentType: 'text/javascript', body: `window.STOCLA_CONFIG = { GOOGLE_CLIENT_ID: '${CLIENT_ID}' };` });
      }
      return route.continue();
    }
    if (url.href === 'https://accounts.google.com/gsi/client') return route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_GIS });
    if (url.host === 'www.googleapis.com') return drive.handle(route);
    blocked.push(url.href);
    return route.abort();
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(srv.url);
  return { ctx, page, errors };
}

const status = (page) => page.textContent('#coverSyncStatus');
async function waitStatus(page, re, timeout = 10000) {
  await page.waitForFunction((src) => new RegExp(src).test(document.getElementById('coverSyncStatus').textContent), re.source, { timeout });
}
async function login(page) {
  await page.click('#btnSyncLogin');
  await page.waitForSelector('#messageModal:not(.hidden)');
  assert.match(await page.textContent('#msgBody'), /運営者には記録は届きません。あなたの Google ドライブにだけ保存されます/);
  assert.match(await page.textContent('#msgBody'), /統合します/);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'stocla-sync-login.png') });
  await page.waitForFunction(() => !!window.__gisInit); // 説明を読んでいるあいだに GIS が読み込まれる
  await page.click('#msgButtons >> text=Google でログイン');
}
async function finishOneSet(page) {
  await page.locator('#exerciseList button.rounded-full').first().click();
  await page.click('#btnFinishWorkout');
  await page.waitForSelector('#messageModal:not(.hidden)');
  assert.match(await page.textContent('#msgTitle'), /完了/);
  await page.locator('#msgButtons button').click();
}
async function addPast(page, date) {
  await page.click('#navHistory');
  await page.click('#btnOpenAddHistory');
  await page.fill('#pastDate', date);
  await page.click('#btnSavePastHistory');
}
const historyDates = (page) => page.$$eval('#historyList > div', (els) => els.map((e) => (e.textContent.match(/\d{4}\/\d+\/\d+/) || [''])[0]));
async function localData(page) { return page.evaluate(() => JSON.parse(localStorage.getItem('strength_club_stocla_v3'))); }

test('Google ドライブ同期: ログイン → 作成 → 自動同期 → 別端末で復元 → 統合 → 401 → オフライン → ログアウト', async () => {
  const today = new Date();
  const todayStr = `${today.getFullYear()}/${today.getMonth() + 1}/${today.getDate()}`;

  /* --- 端末A: ログインして、ドライブに新しく作る --- */
  const A = await newDevice();
  assert.ok(await A.page.isVisible('#coverSync'));
  assert.ok(await A.page.isHidden('#headerSync'));
  assert.equal(await status(A.page), '記録はこの端末に保存されています');
  assert.match(await A.page.textContent('#coverSync'), /運営者には記録は届きません。あなたの Google ドライブにだけ保存されます。/);
  // ログインするまで GIS は読み込まない
  assert.equal(await A.page.evaluate(() => !!window.google), false);
  if (SHOTS) await A.page.screenshot({ path: path.join(SHOTS, 'stocla-sync-cover-off.png') });
  await login(A.page);
  await waitStatus(A.page, /^Google ドライブに同期済み \d\d:\d\d$/);
  assert.deepEqual(await A.page.evaluate(() => window.__gisInit), { client_id: CLIENT_ID, scope: SCOPE });
  assert.equal(drive.files.size, 1);
  assert.equal(drive.data().schemaVersion, 3);
  assert.deepEqual(drive.data().workouts, { order: ['A', 'B'], items: { A: ['squat', 'bench', 'deadlift'], B: ['squat', 'ohp', 'deadlift'] } });
  assert.ok(drive.data().exercises.chinup, '種目マスタのチンアップがドライブにない');
  assert.deepEqual(drive.data().history, []);
  assert.ok(await A.page.isVisible('#btnSyncLogout'));
  if (SHOTS) await A.page.screenshot({ path: path.join(SHOTS, 'stocla-sync-cover-on.png') });

  /* --- 端末A: 記録すると数秒後に自動で同期 --- */
  await A.page.click('#btnStartApp');
  assert.ok(await A.page.isVisible('#headerSync'));
  await finishOneSet(A.page);
  assert.equal(await A.page.textContent('#headerSyncStatus'), '未同期の変更あり');
  await waitStatus(A.page, /^Google ドライブに同期済み/);
  assert.equal(drive.data().history.length, 1);
  assert.equal(drive.data().nextWorkout, 'B');
  const firstId = drive.data().history[0].id;
  if (SHOTS) await A.page.screenshot({ path: path.join(SHOTS, 'stocla-sync-header.png') });

  /* --- 端末B（別端末の想定）: ログインすると記録が戻る --- */
  const B = await newDevice();
  await login(B.page);
  await B.page.waitForSelector('#msgTitle >> text=ドライブの記録と統合しました');
  assert.match(await B.page.textContent('#msgBody'), /合計 1 件/);
  if (SHOTS) await B.page.screenshot({ path: path.join(SHOTS, 'stocla-sync-merged.png') });
  await B.page.locator('#msgButtons button').click();
  assert.equal(await B.page.textContent('#coverNextWorkout'), 'Workout B');
  await B.page.click('#btnStartApp');
  await B.page.click('#navHistory');
  assert.deepEqual(await historyDates(B.page), [todayStr]);
  assert.equal((await localData(B.page)).exercises.squat.weight, (await localData(A.page)).exercises.squat.weight);

  /* --- 両方で別々に記録・削除 → 統合 --- */
  await addPast(A.page, '2026-12-01');
  await waitStatus(A.page, /^Google ドライブに同期済み/);
  await B.page.locator('#historyList > div').first().locator('button', { hasText: '削除' }).click();
  await B.page.click('#msgButtons >> text=削除する');
  await addPast(B.page, '2026-12-02');
  await waitStatus(B.page, /^Google ドライブに同期済み/);
  await A.page.click('#btnHeaderSync'); // A は B の変更を取りにいく
  await A.page.waitForFunction(() => document.querySelectorAll('#historyList > div').length === 2);
  await waitStatus(A.page, /^Google ドライブに同期済み/);
  assert.deepEqual(await historyDates(A.page), ['2026/12/2', '2026/12/1']);
  assert.deepEqual(drive.data().history.map((h) => h.date.slice(0, 10)), ['2026-12-02', '2026-12-01']);
  assert.ok(String(firstId) in drive.data().deletedIds);
  await B.page.click('#btnHeaderSync');
  await waitStatus(B.page, /^Google ドライブに同期済み/);
  assert.deepEqual(await historyDates(B.page), ['2026/12/2', '2026/12/1']);

  /* --- トークン切れ（401）: 次の操作で prompt:'' を試し、だめなら「もう一度ログイン」 --- */
  drive.expireAll();
  await A.page.evaluate(() => { window.__gisSilentFail = true; window.__gisCalls = []; });
  await A.page.click('#navWorkout');
  await A.page.locator('#exerciseList button', { hasText: '＋' }).first().click();
  await waitStatus(A.page, /^未同期の変更あり（タップで同期）$/); // 送ったら 401 だった
  await A.page.locator('#exerciseList button', { hasText: '＋' }).first().click(); // 次の操作
  await waitStatus(A.page, /^もう一度ログインしてください$/);
  assert.deepEqual(await A.page.evaluate(() => window.__gisCalls), ['']);
  assert.equal(await A.page.textContent('#headerSyncStatus'), 'もう一度ログインしてください');
  await A.page.click('#btnShowCover');
  assert.ok(await A.page.isVisible('#btnSyncRelogin'));
  if (SHOTS) await A.page.screenshot({ path: path.join(SHOTS, 'stocla-sync-reauth.png') });
  await A.page.click('#btnSyncRelogin');
  await waitStatus(A.page, /^Google ドライブに同期済み/);
  assert.equal(drive.data().exercises.squat.weight, (await localData(A.page)).exercises.squat.weight);

  /* --- 期限切れでも、「同期するにはタップ」のタップで prompt:'' から取り直せる --- */
  drive.expireAll();
  await A.page.evaluate(() => { window.__gisSilentFail = false; window.__gisCalls = []; });
  await A.page.click('#btnStartApp');
  await A.page.click('#btnHeaderSync'); // 送ったら 401
  await waitStatus(A.page, /同期するにはタップ|タップで同期/);
  await A.page.click('#btnShowCover');
  assert.ok(await A.page.isVisible('#btnSyncTap'));
  await A.page.click('#btnSyncTap');
  await waitStatus(A.page, /^Google ドライブに同期済み/);
  assert.deepEqual(await A.page.evaluate(() => window.__gisCalls), ['']);

  /* --- オフライン: 記録はでき、「あとで同期」。戻ったら送る --- */
  await A.page.click('#btnStartApp');
  await A.ctx.setOffline(true);
  await waitStatus(A.page, /^オフライン（あとで同期）$/);
  const before = drive.log.length;
  await finishOneSet(A.page);
  assert.equal(await A.page.textContent('#headerSyncStatus'), 'オフライン（あとで同期）');
  await A.page.click('#navHistory');
  assert.equal((await historyDates(A.page)).length, 3);
  if (SHOTS) await A.page.screenshot({ path: path.join(SHOTS, 'stocla-sync-offline.png') });
  await new Promise((r) => setTimeout(r, 3500));
  assert.equal(drive.log.length, before, 'オフライン中にドライブへ送ろうとした');
  await A.ctx.setOffline(false);
  await waitStatus(A.page, /^Google ドライブに同期済み/);
  assert.equal(drive.data().history.length, 3);

  /* --- トークンは localStorage に保存しない --- */
  for (const p of [A.page, B.page]) {
    const all = await p.evaluate(() => Object.keys(localStorage).map((k) => k + '=' + localStorage.getItem(k)).join('\n'));
    assert.doesNotMatch(all, /tok-/);
  }

  /* --- ログアウト: 端末に残す / 端末から消す。ドライブの記録は残る --- */
  await B.page.click('#btnShowCover');
  await B.page.click('#btnSyncLogout');
  await B.page.click('#msgButtons >> text=端末に残してログアウト');
  assert.equal(await status(B.page), '記録はこの端末に保存されています');
  assert.ok(await B.page.isVisible('#btnSyncLogin'));
  assert.ok(await B.page.evaluate(() => typeof window.__revoked === 'string'));
  assert.equal((await localData(B.page)).history.length, 2);

  await A.page.click('#btnShowCover');
  await A.page.click('#btnSyncLogout');
  if (SHOTS) await A.page.screenshot({ path: path.join(SHOTS, 'stocla-sync-logout.png') });
  await A.page.click('#msgButtons >> text=端末から消してログアウト');
  assert.equal(await localData(A.page), null); // 端末の記録は消えた
  assert.match(await A.page.textContent('#coverNextWorkout'), /Workout A/);
  await A.page.reload();
  await A.page.click('#btnStartApp');
  await A.page.click('#navHistory');
  assert.match(await A.page.textContent('#historyList'), /まだ記録がありません/);
  await A.page.click('#btnShowCover');
  assert.ok(await A.page.isVisible('#btnSyncLogin'));
  assert.equal(await A.page.evaluate(() => !!window.google), false, 'ログアウト後に開いたとき GIS を読み込んだ');
  assert.equal(drive.data().history.length, 3);

  assert.deepEqual(blocked, []);
  assert.deepEqual(A.errors, []);
  assert.deepEqual(B.errors, []);
  await A.ctx.close();
  await B.ctx.close();
});

test('ログイン済みで開き直したとき: GIS を読み込むが、自動ではトークンを取りにいかない（ポップアップを出さない）', async () => {
  const C = await newDevice();
  await login(C.page);
  await waitStatus(C.page, /^Google ドライブに同期済み/);
  await C.page.reload();
  await C.page.waitForFunction(() => !!window.__gisInit);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(await C.page.evaluate(() => window.__gisCalls || []), []);
  assert.match(await status(C.page), /^前回の同期 .*（タップで同期）$/);
  // 「トレーニングを開始する」のタップの中で取り直して、同期する
  await C.page.click('#btnStartApp');
  await waitStatus(C.page, /^Google ドライブに同期済み/);
  assert.deepEqual(await C.page.evaluate(() => window.__gisCalls), ['']);
  assert.deepEqual(C.errors, []);
  await C.ctx.close();
});
