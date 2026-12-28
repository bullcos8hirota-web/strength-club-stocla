// Google ドライブ同期（ブラウザだけで完結。運営者のサーバーは通らない）。
// - 会員が Google でログインすると、その人のドライブのアプリ専用の隠しフォルダ（appDataFolder）に
//   stocla-data.json を1つ置き、端末の記録と統合（マージ）する。
// - スコープは drive.appdata だけ。access token はメモリにだけ持ち、localStorage には保存しない。
// - Google のスクリプト（GIS）は同期を使うときだけ読み込む。トークンの取り直しは必ず利用者の操作（クリック）の中で行う。
(function (root) {
  'use strict';

  const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
  const GIS_SRC = 'https://accounts.google.com/gsi/client';
  const DRIVE = 'https://www.googleapis.com/drive/v3';
  const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
  const FILE_NAME = 'stocla-data.json';
  const META_KEY = 'strength_club_sync_meta_v1'; // 同期の状態だけ（ログイン済みか・未同期か・最終同期時刻）。トークンは入れない
  const DELAY_MS = 3000; // 変更を数秒まとめてから送る

  /* ---------- 統合（純粋な関数） ---------- */
  function time(v) {
    const t = Date.parse(v || '');
    return isNaN(t) ? 0 : t;
  }

  function maxIso(a, b) {
    return time(b) > time(a) ? b : a;
  }

  // 記録（history）は id の和集合。削除は deletedIds（id → 削除日時）で伝える。
  // 種目の設定と nextWorkout は updatedAt が新しい側（同じなら local）を採用する。種目は両側のキーの和集合（増えた種目も落とさない）。
  // ワークアウトの組み合わせ（workouts）は workoutsUpdatedAt が新しい側（同じなら local）。片側にしかなければそれを使う。
  function mergeData(local, remote) {
    const deletedIds = {};
    [local, remote].forEach(function (d) {
      const del = (d && d.deletedIds) || {};
      Object.keys(del).forEach(function (k) {
        if (!(k in deletedIds) || time(del[k]) > time(deletedIds[k])) deletedIds[k] = del[k];
      });
    });
    const sortedDeleted = {};
    Object.keys(deletedIds).sort().forEach(function (k) { sortedDeleted[k] = deletedIds[k]; });

    const byId = new Map();
    (remote.history || []).forEach(function (h) { byId.set(String(h.id), h); });
    (local.history || []).forEach(function (h) { byId.set(String(h.id), h); });
    const history = Array.from(byId.values())
      .filter(function (h) { return !(String(h.id) in sortedDeleted); })
      .sort(function (a, b) {
        return (time(b.date) - time(a.date)) || (String(b.id) < String(a.id) ? -1 : String(b.id) > String(a.id) ? 1 : 0);
      });

    const exercises = {};
    const keys = Object.keys(Object.assign({}, remote.exercises || {}, local.exercises || {})).sort();
    keys.forEach(function (k) {
      const l = local.exercises && local.exercises[k];
      const r = remote.exercises && remote.exercises[k];
      exercises[k] = !l ? r : !r ? l : (time(r.updatedAt) > time(l.updatedAt) ? r : l);
    });

    const remoteNext = time(remote.nextWorkoutUpdatedAt) > time(local.nextWorkoutUpdatedAt);
    const remoteWorkouts = !!remote.workouts && (!local.workouts || time(remote.workoutsUpdatedAt) > time(local.workoutsUpdatedAt));
    const workouts = remoteWorkouts ? remote.workouts : local.workouts;
    let nextWorkout = remoteNext ? remote.nextWorkout : local.nextWorkout;
    // 採った組み合わせにないワークアウト（別の端末で消した C など）が次回になっていたら、最初のワークアウトにする
    if (workouts && Array.isArray(workouts.order) && workouts.order.length && workouts.order.indexOf(nextWorkout) === -1) nextWorkout = workouts.order[0];
    return {
      schemaVersion: Math.max(Number(local.schemaVersion) || 0, Number(remote.schemaVersion) || 0),
      updatedAt: maxIso(local.updatedAt, remote.updatedAt),
      nextWorkout: nextWorkout,
      nextWorkoutUpdatedAt: remoteNext ? remote.nextWorkoutUpdatedAt : local.nextWorkoutUpdatedAt,
      workouts: workouts,
      workoutsUpdatedAt: remoteWorkouts ? remote.workoutsUpdatedAt : local.workoutsUpdatedAt,
      exercises: exercises,
      history: history,
      deletedIds: sortedDeleted
    };
  }

  // キーの順番によらない比較用の文字列
  function canonical(v) {
    if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
    if (v && typeof v === 'object') {
      return '{' + Object.keys(v).sort().filter(function (k) { return v[k] !== undefined; })
        .map(function (k) { return JSON.stringify(k) + ':' + canonical(v[k]); }).join(',') + '}';
    }
    return JSON.stringify(v === undefined ? null : v);
  }

  /* ---------- 同期の本体 ---------- */
  // o: { clientId, getData(), applyData(merged), normalize(raw), onChange(state), onNotice(msg), onFirstSync(info), win }
  function createSync(o) {
    const w = o.win || root;
    const available = !!(o.clientId && String(o.clientId).trim());
    let meta = readMeta();
    let token = null;
    let tokenExp = 0;
    let tokenClient = null;
    let tokenMode = null; // 'silent' | 'interactive'
    let gisPromise = null;
    let silentFailed = false; // prompt:'' で取れなかった → 「もう一度ログイン」
    let override = null; // 'syncing' | 'error'
    let timer = null;
    let running = false;
    let again = false;
    let changeSeq = 0;
    let firstLogin = false;

    function readMeta() {
      try {
        const m = JSON.parse(w.localStorage.getItem(META_KEY) || 'null');
        if (m && typeof m === 'object') return { signedIn: !!m.signedIn, dirty: !!m.dirty, lastSyncedAt: m.lastSyncedAt || null };
      } catch (e) {}
      return { signedIn: false, dirty: false, lastSyncedAt: null };
    }

    function saveMeta() {
      try { w.localStorage.setItem(META_KEY, JSON.stringify(meta)); } catch (e) {}
    }

    function online() { return w.navigator.onLine !== false; }
    function hasToken() { return !!token && Date.now() < tokenExp; }

    function status() {
      if (!available) return 'unavailable';
      if (!meta.signedIn) return 'off';
      if (override) return override;
      if (!online()) return 'offline';
      if (silentFailed) return 'reauth';
      if (!hasToken()) return 'needtap';
      if (meta.dirty) return 'dirty';
      return meta.lastSyncedAt ? 'synced' : 'needtap';
    }

    function getState() {
      return { available: available, signedIn: meta.signedIn, status: status(), dirty: meta.dirty, lastSyncedAt: meta.lastSyncedAt, ready: !!tokenClient };
    }

    function emit() { if (o.onChange) o.onChange(getState()); }
    function notice(msg) { if (o.onNotice) o.onNotice(msg); }

    /* --- Google Identity Services --- */
    function loadGis() {
      if (w.google && w.google.accounts && w.google.accounts.oauth2) return Promise.resolve();
      if (gisPromise) return gisPromise;
      gisPromise = new Promise(function (resolve, reject) {
        const s = w.document.createElement('script');
        s.src = GIS_SRC;
        s.async = true;
        const to = setTimeout(function () { reject(new Error('timeout')); }, 15000);
        s.onload = function () {
          clearTimeout(to);
          if (w.google && w.google.accounts && w.google.accounts.oauth2) resolve(); else reject(new Error('gis'));
        };
        s.onerror = function () { clearTimeout(to); reject(new Error('load')); };
        w.document.head.appendChild(s);
      }).catch(function (e) {
        gisPromise = null; // 次の機会にもう一度読み込めるように
        throw e;
      });
      return gisPromise;
    }

    function ensureClient() {
      return loadGis().then(function () {
        if (!tokenClient) {
          tokenClient = w.google.accounts.oauth2.initTokenClient({
            client_id: o.clientId,
            scope: SCOPE,
            callback: onToken,
            error_callback: onTokenError
          });
        }
        emit();
        return tokenClient;
      });
    }

    function requestToken(prompt) {
      if (!tokenClient) return false;
      tokenMode = prompt === '' ? 'silent' : 'interactive';
      try {
        tokenClient.requestAccessToken({ prompt: prompt });
        return true;
      } catch (e) {
        onTokenError({ type: 'exception' });
        return false;
      }
    }

    function onToken(resp) {
      if (!resp || resp.error || !resp.access_token) { onTokenError(resp || {}); return; }
      if (resp.scope && String(resp.scope).split(' ').indexOf(SCOPE) === -1) {
        token = null;
        notice('Google ドライブへの保存が許可されていません。もう一度ログインして許可してください');
        if (meta.signedIn) silentFailed = true;
        emit();
        return;
      }
      token = resp.access_token;
      tokenExp = Date.now() + (Number(resp.expires_in) || 3600) * 1000 - 60000;
      silentFailed = false;
      if (!meta.signedIn) {
        firstLogin = true;
        meta.signedIn = true;
        meta.dirty = true;
        saveMeta();
      }
      emit();
      syncNow();
    }

    function onTokenError(err) {
      token = null;
      if (tokenMode === 'silent' || meta.signedIn) {
        silentFailed = true;
      } else {
        const t = err && err.type;
        notice(t === 'popup_failed_to_open' ? 'ログイン画面を開けませんでした。もう一度押してください' : 'ログインを中止しました');
      }
      emit();
    }

    /* --- Drive API --- */
    function authFetch(url, init) {
      const opt = Object.assign({}, init || {});
      opt.headers = Object.assign({ Authorization: 'Bearer ' + token }, opt.headers || {});
      return w.fetch(url, opt).then(function (res) {
        if (!res.ok) {
          const e = new Error('drive ' + res.status);
          e.status = res.status;
          throw e;
        }
        return res;
      });
    }

    function listFiles() {
      const q = encodeURIComponent("name='" + FILE_NAME + "'");
      const fields = encodeURIComponent('files(id,modifiedTime)');
      return authFetch(DRIVE + '/files?spaces=appDataFolder&q=' + q + '&fields=' + fields)
        .then(function (r) { return r.json(); })
        .then(function (j) {
          return (j.files || []).slice().sort(function (a, b) { return time(b.modifiedTime) - time(a.modifiedTime); });
        });
    }

    function download(id) {
      return authFetch(DRIVE + '/files/' + encodeURIComponent(id) + '?alt=media').then(function (r) { return r.json(); });
    }

    function createFile(data) {
      const boundary = 'stocla' + Math.random().toString(36).slice(2);
      const body =
        '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
        JSON.stringify({ name: FILE_NAME, parents: ['appDataFolder'], mimeType: 'application/json' }) + '\r\n' +
        '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
        JSON.stringify(data) + '\r\n' +
        '--' + boundary + '--';
      return authFetch(UPLOAD + '/files?uploadType=multipart&fields=id,modifiedTime', {
        method: 'POST',
        headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
        body: body
      }).then(function (r) { return r.json(); });
    }

    function updateFile(id, data) {
      return authFetch(UPLOAD + '/files/' + encodeURIComponent(id) + '?uploadType=media&fields=id,modifiedTime', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify(data)
      });
    }

    function deleteFile(id) {
      return authFetch(DRIVE + '/files/' + encodeURIComponent(id), { method: 'DELETE' }).catch(function () {});
    }

    /* --- 同期 --- */
    async function syncNow() {
      if (!available || !meta.signedIn) return;
      if (timer) { clearTimeout(timer); timer = null; }
      if (!online() || !hasToken()) { emit(); return; }
      if (running) { again = true; return; }
      running = true;
      override = 'syncing';
      emit();
      const seqAtStart = changeSeq;
      const info = { firstLogin: firstLogin, remoteFound: false, remoteCount: 0, localCount: 0, mergedCount: 0 };
      try {
        const files = await listFiles();
        const local = o.getData();
        info.localCount = (local.history || []).length;
        if (files.length) {
          info.remoteFound = true;
          // 2台が同時に最初のファイルを作った場合などに備え、すべて統合して1つにまとめる
          let merged = local;
          let newest = null;
          for (let i = 0; i < files.length; i++) {
            const remote = o.normalize(await download(files[i].id));
            if (i === 0) { newest = remote; info.remoteCount = (remote.history || []).length; }
            merged = mergeData(merged, remote);
          }
          info.mergedCount = merged.history.length;
          if (canonical(merged) !== canonical(local)) o.applyData(merged);
          if (files.length > 1 || canonical(merged) !== canonical(newest)) await updateFile(files[0].id, merged);
          for (let i = 1; i < files.length; i++) await deleteFile(files[i].id);
        } else {
          info.mergedCount = info.localCount;
          await createFile(local);
        }
        if (changeSeq === seqAtStart) meta.dirty = false;
        meta.lastSyncedAt = new Date().toISOString();
        saveMeta();
        override = null;
        if (firstLogin) {
          firstLogin = false;
          if (o.onFirstSync) o.onFirstSync(info);
        }
      } catch (e) {
        if (e && e.status === 401) {
          // トークン切れ。次の操作（クリック）の中で prompt:'' を試す
          token = null;
          override = null;
        } else {
          override = online() ? 'error' : null;
        }
      } finally {
        running = false;
        emit();
        if (again) { again = false; schedule(); }
      }
    }

    function schedule() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () { timer = null; syncNow(); }, DELAY_MS);
    }

    // 利用者の操作の中で呼ぶ: トークンがなければ取り直す（ポップアップが許される場面だけ）
    function tryTokenInGesture() {
      if (!meta.signedIn || hasToken() || !online() || silentFailed) return false;
      if (!tokenClient) { ensureClient().catch(function () {}); return false; }
      return requestToken('');
    }

    /* --- 公開する操作 --- */
    function start() {
      if (!available) return;
      if (meta.signedIn && online()) ensureClient().catch(function () {});
      w.addEventListener('online', function () {
        if (meta.signedIn) ensureClient().catch(function () {});
        if (hasToken() && meta.dirty) syncNow(); else emit();
      });
      w.addEventListener('offline', emit);
      w.document.addEventListener('visibilitychange', function () {
        if (!meta.signedIn || !hasToken()) return;
        if (w.document.visibilityState === 'visible') syncNow();
        else if (meta.dirty) syncNow(); // 閉じる前に送っておく
      });
      emit();
    }

    // 「Google で同期」を押したとき（説明を出しているあいだに GIS を読み込んでおく）
    function prepareLogin() {
      if (!available) return Promise.reject(new Error('unavailable'));
      return ensureClient();
    }

    // 説明画面の「Google でログイン」/「もう一度ログイン」（クリックの中で呼ぶ）
    function login() {
      if (!available) return;
      if (!online()) { notice('オフラインです。インターネットにつないでから試してください'); return; }
      silentFailed = false;
      if (tokenClient) { requestToken('select_account'); return; }
      notice('Google に接続しています…');
      ensureClient().then(function () { requestToken('select_account'); })
        .catch(function () { notice('Google に接続できませんでした。あとで試してください'); });
    }

    // 「同期するにはタップ」/ 状態の表示を押したとき（クリックの中で呼ぶ）
    function tapSync() {
      if (!meta.signedIn) return;
      if (silentFailed) { login(); return; }
      if (!online()) { emit(); return; }
      if (hasToken()) { syncNow(); return; }
      if (!tryTokenInGesture()) notice('Google に接続しています…もう一度押してください');
    }

    // 表紙の「トレーニングを開始する」など、ふつうの操作のとき（クリックの中で呼ぶ）
    function userGesture() {
      if (meta.signedIn && !hasToken()) tryTokenInGesture();
    }

    // 記録を変えたとき（保存・追加・削除・重量変更。クリックの中で呼ばれる）
    function notifyChange() {
      changeSeq++;
      if (!available || !meta.signedIn) return;
      meta.dirty = true;
      saveMeta();
      if (running) { again = true; emit(); return; }
      if (hasToken() && online()) schedule();
      else tryTokenInGesture();
      emit();
    }

    function logout() {
      const t = token;
      token = null;
      tokenExp = 0;
      silentFailed = false;
      override = null;
      firstLogin = false;
      if (timer) { clearTimeout(timer); timer = null; }
      meta = { signedIn: false, dirty: false, lastSyncedAt: null };
      try { w.localStorage.removeItem(META_KEY); } catch (e) {}
      if (t && w.google && w.google.accounts && w.google.accounts.oauth2 && w.google.accounts.oauth2.revoke) {
        try { w.google.accounts.oauth2.revoke(t, function () {}); } catch (e) {}
      }
      emit();
    }

    return {
      start: start,
      prepareLogin: prepareLogin,
      login: login,
      tapSync: tapSync,
      userGesture: userGesture,
      notifyChange: notifyChange,
      syncNow: syncNow,
      logout: logout,
      getState: getState
    };
  }

  const api = { mergeData: mergeData, canonical: canonical, createSync: createSync, FILE_NAME: FILE_NAME, SCOPE: SCOPE };
  root.StoclaSync = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
