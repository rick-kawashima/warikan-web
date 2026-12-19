// 振り分け・精算の画面の設定（公開してよい値だけを書く）
// apiUrl：GAS のウェブアプリのURL（デプロイ「レシートをDriveに入れて、画面で振り分け・精算する」）。
//   LINE の Webhook URL と同じ。デプロイを作り直してURLが変わったら、ここも直す。
//   URLを知られても、鍵（WEB_TOKEN）がなければ一覧・保存・精算はできない。
window.WARIKAN_CONFIG = {
  apiUrl: 'https://script.google.com/macros/s/AKfycbweMYHKxalawE4zyl-vGYZeFoCDG87DVKFPbJygIpWMtI-HOdmzDNXzGFXAEmTqctE/exec',
};
