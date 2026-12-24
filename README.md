# SendLater

**電波が切れても入力を預かり、つながったら送るライブラリ**

巡回、訪問、倉庫、地下。電波の届かない場所で送信を押しても、入力が消えないようにします。端末の中に預かり、つながった時点で、古いものから順に送ります。

Web システムの入力画面（フォーム）に組み込んで使う JavaScript のライブラリです。依存ライブラリはなく、1ファイル（圧縮版 約10KB、gzip で約4KB）で動きます。

![電波がないときに送信した画面](docs/img/saved.png)

## こんなときに

- 病棟や倉庫に、Wi-Fi の届かない場所がある
- 送信を押したら画面が消え、入力がやり直しになった
- 地下や山間部の現場で、写真つきの報告を送りたい
- 電波が戻ったあと、送ったかどうかを覚えておくのが大変

## デモ・マニュアル

[https://monou-jp.github.io/sendlater/](https://monou-jp.github.io/sendlater/)

手元で確認する場合は、`docs/index.html` をブラウザ（Chrome など）で開いてください。サーバは要りません。

## しくみ

![しくみ: 送信を押すとまず端末に書き、電波があればすぐ送り、なければ預かってつながったら古い順に送る](docs/img/how.svg)

## 特徴

- 今あるフォームに `data-sendlater` を付けるだけ
- 写真などの添付ファイルも一緒に預かる
- 送信の途中で画面が閉じても、先に端末へ書いてあるので残る
- 同じ記録に同じ番号（`Idempotency-Key`）を付けて送り、二重登録をサーバで見分けられる
- 順番を守って送る。途中でつまずいたら、そこで待つ
- ログイン切れと、内容の誤りを見分けて知らせる。CSRF トークンも取り直せる
- 利用者ごとに分け、預かる期限も決められる
- 画面の文言をすべて変えられる。自分で作った画面から、送り直し・削除もできる

## 導入のしかた

1. [sendlater.min.js](sendlater.min.js) をダウンロードして、サイトの中に置きます。
2. 入力画面の HTML に、次のように書き足します。

   ```html
   <form method="post" action="/rounds" enctype="multipart/form-data"
         data-sendlater="rounds" data-sendlater-label="{place} の記録">
     <input name="place">
     <input type="file" name="photo" accept="image/*">
     <button>送信</button>
     <p data-sendlater-message></p>
   </form>
   <p data-sendlater-show hidden>送信待ち <span data-sendlater-count></span>件</p>
   <ul data-sendlater-list></ul>

   <script src="sendlater.min.js" defer></script>
   ```

3. 下の「[サーバ側の準備](#サーバ側の準備)」を行います。
4. パソコンの Chrome で入力画面を開き、開発者ツール（F12）の Network で「Offline」を選んで送信します。「この端末に預かりました」と出て、オンラインに戻すと送られれば完了です。

CDN から読み込む場合（外部に接続できない環境では、ファイルを置く方法を使ってください）:

```html
<script src="https://cdn.jsdelivr.net/gh/monou-jp/sendlater@1.1.0/sendlater.min.js" defer></script>
```

## 画面の例

### つながったあと

![つながったあと](docs/img/sent.png)

## サーバ側の準備

- **二重登録を防ぐ:** `Idempotency-Key` ヘッダーの値を記録し、同じ値が2回届いたら、2回目は登録せずに成功を返してください。送れたのに応答だけ届かなかった場合、同じ内容がもう一度届くためです。
- **入力の誤りは 422 などで返す:** 誤りがあるときに入力画面へ転送（リダイレクト）する作りだと、SendLater からは成功に見え、送信済みとして消えます。
- **ログイン切れ:** 401・419 を返すか、URL に `/login` を含む画面へ転送してください（`login` で変えられます）。
- **CSRF 対策:** トークンを本文として返す URL を用意し、`tokenUrl` に指定してください。送り直す前に取り直します。

| 応答 | 扱い |
|---|---|
| 200番台・300番台 | 送信済みとして消す |
| 401・419、ログイン画面への転送 | ログインし直すまで待つ |
| 408・425・429・500番台、つながらない | 間をあけて送り直す（5秒から倍々で、最長10分） |
| そのほかの400番台 | 内容の誤りとして止め、一覧に理由を出す |

## 指定できる項目

### HTML に書くもの

| 指定 | 内容 |
|---|---|
| `data-sendlater`（form） | 預かる対象にする。値は記録の種類の名前 |
| `data-sendlater-label`（form） | 一覧に出す名前。`{欄の名前}` で入力値を使える。省略するとページの題名 |
| `data-sendlater-next`（form） | その場で送れたときに移る URL |
| `data-sendlater-keep`（form） | 送信後も入力を消さない |
| `data-sendlater-message` | 結果の文を出す場所 |
| `data-sendlater-count` / `-list` / `-show` | 送信待ちの件数 / 一覧 / あるときだけ見せる要素 |
| `data-sendlater-auth` | ログインが切れているときだけ見せる要素 |

### 設定（`window.SENDLATER_CONFIG`、sendlater.js より前に書く）

| 項目 | 既定値 | 内容 |
|---|---|---|
| `user` | なし | 利用者ID。**共有端末では必ず指定する** |
| `ttl` | `72` | 預かっておく時間（時間）。過ぎたら送らずに止める |
| `timeout` | `20` | 1回の送信を待つ秒数 |
| `interval` | `30` | 送り直しを確かめる間隔（秒） |
| `tokenUrl` / `tokenField` | なし / `_csrf` | 送り直す前に CSRF トークンを取り直す URL と、欄の名前 |
| `login` | `/\/login\b/` | 転送先がこれに合えば、ログイン切れとみなす |
| `persist` | `false` | `true` にすると、預かったときにブラウザへ保存の維持を頼む（Firefox では確認が出る） |
| `saved` / `sent` / `failed` / `auth` | 日本語の文 | 結果の文 |
| `waiting` / `expired` / `rejected` | 日本語の文 | 一覧に出す状態。`{ttl}`・`{status}` を使える |
| `retryButton` / `removeButton` / `confirmRemove` | 日本語の文 | 一覧のボタンと、消す前の確認。`{label}` を使える |
| `onSent` / `onSaved` / `onFailed` | なし | 送れた・預かった・止まったときに呼ぶ関数 |

## JavaScript から使う

```js
window.SENDLATER_CONFIG = { user: '1024', ttl: 72, tokenUrl: '/csrf-token' };   // sendlater.js より前に書く

const n = (await SendLater.list()).length;      // 送信待ちの数
SendLater.flush();                              // いますぐ送る
SendLater.retry(id);                            // 止まった1件を送り直す
SendLater.remove(id);                           // 1件を送らずに消す
SendLater.clear('1024');                        // その人の分を消す（送っていない分も消えます）
document.addEventListener('sendlater:sent', e => console.log(e.detail.label));
document.addEventListener('sendlater:change', e => console.log(e.detail.count, e.detail.auth));
```

イベントは `sendlater:sent`（送れた）、`sendlater:saved`（預かった）、`sendlater:failed`（止まった）、`sendlater:change`（一覧が変わった）です。

## 注意点

- **入力内容は暗号化されず、その端末のブラウザに残ります。** 患者情報などを扱う場合は、端末の管理（画面ロック、紛失時の対応）と、導入先の決まりを確認してください。共有端末では `user` を必ず指定し、ログアウト時に `SendLater.clear()` を呼ぶことも検討してください。
- **二重登録を完全に防ぐには、サーバ側の対応が必要です。**
- 送るのは、SendLater を読み込んだページを開いている間だけです。閉じている間は送りません。
- 電波のない場所でページそのものを開くことはできません。必要なら Service Worker と組み合わせてください。
- ブラウザのデータを消すと、送信待ちの分も消えます。
- 期限を過ぎたものや、サーバに断られたものは自動では消しません。一覧から「もう一度送る」か「消す」を選びます。
- パスワード欄のあるフォームと、`method="post"` でないフォームには使えません（ふつうに送信されます）。
- ログイン画面が別のドメインにある（シングルサインオンなど）場合、ログイン切れを見分けられず、送り直しを続けます。

## 動作環境

Chrome・Edge・Firefox・Safari の最近の版を想定しています。Internet Explorer では動きません。
動作確認は Chrome（Chromium）で行っています。ほかのブラウザで使う場合は、公開前に確認してください。

## 開発

Node.js 18 以降が必要です。

```
npm test          # テスト（追加のインストールは不要）
npm install       # 圧縮に使う terser を入れる（初回だけ）
npm run build     # sendlater.min.js を作り、docs/ へ写す
```

`sendlater.js` を直したら `npm run build` を実行してください。ファイルの配置は [ARCHITECTURE.md](ARCHITECTURE.md)、変更の記録は [CHANGELOG.md](CHANGELOG.md)、脆弱性の連絡は [SECURITY.md](SECURITY.md) を見てください。

## ライセンス

[BSD 3-Clause License](LICENSE)

制作: [門王](https://monou.jp)
