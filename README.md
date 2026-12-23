# SendLater

**電波が切れても入力を預かり、つながったら送るライブラリ**

巡回、訪問、倉庫、地下。電波の届かない場所で送信を押しても、入力が消えないようにします。端末の中に預かり、つながった時点で、古いものから順に送ります。

![電波がないときに送信した画面](docs/img/saved.png)

## こんなときに

- 病棟や倉庫に、Wi-Fi の届かない場所がある
- 送信を押したら画面が消え、入力がやり直しになった
- 地下や山間部の現場で、写真つきの報告を送りたい
- 電波が戻ったあと、送ったかどうかを覚えておくのが大変

## デモ・マニュアル

[https://monou-jp.github.io/sendlater/](https://monou-jp.github.io/sendlater/)

手元で確認する場合は、`docs/index.html` をブラウザで開いてください。

## 特徴

- 今あるフォームに `data-sendlater` を付けるだけ
- 写真などの添付ファイルも一緒に預かる
- 送信の途中で画面が閉じても、先に端末へ書いてあるので残る
- 同じ記録に同じ番号を付けて送り、二重登録をサーバで見分けられる
- 順番を守って送る。途中でつまずいたら、そこで待つ
- ログイン切れと、内容の誤りを見分けて知らせる
- 利用者ごとに分け、預かる期限も決められる
- 依存ライブラリなし、1ファイル（圧縮版は約8KB）

## 使い方の流れ

![使い方の流れ](docs/img/flow.svg)

## 使い方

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

<script src="sendlater.js" defer></script>
```

圧縮版を使う場合は、`sendlater.min.js` に読み替えてください。

CDN から読み込む場合:

```html
<script src="https://cdn.jsdelivr.net/gh/monou-jp/sendlater@1.0.0/sendlater.min.js" defer></script>
```

## 画面の例

### つながったあと

![つながったあと](docs/img/sent.png)

## 指定できる項目

| 指定 | 既定値 | 内容 |
|---|---|---|
| `data-sendlater`（form） | なし | 預かる対象にする。値は記録の種類の名前 |
| `data-sendlater-label`（form） | ページの題名 | 一覧に出す名前。`{欄の名前}` で入力値を使える |
| `data-sendlater-next`（form） | なし | 送れたときに移る URL |
| `data-sendlater-keep`（form） | なし | 送信後も入力を消さない |
| `data-sendlater-message` | なし | 結果の文を出す場所 |
| `data-sendlater-count` / `-list` / `-show` | なし | 送信待ちの件数 / 一覧 / あるときだけ見せる要素 |
| `data-sendlater-auth` | なし | ログインが切れたときだけ見せる要素 |
| `user` | なし | 利用者ID。**共有端末では必ず指定する** |
| `ttl` | `72` | 預かっておく時間（時間） |
| `tokenUrl` / `tokenField` | `_csrf` | 送り直す前に CSRF トークンを取り直す URL と、欄の名前 |

## JavaScript から使う

```js
window.SENDLATER_CONFIG = { user: '1024', ttl: 72, tokenUrl: '/csrf-token' };   // sendlater.js より前に書く

const n = (await SendLater.list()).length;      // 送信待ちの数
SendLater.flush();                              // いますぐ送る
SendLater.clear('1024');                        // その人の分を消す（送っていない分も消えます）
document.addEventListener('sendlater:sent', e => console.log(e.detail.label));
```

サーバの応答は、次のように扱います。

| 応答 | 扱い |
|---|---|
| 200番台・300番台 | 送信済みとして消す |
| 401・419、ログイン画面への転送 | ログインし直すまで待つ |
| 408・429・500番台、つながらない | 間をあけて送り直す |
| そのほかの400番台 | 内容の誤りとして止め、一覧に理由を出す |

サーバ側では、`Idempotency-Key` ヘッダーの値を記録し、同じ値が2回届いたら、2回目は登録せずに成功を返してください。

## 注意点

- **二重登録を完全に防ぐには、サーバ側の対応が必要です。** 送れたのに応答だけ届かなかった場合、同じ内容がもう一度届きます。
- **入力内容は暗号化されず、その端末のブラウザに残ります。** 患者情報などを扱う場合は、端末の管理（画面ロック、紛失時の対応）と、導入先の決まりを確認してください。
- 送るのは、このページ（SendLater を読み込むページ）を開いている間だけです。閉じている間は送りません。
- 電波のない場所でページそのものを開くことはできません。必要なら Service Worker と組み合わせてください。
- ブラウザのデータを消すと、送信待ちの分も消えます。
- パスワード欄のあるフォームには使えません。

## 動作環境

Chrome・Edge・Firefox・Safari の最近の版を想定しています。Internet Explorer では動きません。
動作確認は Chromium で行っています。ほかのブラウザで使う場合は、公開前に確認してください。

## テスト

```
npm test
```

Node.js 18 以降で動きます。

## ライセンス

[BSD 3-Clause License](LICENSE)

制作: [門王](https://monou.jp)
