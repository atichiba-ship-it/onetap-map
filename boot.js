/* 起動チェック: アプリが動かないとき、白い画面のままにせず原因を画面に出す。
 * 表示するのはエラー内容とブラウザ名だけで、どこにも送信しない。 */
(function () {
  'use strict';
  var errors = [];

  function show(title) {
    var op = document.getElementById('opening');
    if (op) op.hidden = true;
    document.body.classList.remove('op-lock');
    var wrap = document.querySelector('.wrap');
    if (wrap) wrap.removeAttribute('inert');
    var box = document.getElementById('boot');
    if (!box) return;
    box.hidden = false;
    box.textContent = '';
    var h = document.createElement('p');
    h.className = 'boot-title';
    h.textContent = title;
    box.appendChild(h);
    var pre = document.createElement('pre');
    pre.textContent = errors.concat(['', 'ブラウザ: ' + navigator.userAgent]).join('\n');
    box.appendChild(pre);
  }

  window.addEventListener('error', function (e) {
    // 画像・スタイル が 読めない だけ なら アプリ は うごく ので、エラー画面 は 出さない
    var t = e.target;
    if (t && t !== window && t.tagName && t.tagName !== 'SCRIPT') return;
    var where = e.filename ? ' (' + String(e.filename).split('/').pop() + ':' + e.lineno + ')' : '';
    errors.push('エラー: ' + (e.message || (e.target && e.target.src) || '不明') + where);
    show('アプリでエラーが起きました。この画面のスクリーンショットを送ってください。');
  }, true);

  window.addEventListener('unhandledrejection', function (e) {
    errors.push('エラー: ' + (e.reason && e.reason.message ? e.reason.message : String(e.reason)));
  });

  // app.js が5秒たっても起動しなければ知らせる
  setTimeout(function () {
    if (!window.__onetapReady) {
      errors.push('app.js が起動しませんでした');
      show('アプリを読み込めませんでした。この画面のスクリーンショットを送ってください。');
    }
  }, 5000);
})();
