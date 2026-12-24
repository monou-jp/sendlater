# 構成

SendLater は、ブラウザで動く1ファイルの JavaScript ライブラリです。サーバ側のプログラムや、利用者の設定ファイルはありません。

## ファイルの配置

| 場所 | 内容 |
|---|---|
| `sendlater.js` | 本体。手で直すのはこのファイルだけ |
| `sendlater.min.js` | 圧縮版。`npm run build` で作る |
| `docs/` | GitHub Pages の説明ページ。`docs/sendlater.js` と `docs/sendlater.min.js` は `npm run build` で写したもの |
| `docs/img/` | 説明ページと README の画像 |
| `scripts/build.js` | 圧縮と docs/ への写し |
| `test/` | テスト。`browser.js` は Node.js の上でブラウザをまねる小さな環境 |

## 今後変えないもの

- 本体は `sendlater.js` の1ファイルで、実行時の依存ライブラリを持たない
- `sendlater.js` と `sendlater.min.js` はリポジトリの直下に置く（CDN の URL がこの場所を指すため）
- 説明ページは `docs/` に置き、外部の CDN を使わずに表示できるようにする
- ブラウザに保存する場所の名前（IndexedDB の `sendlater`、ストア `q`）と、`Idempotency-Key` ヘッダー、`data-sendlater-*` 属性、`sendlater:*` イベントの名前

## 決まり

- 版の番号は `package.json` を正とし、`sendlater.js` の先頭と `VERSION`、README と docs の CDN の URL、CHANGELOG をそろえる。`npm test` がそろっているかを確かめる
- `sendlater.js` を直したら `npm run build` を実行し、圧縮版と docs/ の写しを作り直す
- 説明ページの画像は、架空のデータで実際に操作した画面と、SVG の図を使う
