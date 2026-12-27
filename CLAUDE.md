# Strength Club ストクラ

オーナーが立ち上げる Strength Club の会員向けトレーニング記録アプリ（PWA）。このリポジトリが唯一の管理場所（2026-12-27 に bullcos8hirota-web/app-dev の `apps/strength-club` から移した）。

- 公開: GitHub Pages（main ブランチの直下）→ https://bullcos8hirota-web.github.io/strength-club-stocla/
- 構成: ビルド不要の静的ファイル。`index.html`（画面と処理）、`sync.js`（Google ドライブ同期）、`config.js`（`GOOGLE_CLIENT_ID`）、`app.css`（Tailwind をビルドした CSS。手で直さない）、`sw.js`（オフライン）、`manifest.json`、`icons/`、`fonts/`（Inter、OFL）
- 開発用: `src/input.css`・`tailwind.config.js`（CSS の元）、`test/`、`tools/`

## 変更するときの決まり
1. 画面のクラスを変えたら `npm run build` で `app.css` を作り直す
2. **アプリのファイルを変えたら `sw.js` の `CACHE` の版を1つ上げる**（上げないと会員のスマホに古い版が残る）。新しいファイルを足したら `ASSETS` にも足す
3. `npm test` が全部通ってから main に push する（push すると1〜2分で公開に反映される）
4. 記録は端末内（localStorage）と、会員自身の Google ドライブ（appDataFolder、スコープ `drive.appdata` のみ）だけに保存する。運営者のサーバーや外部への送信を足さない
5. 「Starting Strength」など他の団体・プログラムの名前を、公認と誤解される形で使わない
6. アイコンを変えたら `icons/icon.svg` を直して `npm run icons`
