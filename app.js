/* ONE TAP MAP
 * セキュリティ方針:
 *  - データは localStorage のみ。外部へは送信しない。
 *  - 画面への出力はすべて textContent。innerHTML は使わない。
 *  - 地図URLは Google マップの固定オリジン + encodeURIComponent した住所のみで組み立てる。
 *  - 入力・読み込みデータは長さと型を検証し、制御文字を除去する。
 *  - Google マップの自動起動は、利用者が許可した場合だけ行う。
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'onetap-map:v1';
  var LIMITS = { name: 40, address: 200, memo: 80, places: 200, today: 20, importBytes: 512 * 1024 };
  var MODES = ['search', 'route'];
  var PERMS = ['unset', 'granted', 'denied'];

  var $ = function (id) { return document.getElementById(id); };
  var state = load();
  var editingId = null;

  /* ---------- データ ---------- */
  function clean(value, max) {
    if (typeof value !== 'string') return '';
    // 制御文字・不可視の方向制御文字を除去
    return value.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, ' ')
      .replace(/\s+/g, ' ').trim().slice(0, max);
  }

  function newId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }

  // 信頼できない入力（保存データ・読み込みファイル）を安全な形に正規化する
  function sanitize(raw) {
    var out = { mode: 'route', autoOpen: 'unset', places: [], today: { ids: [], next: 0 } };
    if (!raw || typeof raw !== 'object') return out;
    if (MODES.indexOf(raw.mode) !== -1) out.mode = raw.mode;
    if (PERMS.indexOf(raw.autoOpen) !== -1) out.autoOpen = raw.autoOpen;
    var seen = {};
    if (Array.isArray(raw.places)) {
      raw.places.slice(0, LIMITS.places).forEach(function (p) {
        if (!p || typeof p !== 'object') return;
        var name = clean(p.name, LIMITS.name);
        var address = clean(p.address, LIMITS.address);
        if (!name || !address) return;
        var id = (typeof p.id === 'string' && /^[0-9a-f-]{8,40}$/i.test(p.id) && !seen[p.id]) ? p.id : newId();
        seen[id] = true;
        out.places.push({ id: id, name: name, address: address, memo: clean(p.memo, LIMITS.memo) });
      });
    }
    // 今日のリストは「登録済み住所のID」だけを持つ
    var t = raw.today;
    if (t && typeof t === 'object' && Array.isArray(t.ids)) {
      var used = {};
      t.ids.forEach(function (id) {
        if (typeof id === 'string' && seen[id] && !used[id] && out.today.ids.length < LIMITS.today) {
          used[id] = true;
          out.today.ids.push(id);
        }
      });
      var n = Number(t.next);
      out.today.next = (n === Math.floor(n) && n >= 0) ? Math.min(n, out.today.ids.length) : 0;
    }
    return out;
  }

  function load() {
    try { return sanitize(JSON.parse(localStorage.getItem(STORAGE_KEY))); }
    catch (e) { return sanitize(null); }
  }

  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); return true; }
    catch (e) { toast('保存できませんでした（ブラウザの保存領域を確認してください）'); return false; }
  }

  function placeById(id) {
    for (var i = 0; i < state.places.length; i++) if (state.places[i].id === id) return state.places[i];
    return null;
  }
  function todayPlaces() { return state.today.ids.map(placeById).filter(Boolean); }

  /* ---------- 地図URL（Google マップ固定） ---------- */
  function mapUrl(address) {
    var q = encodeURIComponent(address);
    return state.mode === 'route'
      ? 'https://www.google.com/maps/dir/?api=1&destination=' + q
      : 'https://www.google.com/maps/search/?api=1&query=' + q;
  }

  /* ---------- 描画ヘルパー ---------- */
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function mapLink(p, numText) {
    var a = el('a', 'place');
    a.href = mapUrl(p.address);
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.setAttribute('aria-label', p.name + ' を Google マップで開く');
    a.appendChild(el('span', 'num', numText));
    var body = el('span', 'place-body');
    body.appendChild(el('span', 'place-name', p.name));
    body.appendChild(el('span', 'place-address', p.address));
    if (p.memo) body.appendChild(el('span', 'place-memo', p.memo));
    a.appendChild(body);
    var go = el('span', 'go', '→');
    go.setAttribute('aria-hidden', 'true');
    a.appendChild(go);
    return a;
  }

  function iconBtn(label, text, action, id, extra) {
    var b = el('button', 'icon-btn' + (extra ? ' ' + extra : ''), text);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.dataset.action = action;
    b.dataset.id = id;
    return b;
  }

  var toastTimer;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2800);
  }

  /* ---------- 今日のリスト ---------- */
  function renderToday() {
    var items = todayPlaces();
    var next = state.today.next;
    var list = $('today-list');
    list.textContent = '';
    items.forEach(function (p, i) {
      var li = el('li', i < next ? 'done' : (i === next ? 'current' : ''));
      var a = mapLink(p, pad(i + 1));
      a.dataset.index = String(i);
      if (i < next) a.querySelector('.go').textContent = '✓';
      li.appendChild(a);
      li.appendChild(iconBtn(p.name + ' を今日のリストから外す', '×', 'remove', p.id, 'del'));
      list.appendChild(li);
    });
    list.hidden = items.length === 0;
    $('today-empty').hidden = items.length !== 0;
    $('today-count').textContent = String(items.length);
    $('today-done').textContent = String(Math.min(next, items.length));
    $('today-date').textContent = new Date().toLocaleDateString('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' });

    // 次へボタン
    $('next-bar').hidden = items.length === 0;
    var target = items[next];
    var btn = $('btn-next');
    btn.hidden = !target;
    $('next-done').hidden = !!target;
    if (target) {
      btn.href = mapUrl(target.address);
      $('next-name').textContent = target.name;
      btn.querySelector('.next-label').textContent = next === 0 ? '出発' : '次へ';
    } else {
      btn.removeAttribute('href');
    }

    // 登録住所から追加
    var pick = $('pick-list');
    pick.textContent = '';
    state.places.forEach(function (p) {
      var inToday = state.today.ids.indexOf(p.id) !== -1;
      var li = el('li', inToday ? 'picked' : '');
      li.appendChild(el('span', 'num', inToday ? '✓' : ''));
      var body = el('span');
      body.appendChild(el('span', 'manage-name', p.name));
      body.appendChild(el('span', 'manage-address', p.address));
      li.appendChild(body);
      var actions = el('span', 'manage-actions');
      actions.appendChild(inToday
        ? iconBtn(p.name + ' を今日のリストから外す', '外す', 'remove', p.id)
        : iconBtn(p.name + ' を今日のリストに追加', '＋ 追加', 'add', p.id, 'add'));
      li.appendChild(actions);
      pick.appendChild(li);
    });
    pick.hidden = state.places.length === 0;
    $('pick-empty').hidden = state.places.length !== 0;
  }

  function removeFromToday(id) {
    var i = state.today.ids.indexOf(id);
    if (i === -1) return;
    state.today.ids.splice(i, 1);
    if (i < state.today.next) state.today.next--;
  }

  // リンクの既定動作（地図を開く）が終わってから「次」を進める
  function advanceAfterOpen(index) {
    setTimeout(function () {
      state.today.next = Math.min(index + 1, state.today.ids.length);
      save();
      renderToday();
    }, 0);
  }

  function onNextClick(ev) {
    var items = todayPlaces();
    var index = state.today.next;
    var target = items[index];
    if (!target) { ev.preventDefault(); return; }

    if (state.autoOpen === 'granted') {
      advanceAfterOpen(index); // リンクとしてそのまま Google マップが開く
      return;
    }
    ev.preventDefault();
    if (state.autoOpen === 'unset') {
      // アクセス許可を求め、許可されたらその場で開く
      $('perm-allow').href = mapUrl(target.address);
      var d = $('perm');
      if (d.showModal) d.showModal(); else d.setAttribute('open', '');
      return;
    }
    // 許可しない設定: 自動では開かず、次の住所へ進めるだけ
    advanceAfterOpen(index);
    toast('自動で開く設定がオフです。「' + target.name + '」は行をタップして開いてください');
  }

  function closePerm() {
    var d = $('perm');
    if (d.close) d.close(); else d.removeAttribute('open');
  }

  function onTodayListClick(ev) {
    var btn = ev.target.closest('button[data-action]');
    if (btn) {
      removeFromToday(btn.dataset.id);
      save();
      renderToday();
      return;
    }
    // 行を直接タップして開いた場合は、その次の住所を「次へ」の対象にする
    var a = ev.target.closest('a.place');
    if (a) advanceAfterOpen(Number(a.dataset.index));
  }

  function onPickClick(ev) {
    var btn = ev.target.closest('button[data-action]');
    if (!btn || !placeById(btn.dataset.id)) return;
    if (btn.dataset.action === 'add') {
      if (state.today.ids.length >= LIMITS.today) { toast('今日のリストは ' + LIMITS.today + ' 件までです'); return; }
      if (state.today.ids.indexOf(btn.dataset.id) === -1) state.today.ids.push(btn.dataset.id);
    } else {
      removeFromToday(btn.dataset.id);
    }
    save();
    renderToday();
  }

  /* ---------- すべての住所 ---------- */
  function renderPlaces() {
    var list = $('place-list');
    list.textContent = '';
    state.places.forEach(function (p, i) {
      var li = el('li');
      li.appendChild(mapLink(p, pad(i + 1)));
      list.appendChild(li);
    });
    $('place-count').textContent = String(state.places.length);
    list.hidden = state.places.length === 0;
    $('empty').hidden = state.places.length !== 0;
  }

  /* ---------- 設定画面 ---------- */
  function renderManage() {
    var list = $('manage-list');
    list.textContent = '';
    state.places.forEach(function (p, i) {
      var li = el('li');
      li.appendChild(el('span', 'num', pad(i + 1)));
      var body = el('span');
      body.appendChild(el('span', 'manage-name', p.name));
      body.appendChild(el('span', 'manage-address', p.address));
      li.appendChild(body);
      var actions = el('span', 'manage-actions');
      var up = iconBtn(p.name + ' を上へ', '↑', 'up', p.id);
      up.disabled = i === 0;
      var down = iconBtn(p.name + ' を下へ', '↓', 'down', p.id);
      down.disabled = i === state.places.length - 1;
      actions.appendChild(up);
      actions.appendChild(down);
      actions.appendChild(iconBtn(p.name + ' を編集', '編集', 'edit', p.id));
      actions.appendChild(iconBtn(p.name + ' を削除', '削除', 'delete', p.id, 'del'));
      li.appendChild(actions);
      list.appendChild(li);
    });
    list.hidden = state.places.length === 0;
    $('manage-empty').hidden = state.places.length !== 0;

    document.querySelectorAll('input[name="autoOpen"]').forEach(function (r) { r.checked = r.value === state.autoOpen; });
    document.querySelectorAll('input[name="mode"]').forEach(function (r) { r.checked = r.value === state.mode; });
  }

  function resetForm() {
    editingId = null;
    $('place-form').reset();
    $('form-title').textContent = '住所を登録';
    $('f-submit').firstChild.textContent = '登録する';
    $('f-cancel').hidden = true;
    $('form-error').hidden = true;
  }

  function showError(msg) {
    var e = $('form-error');
    e.textContent = msg;
    e.hidden = false;
  }

  function onSubmit(ev) {
    ev.preventDefault();
    var name = clean($('f-name').value, LIMITS.name);
    var address = clean($('f-address').value, LIMITS.address);
    var memo = clean($('f-memo').value, LIMITS.memo);
    if (!name) { showError('名前を入力してください。'); $('f-name').focus(); return; }
    if (!address) { showError('住所を入力してください。'); $('f-address').focus(); return; }

    if (editingId) {
      var target = placeById(editingId);
      if (target) { target.name = name; target.address = address; target.memo = memo; }
    } else {
      if (state.places.length >= LIMITS.places) { showError('登録できるのは ' + LIMITS.places + ' 件までです。'); return; }
      state.places.push({ id: newId(), name: name, address: address, memo: memo });
    }
    if (!save()) return;
    toast(editingId ? '更新しました' : '登録しました');
    resetForm();
    renderAll();
  }

  function onManageClick(ev) {
    var btn = ev.target.closest('button[data-action]');
    if (!btn) return;
    var p = placeById(btn.dataset.id);
    if (!p) return;
    var idx = state.places.indexOf(p);
    var action = btn.dataset.action;

    if (action === 'edit') {
      editingId = p.id;
      $('f-name').value = p.name;
      $('f-address').value = p.address;
      $('f-memo').value = p.memo;
      $('form-title').textContent = '住所を編集';
      $('f-submit').firstChild.textContent = '更新する';
      $('f-cancel').hidden = false;
      $('form-error').hidden = true;
      $('place-form').scrollIntoView({ block: 'center' });
      $('f-name').focus();
      return;
    }
    if (action === 'delete') {
      if (!confirm('「' + p.name + '」を削除しますか？')) return;
      state.places.splice(idx, 1);
      removeFromToday(p.id);
      if (editingId === p.id) resetForm();
    } else {
      var to = action === 'up' ? idx - 1 : idx + 1;
      if (to < 0 || to >= state.places.length) return;
      state.places.splice(idx, 1);
      state.places.splice(to, 0, p);
    }
    save();
    renderAll();
  }

  /* ---------- バックアップ ---------- */
  function exportData() {
    var blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = el('a');
    a.href = url;
    a.download = 'onetap-map-backup.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function importData(file) {
    if (!file) return;
    if (file.size > LIMITS.importBytes) { toast('ファイルが大きすぎます'); return; }
    var reader = new FileReader();
    reader.onload = function () {
      var parsed;
      try { parsed = JSON.parse(String(reader.result)); }
      catch (e) { toast('読み込めないファイルです'); return; }
      var next = sanitize(parsed);
      if (next.places.length === 0) { toast('有効な住所が見つかりませんでした'); return; }
      if (state.places.length && !confirm('現在の ' + state.places.length + ' 件を、ファイルの ' + next.places.length + ' 件で置き換えますか？')) return;
      next.autoOpen = state.autoOpen; // 許可はこの端末で本人が与えたものだけを使う
      state = next;
      save();
      resetForm();
      renderAll();
      toast(next.places.length + ' 件を読み込みました');
    };
    reader.onerror = function () { toast('読み込みに失敗しました'); };
    reader.readAsText(file);
  }

  /* ---------- 画面切替 ---------- */
  function route() {
    var view = location.hash === '#/settings' ? 'settings' : (location.hash === '#/places' ? 'places' : 'today');
    ['today', 'places', 'settings'].forEach(function (v) { $('view-' + v).hidden = v !== view; });
    document.querySelectorAll('.nav a').forEach(function (a) {
      if (a.dataset.nav === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
  }

  function renderAll() { renderToday(); renderPlaces(); renderManage(); }

  /* ---------- 起動 ---------- */
  $('btn-next').addEventListener('click', onNextClick);
  $('today-list').addEventListener('click', onTodayListClick);
  $('pick-list').addEventListener('click', onPickClick);
  $('btn-restart').addEventListener('click', function () {
    state.today.next = 0;
    save();
    renderToday();
  });
  $('btn-clear-today').addEventListener('click', function () {
    if (!confirm('今日のリストを空にします。登録済みの住所は消えません。よろしいですか？')) return;
    state.today = { ids: [], next: 0 };
    save();
    renderToday();
    toast('今日のリストをクリアしました');
  });

  // 許可ダイアログ: 「許可して開く」はリンクなので、押した操作でそのまま Google マップが開く
  $('perm-allow').addEventListener('click', function () {
    var index = state.today.next;
    state.autoOpen = 'granted';
    save();
    closePerm();
    renderManage();
    advanceAfterOpen(index);
  });
  $('perm-deny').addEventListener('click', function () {
    state.autoOpen = 'denied';
    save();
    closePerm();
    renderManage();
    toast('自動では開きません。設定画面でいつでも変更できます');
  });

  $('place-form').addEventListener('submit', onSubmit);
  $('f-cancel').addEventListener('click', resetForm);
  $('manage-list').addEventListener('click', onManageClick);
  document.querySelectorAll('input[name="autoOpen"], input[name="mode"]').forEach(function (r) {
    r.addEventListener('change', function () {
      if (r.name === 'autoOpen' && PERMS.indexOf(r.value) !== -1) state.autoOpen = r.value;
      if (r.name === 'mode' && MODES.indexOf(r.value) !== -1) state.mode = r.value;
      save();
      renderAll();
    });
  });
  $('btn-export').addEventListener('click', exportData);
  $('btn-import').addEventListener('click', function () { $('import-file').click(); });
  $('import-file').addEventListener('change', function (ev) {
    importData(ev.target.files[0]);
    ev.target.value = '';
  });
  $('btn-clear').addEventListener('click', function () {
    if (!state.places.length) { toast('削除するデータはありません'); return; }
    if (!confirm('登録した住所をすべて削除します。元に戻せません。よろしいですか？')) return;
    state.places = [];
    state.today = { ids: [], next: 0 };
    save();
    resetForm();
    renderAll();
    toast('すべて削除しました');
  });
  // 別タブでの変更を反映
  window.addEventListener('storage', function (ev) {
    if (ev.key === STORAGE_KEY) { state = load(); renderAll(); }
  });
  window.addEventListener('hashchange', route);

  renderAll();
  route();
  window.__onetapReady = true;
  document.getElementById('boot').hidden = true;

  // スマホのホーム画面から電波がなくても起動できるようにする（https で公開したときのみ有効）
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }
})();
