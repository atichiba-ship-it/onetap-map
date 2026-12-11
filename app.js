/* マップクエスト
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
  var LIMITS = { name: 40, address: 200, memo: 200, area: 30, places: 200, today: 20, importBytes: 512 * 1024 };
  var ALL = ''; // エリア「ぜんぶ」
  var MODES = ['search', 'route'];
  var PERMS = ['unset', 'granted', 'denied'];

  var $ = function (id) { return document.getElementById(id); };
  var state = load();
  var editingId = null;
  var pickArea = ALL;

  /* ---------- データ ---------- */
  function clean(value, max) {
    if (typeof value !== 'string') return '';
    // 制御文字・不可視の方向制御文字を除去
    return value.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, ' ')
      .replace(/\s+/g, function (m) { return m.indexOf('\u3000') !== -1 ? '\u3000' : ' '; }).trim().slice(0, max); // 全角スペース は のこす
  }

  // メモ は 改行 を のこす（それ以外 の 制御文字 は 除去）
  function cleanMemo(value, max) {
    if (typeof value !== 'string') return '';
    return value.replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
      .split('\n').map(function (l) { return l.replace(/[ \u3000]+$/, ''); }).join('\n')
      .replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
  }

  function newId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }

  // 位置（緯度経度）は 数値 と 範囲 を 確かめ、その住所 の もの だけ を 使う
  function cleanGeo(g, address) {
    if (!g || typeof g !== 'object' || g.a !== address) return null;
    var lat = Number(g.lat), lng = Number(g.lng);
    if (!isFinite(lat) || !isFinite(lng) || lat < 20 || lat > 46 || lng < 122 || lng > 154) return null;
    return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, a: address };
  }

  // 信頼できない入力（保存データ・読み込みファイル）を安全な形に正規化する
  function sanitize(raw) {
    var out = { mode: 'route', autoOpen: 'unset', nearOk: 'unset', places: [], today: { ids: [], next: 0 } };
    if (!raw || typeof raw !== 'object') return out;
    if (MODES.indexOf(raw.mode) !== -1) out.mode = raw.mode;
    if (PERMS.indexOf(raw.autoOpen) !== -1) out.autoOpen = raw.autoOpen;
    if (PERMS.indexOf(raw.nearOk) !== -1) out.nearOk = raw.nearOk;
    var seen = {};
    if (Array.isArray(raw.places)) {
      raw.places.slice(0, LIMITS.places).forEach(function (p) {
        if (!p || typeof p !== 'object') return;
        var name = clean(p.name, LIMITS.name);
        var address = clean(p.address, LIMITS.address);
        if (!name || !address) return;
        var id = (typeof p.id === 'string' && /^[0-9a-f-]{8,40}$/i.test(p.id) && !seen[p.id]) ? p.id : newId();
        seen[id] = true;
        var place = { id: id, name: name, address: address, area: clean(p.area, LIMITS.area), memo: cleanMemo(p.memo, LIMITS.memo) };
        var geo = cleanGeo(p.geo, address);
        if (geo) place.geo = geo;
        out.places.push(place);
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
    catch (e) { toast('ほぞん　できなかった……。ブラウザ　の　ほぞん　りょういき　を　みてね。'); return false; }
  }

  function placeById(id) {
    for (var i = 0; i < state.places.length; i++) if (state.places[i].id === id) return state.places[i];
    return null;
  }
  // じゅうしょ から エリア（区・市町村）を とりだす。うまく とれない とき は とうろく で なおせる
  function areaOf(address) {
    var s = String(address || '').replace(/^\s*〒?\s*\d{3}-?\d{4}\s*/, '')
      .replace(/^(東京都|北海道|京都府|大阪府|[^\s\d]{2,3}県)\s*/, '');
    var m = s.match(/^([^\s\d]{1,6}?市)(?!市)\s*([^\s\d]{1,4}?区)/); // 政令市 の 区（大阪市北区 など）
    if (m) return m[1] + m[2];
    m = s.match(/^([^\s\d]{1,4}?区)/);                            // 東京23区
    if (m) return m[1];
    m = s.match(/^[^\s\d]{1,6}?郡\s*([^\s\d]{1,6}?[町村])/);       // ○○郡△△町
    if (m) return m[1];
    m = s.match(/^([^\s\d]{1,6}?市)(?!市)/);
    if (m) return m[1];
    m = s.match(/^([^\s\d]{1,6}?[町村])/);
    if (m) return m[1];
    return 'そのほか';
  }
  function placeArea(p) { return p.area || areaOf(p.address); }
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
    a.dataset.id = p.id;
    a.href = mapUrl(p.address);
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.setAttribute('aria-label', p.name + '　を　Google マップ　で　ひらく');
    a.appendChild(el('span', 'num', numText));
    var body = el('span', 'place-body');
    body.appendChild(el('span', 'place-name', p.name));
    body.appendChild(el('span', 'place-address', p.address));
    if (p.memo) body.appendChild(el('span', 'place-memo', p.memo));
    a.appendChild(body);
    return a;
  }

  function cmdBtn(label, text, action, id, extra) {
    var b = el('button', 'cmd' + (extra ? ' ' + extra : ''), text);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.dataset.action = action;
    b.dataset.id = id;
    return b;
  }

  function rowBody(p) {
    var body = el('span', 'row-body');
    body.appendChild(el('span', 'manage-name', p.name));
    body.appendChild(el('span', 'manage-address', p.address));
    return body;
  }

  /* ---------- メッセージ（文字送り） ---------- */
  var reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var toastTimer, typeTimer;
  function toast(msg) {
    var box = $('toast'), text = $('toast-text');
    clearTimeout(toastTimer);
    clearInterval(typeTimer);
    box.hidden = false;
    $('toast-sr').textContent = msg;
    var chars = Array.from(msg);
    if (reduceMotion) {
      text.textContent = msg;
    } else {
      var i = 0;
      text.textContent = '';
      typeTimer = setInterval(function () {
        text.textContent += chars[i++];
        if (i >= chars.length) clearInterval(typeTimer);
      }, 35);
    }
    toastTimer = setTimeout(function () { box.hidden = true; }, 2600 + chars.length * 35);
  }
  $('toast').addEventListener('click', function () { $('toast').hidden = true; });

  /* ---------- 案内人の会話 ---------- */
  var talkTimers = {};
  function greeting() {
    var h = new Date().getHours();
    return h >= 5 && h < 11 ? 'おはようございます' : (h >= 11 && h < 18 ? 'こんにちは' : 'こんばんは');
  }
  // cmds: [{ label, href }] または [{ label, run }]
  function say(id, text, cmds) {
    var box = $(id);
    var row = $(id + '-cmds');
    if (row) {
      row.textContent = '';
      (cmds || []).forEach(function (c) {
        var n;
        if (c.href) { n = el('a', 'cmd', c.label); n.href = c.href; }
        else { n = el('button', 'cmd', c.label); n.type = 'button'; n.addEventListener('click', c.run); }
        row.appendChild(n);
      });
    }
    if (box.dataset.full === text) return; // 同じセリフは打ち直さない
    box.dataset.full = text;
    $(id + '-sr').textContent = text;
    clearInterval(talkTimers[id]);
    var chars = Array.from(text);
    if (reduceMotion) { box.textContent = text; return; }
    var i = 0;
    box.textContent = '';
    talkTimers[id] = setInterval(function () {
      box.textContent += chars[i++];
      if (i >= chars.length) clearInterval(talkTimers[id]);
    }, 30);
  }
  function scrollToWin(id) { return function () { $(id).scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' }); }; }

  function talkToday(items, next) {
    if (!state.places.length) {
      say('talk-today', 'はじめまして！\nまずは　いきさき　の　ばしょ　を\nとうろく　しよう。', [{ label: 'ばしょ　を　とうろく', href: '#/settings' }]);
    } else if (!items.length) {
      say('talk-today', 'きょう　は　どこに　いく？\nばしょ　いちらん　から　えらんでね。', [{ label: 'いきさき　を　えらぶ', run: scrollToWin('pick-win') }]);
    } else if (next === 0) {
      say('talk-today', 'きょう　の　いきさき　は　' + items.length + '　かしょ。\nさいしょ　は　「' + items[0].name + '」。\nじゅんび　が　できたら　しゅっぱつ　しよう！', [{ label: 'いきさき　を　みる', run: scrollToWin('today-win') }]);
    } else if (next < items.length) {
      say('talk-today', '「' + items[next - 1].name + '」に　ついた！\nつぎ　は　「' + items[next].name + '」。\nのこり　' + (items.length - next) + '　かしょ。', []);
    } else {
      say('talk-today', 'おつかれさま！\nきょう　の　いきさき　は　ぜんぶ　まわった。\nまた　あした　も　いっしょに　いこう。', [{ label: 'いきさき　を　クリア', run: clearToday }]);
    }
  }
  function talkPlaces() {
    if (!state.places.length) say('talk-places', 'まだ　ばしょ　が　ないよ。\nせってい　から　とうろく　できるよ。', [{ label: 'ばしょ　を　とうろく', href: '#/settings' }]);
    else say('talk-places', 'ばしょ　は　' + state.places.length + '　かしょ　ある。\nどこ　を　ひらく？', []);
  }
  function talkSettings() {
    var p = editingId && placeById(editingId);
    say('talk-settings', p ? '「' + p.name + '」を　なおすね。\nあたらしい　ないよう　を　おしえて。' : 'あたらしい　ばしょ　を　とうろく　するね。\nなまえ　と　じゅうしょ　を　おしえて。');
  }

  /* ---------- はい／いいえ ---------- */
  function openDialog(d) { if (d.showModal) d.showModal(); else d.setAttribute('open', ''); }
  function closeDialog(d) { if (d.close) d.close(); else d.removeAttribute('open'); }

  var askResolve = null;
  function ask(msg) {
    return new Promise(function (resolve) {
      askResolve = resolve;
      $('ask-msg').textContent = msg;
      openDialog($('ask'));
      $('ask-no').focus();
    });
  }
  function answer(yes) {
    closeDialog($('ask'));
    if (askResolve) { var r = askResolve; askResolve = null; r(yes); }
  }
  $('ask-yes').addEventListener('click', function () { answer(true); });
  $('ask-no').addEventListener('click', function () { answer(false); });
  $('ask').addEventListener('cancel', function (e) { e.preventDefault(); answer(false); });

  /* ---------- きょうの いきさき ---------- */
  function renderToday() {
    var items = todayPlaces();
    var next = state.today.next;
    var done = Math.min(next, items.length);
    var list = $('today-list');
    list.textContent = '';
    items.forEach(function (p, i) {
      var li = el('li', i < next ? 'done' : (i === next ? 'current' : ''));
      var a = mapLink(p, i < next ? 'すみ' : pad(i + 1));
      a.dataset.index = String(i);
      li.appendChild(a);
      li.appendChild(cmdBtn(p.name + '　を　いきさき　から　はずす', 'はずす', 'remove', p.id));
      list.appendChild(li);
    });
    list.hidden = items.length === 0;
    $('today-hint').hidden = items.length === 0;
    $('today-empty').hidden = items.length !== 0;
    $('today-count').textContent = String(items.length);
    $('today-done').textContent = String(done);
    $('today-bar').style.width = items.length ? (done / items.length * 100) + '%' : '0';
    $('today-date').textContent = new Date().toLocaleDateString('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' });

    talkToday(items, next);

    // つぎへ ボタン
    $('next-bar').hidden = items.length === 0;
    var target = items[next];
    var btn = $('btn-next');
    btn.hidden = !target;
    $('next-done').hidden = !!target;
    if (target) {
      btn.href = mapUrl(target.address);
      $('next-name').textContent = target.name;
      btn.querySelector('.next-label').textContent = next === 0 ? 'しゅっぱつ' : 'つぎへ';
    } else {
      btn.removeAttribute('href');
    }

    // ばしょ いちらん から えらぶ（エリア の プルダウン で しぼりこむ）
    var counts = {};
    state.places.forEach(function (p) { var a = placeArea(p); counts[a] = (counts[a] || 0) + 1; });
    var areas = Object.keys(counts).sort(function (x, y) {
      if (x === 'そのほか') return 1;
      if (y === 'そのほか') return -1;
      return x.localeCompare(y, 'ja');
    });
    if (pickArea !== ALL && !counts[pickArea]) pickArea = ALL;
    var sel = $('pick-area');
    sel.textContent = '';
    var optAll = el('option', null, 'ぜんぶ（' + state.places.length + '）');
    optAll.value = ALL;
    sel.appendChild(optAll);
    areas.forEach(function (a) {
      var o = el('option', null, a + '（' + counts[a] + '）');
      o.value = a;
      sel.appendChild(o);
    });
    sel.value = pickArea;
    $('pick-area-wrap').hidden = state.places.length === 0;

    var pick = $('pick-list');
    pick.textContent = '';
    state.places.filter(function (p) { return pickArea === ALL || placeArea(p) === pickArea; }).forEach(function (p) {
      var inToday = state.today.ids.indexOf(p.id) !== -1;
      var li = el('li', inToday ? 'picked' : '');
      var left = el('span', 'row-body');
      left.appendChild(el('span', 'mark', inToday ? '★' : '・'));
      var body = rowBody(p);
      body.style.display = 'inline-block';
      if (pickArea === ALL) body.insertBefore(el('span', 'area-tag', placeArea(p)), body.firstChild);
      left.appendChild(body);
      li.appendChild(left);
      var actions = el('span', 'row-actions');
      actions.appendChild(inToday
        ? cmdBtn(p.name + '　を　いきさき　から　はずす', 'はずす', 'remove', p.id)
        : cmdBtn(p.name + '　を　いきさき　に　くわえる', 'くわえる', 'add', p.id));
      li.appendChild(actions);
      pick.appendChild(li);
    });
    pick.hidden = state.places.length === 0;
    $('pick-empty').hidden = state.places.length !== 0;
    renderNear();
  }

  function removeFromToday(id) {
    var i = state.today.ids.indexOf(id);
    if (i === -1) return;
    state.today.ids.splice(i, 1);
    if (i < state.today.next) state.today.next--;
  }

  // リンクの既定動作（地図を開く）が終わってから「つぎ」を進める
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
      openDialog($('perm'));
      return;
    }
    // 許可しない設定: 自動では開かず、次の住所へ進めるだけ
    advanceAfterOpen(index);
    toast('じどう　で　は　ひらかない　せってい　だよ。「' + target.name + '」は　いきさき　を　タップ　して　ひらいてね。');
  }

  function onTodayListClick(ev) {
    var btn = ev.target.closest('button[data-action]');
    if (btn) {
      removeFromToday(btn.dataset.id);
      save();
      renderToday();
      return;
    }
    // 行を直接タップして開いた場合は、その次の住所を「つぎへ」の対象にする
    var a = ev.target.closest('a.place');
    if (a) advanceAfterOpen(Number(a.dataset.index));
  }

  function onPickClick(ev) {
    var btn = ev.target.closest('button[data-action]');
    if (!btn) return;
    var p = placeById(btn.dataset.id);
    if (!p) return;
    if (btn.dataset.action === 'add') {
      if (state.today.ids.length >= LIMITS.today) { toast('いきさき　は　' + LIMITS.today + '　かしょ　まで。'); return; }
      if (state.today.ids.indexOf(p.id) === -1) state.today.ids.push(p.id);
      toast('「' + p.name + '」を　いきさき　に　くわえた！');
    } else {
      removeFromToday(p.id);
    }
    save();
    renderToday();
  }

  /* ---------- じゅうしょ いちらん ---------- */
  function renderPlaces() {
    var list = $('place-list');
    list.textContent = '';
    state.places.forEach(function (p, i) {
      var li = el('li');
      li.appendChild(mapLink(p, pad(i + 1)));
      list.appendChild(li);
    });
    list.hidden = state.places.length === 0;
    $('empty').hidden = state.places.length !== 0;
    talkPlaces();
  }

  /* ---------- せってい ---------- */
  function renderManage() {
    var list = $('manage-list');
    list.textContent = '';
    state.places.forEach(function (p, i) {
      var li = el('li');
      li.appendChild(rowBody(p));
      var actions = el('span', 'row-actions');
      var up = cmdBtn(p.name + '　を　うえ　へ', '↑', 'up', p.id);
      up.disabled = i === 0;
      var down = cmdBtn(p.name + '　を　した　へ', '↓', 'down', p.id);
      down.disabled = i === state.places.length - 1;
      actions.appendChild(up);
      actions.appendChild(down);
      actions.appendChild(cmdBtn(p.name + '　を　なおす', 'なおす', 'edit', p.id));
      actions.appendChild(cmdBtn(p.name + '　を　けす', 'けす', 'delete', p.id, 'danger'));
      li.appendChild(actions);
      list.appendChild(li);
    });
    list.hidden = state.places.length === 0;
    $('manage-empty').hidden = state.places.length !== 0;
    talkSettings();

    document.querySelectorAll('input[name="autoOpen"], input[name="mode"], input[name="nearOk"]').forEach(function (r) {
      r.checked = r.value === state[r.name];
      r.parentNode.classList.toggle('on', r.checked);
    });
  }

  function resetForm() {
    editingId = null;
    $('place-form').reset();
    areaTouched = false;
    $('form-title').textContent = 'ばしょ　を　とうろく';
    $('f-submit').textContent = 'とうろく　する';
    talkSettings();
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
    var memo = cleanMemo($('f-memo').value, LIMITS.memo);
    var areaIn = clean($('f-area').value, LIMITS.area);
    var area = (areaIn && areaIn !== areaOf(address)) ? areaIn : ''; // じどう と おなじ なら ほぞん しない
    if (!name) { showError('なまえ　を　おしえて。'); $('f-name').focus(); return; }
    if (!address) { showError('じゅうしょ　を　おしえて。'); $('f-address').focus(); return; }

    var wasEditing = !!editingId;
    if (editingId) {
      var target = placeById(editingId);
      if (target) {
        target.name = name; target.address = address; target.area = area; target.memo = memo;
        if (!cleanGeo(target.geo, address)) delete target.geo;
      }
    } else {
      if (state.places.length >= LIMITS.places) { showError('とうろく　できる　の　は　' + LIMITS.places + '　かしょ　まで。'); return; }
      state.places.push({ id: newId(), name: name, address: address, area: area, memo: memo });
    }
    if (!save()) return;
    toast(wasEditing ? '「' + name + '」を　なおした。' : '「' + name + '」を　とうろく　した！');
    resetForm();
    renderAll();
  }

  function onManageClick(ev) {
    var btn = ev.target.closest('button[data-action]');
    if (!btn) return;
    var p = placeById(btn.dataset.id);
    if (!p) return;
    var action = btn.dataset.action;

    if (action === 'edit') {
      editingId = p.id;
      $('f-name').value = p.name;
      $('f-address').value = p.address;
      $('f-memo').value = p.memo;
      $('f-area').value = placeArea(p);
      areaTouched = !!p.area;
      $('form-title').textContent = 'ばしょ　を　なおす';
      $('f-submit').textContent = 'なおす';
      talkSettings();
      $('f-cancel').hidden = false;
      $('form-error').hidden = true;
      $('place-form').scrollIntoView({ block: 'center' });
      $('f-name').focus();
      return;
    }
    if (action === 'delete') {
      ask('「' + p.name + '」を　けして　いい？').then(function (yes) {
        if (!yes) return;
        var idx = state.places.indexOf(p);
        if (idx === -1) return;
        state.places.splice(idx, 1);
        removeFromToday(p.id);
        if (editingId === p.id) resetForm();
        save();
        renderAll();
        toast('「' + p.name + '」を　けした。');
      });
      return;
    }
    var idx = state.places.indexOf(p);
    var to = action === 'up' ? idx - 1 : idx + 1;
    if (to < 0 || to >= state.places.length) return;
    state.places.splice(idx, 1);
    state.places.splice(to, 0, p);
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
    if (file.size > LIMITS.importBytes) { toast('ファイル　が　おおきすぎる。'); return; }
    var reader = new FileReader();
    reader.onload = function () {
      var parsed;
      try { parsed = JSON.parse(String(reader.result)); }
      catch (e) { toast('この　ファイル　は　よみこめない。'); return; }
      var next = sanitize(parsed);
      if (next.places.length === 0) { toast('つかえる　ばしょ　が　みつからない。'); return; }
      var apply = function () {
        next.autoOpen = state.autoOpen; // 許可はこの端末で本人が与えたものだけを使う
        next.nearOk = state.nearOk;
        state = next;
        save();
        resetForm();
        renderAll();
        toast(next.places.length + '　かしょ　を　よみこんだ！');
      };
      if (!state.places.length) { apply(); return; }
      ask('いま　の　' + state.places.length + '　かしょ　を、ファイル　の　' + next.places.length + '　かしょ　で　おきかえて　いい？').then(function (yes) { if (yes) apply(); });
    };
    reader.onerror = function () { toast('よみこみ　に　しっぱい　した。'); };
    reader.readAsText(file);
  }

  /* ---------- 画面切替 ---------- */
  function route() {
    var view = location.hash === '#/settings' ? 'settings' : (location.hash === '#/places' ? 'places' : 'today');
    ['today', 'places', 'settings'].forEach(function (v) { $('view-' + v).hidden = v !== view; });
    document.querySelectorAll('.top .cmd').forEach(function (a) {
      if (a.dataset.nav === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
  }

  function renderAll() { renderToday(); renderPlaces(); renderManage(); }

  /* ---------- おすすめ: いま いる ばしょ から いちばん ちかい ばしょ ---------- */
  // いま いる ばしょ は メモリ の なか だけ。ほぞん も 送信 も しない
  var GSI = 'https://msearch.gsi.go.jp/address-search/AddressSearch?q=';
  var nearResult = null; // [{ id, d }]
  var nearMissing = 0;
  var nearBusy = false;

  function distanceM(a, b) {
    var R = 6371000, rad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function fmtDist(m) {
    if (m < 1000) return 'やく　' + Math.max(10, Math.round(m / 10) * 10) + 'm';
    if (m < 10000) return 'やく　' + (Math.round(m / 100) / 10) + 'km';
    return 'やく　' + Math.round(m / 1000) + 'km';
  }

  function renderNear() {
    $('near-win').hidden = state.places.length === 0;
    var list = $('near-list');
    list.textContent = '';
    var rows = (nearResult || []).filter(function (r) { return placeById(r.id); }).slice(0, 3);
    rows.forEach(function (r, i) {
      var p = placeById(r.id);
      var inToday = state.today.ids.indexOf(p.id) !== -1;
      var li = el('li', i === 0 ? 'best' : '');
      var a = mapLink(p, i === 0 ? '★' : String(i + 1));
      a.querySelector('.place-body').insertBefore(el('span', 'place-dist', 'ここ　から　' + fmtDist(r.d)), a.querySelector('.place-name'));
      li.appendChild(a);
      li.appendChild(inToday
        ? cmdBtn(p.name + '　を　いきさき　から　はずす', 'はずす', 'remove', p.id)
        : cmdBtn(p.name + '　を　いきさき　に　くわえる', 'くわえる', 'add', p.id));
      list.appendChild(li);
    });
    list.hidden = rows.length === 0;
    var note = $('near-note');
    note.hidden = !nearResult || nearMissing === 0;
    note.textContent = nearMissing ? 'じゅうしょ　から　いち　が　わからなかった　ばしょ：' + nearMissing + '　かしょ（じゅうしょ　を　くわしく　すると　みつかる　かも）' : '';
  }

  function getPosition() {
    return new Promise(function (resolve, reject) {
      navigator.geolocation.getCurrentPosition(function (pos) {
        resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude });
      }, reject, { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 });
    });
  }

  // こくどちりいん の じゅうしょ けんさく で 1けん しらべる（おくる の は じゅうしょ だけ）
  function geocode(p) {
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 10000);
    return fetch(GSI + encodeURIComponent(p.address), {
      credentials: 'omit', referrerPolicy: 'no-referrer', mode: 'cors', signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      if (!res.ok) throw new Error('http ' + res.status);
      return res.json();
    }).then(function (data) {
      var c = Array.isArray(data) && data[0] && data[0].geometry && data[0].geometry.coordinates;
      var geo = Array.isArray(c) ? cleanGeo({ lat: c[1], lng: c[0], a: p.address }, p.address) : null;
      if (geo) p.geo = geo;
      return !!geo;
    }).catch(function () { return false; }).then(function (ok) { clearTimeout(timer); return ok; });
  }

  function geocodeMissing() {
    var todo = state.places.filter(function (p) { return !cleanGeo(p.geo, p.address); });
    var i = 0;
    function worker() {
      if (i >= todo.length) return Promise.resolve();
      var p = todo[i++];
      return geocode(p).then(worker);
    }
    return Promise.all([worker(), worker(), worker()]).then(function () {
      if (todo.length) save();
    });
  }

  function confirmNear() {
    if (state.nearOk === 'granted') return Promise.resolve(true);
    if (state.nearOk === 'denied') {
      toast('せってい　で「ちかく　さがし」が　ゆるされて　いないよ。');
      return Promise.resolve(false);
    }
    return ask('ちかく　を　さがす　には、とうろく　した　じゅうしょ　を　こくどちりいん　の　サービス　に　おくって　いち　を　しらべる　よ。いま　いる　ばしょ　は　おくらない。つかって　いい？').then(function (yes) {
      state.nearOk = yes ? 'granted' : 'denied';
      save();
      renderManage();
      if (!yes) toast('わかった。せってい　で　いつでも　かえられるよ。');
      return yes;
    });
  }

  function onNearClick() {
    if (nearBusy || !state.places.length) return;
    if (!navigator.geolocation || !window.fetch) { toast('この　ブラウザ　では　いま　いる　ばしょ　が　わからない。'); return; }
    confirmNear().then(function (ok) {
      if (!ok) return;
      nearBusy = true;
      var btn = $('btn-near');
      btn.disabled = true;
      btn.textContent = 'さがして　いる…';
      var done = function () { nearBusy = false; btn.disabled = false; btn.textContent = 'ちかく　を　さがす'; };
      Promise.all([getPosition(), geocodeMissing()]).then(function (r) {
        var here = r[0];
        var found = [];
        nearMissing = 0;
        state.places.forEach(function (p) {
          var g = cleanGeo(p.geo, p.address);
          if (g) found.push({ id: p.id, d: distanceM(here, g) }); else nearMissing++;
        });
        found.sort(function (a, b) { return a.d - b.d; });
        nearResult = found;
        done();
        renderNear();
        if (found.length) {
          toast('「' + placeById(found[0].id).name + '」が　いちばん　ちかいよ！（' + fmtDist(found[0].d) + '）');
          scrollToWin('near-win')();
        } else {
          toast('ばしょ　の　いち　が　わからなかった。でんぱ　の　よい　ところ　で　もう　いちど　ためしてね。');
        }
      }, function (err) {
        done();
        toast(err && err.code === 1
          ? 'いま　いる　ばしょ　を　つかう　の　が　ゆるされて　いない。スマホ　の　せってい　を　みてね。'
          : 'いま　いる　ばしょ　が　わからなかった。もう　いちど　ためしてね。');
      });
    });
  }

  /* ---------- 起動 ---------- */
  /* ---------- エリア の プルダウン ---------- */
  $('pick-area').addEventListener('change', function (e) { pickArea = e.target.value; renderToday(); });

  /* ---------- とうろく: エリア を じゅうしょ から じどう で いれる ---------- */
  var areaTouched = false;
  $('f-address').addEventListener('input', function () {
    if (areaTouched) return;
    var a = areaOf(clean($('f-address').value, LIMITS.address));
    $('f-area').value = a === 'そのほか' ? '' : a;
  });
  $('f-area').addEventListener('input', function () { areaTouched = $('f-area').value.trim() !== ''; });

  /* ---------- ながおし で メモ ---------- */
  var LONG_PRESS_MS = 550;
  var press = null, suppressClick = false;
  function cancelPress() {
    if (!press) return;
    clearTimeout(press.timer);
    press.a.classList.remove('pressing');
    press = null;
  }
  function bindLongPress(listEl) {
    listEl.addEventListener('pointerdown', function (e) {
      suppressClick = false;
      var a = e.target.closest('a.place');
      if (!a || (e.pointerType === 'mouse' && e.button !== 0)) return;
      cancelPress();
      a.classList.add('pressing');
      press = { a: a, x: e.clientX, y: e.clientY, timer: setTimeout(function () {
        a.classList.remove('pressing');
        press = null;
        suppressClick = true; // この あと に くる タップ（ちず を ひらく）は とめる
        if (navigator.vibrate) navigator.vibrate(15);
        openMemo(a.dataset.id);
      }, LONG_PRESS_MS) };
    });
    listEl.addEventListener('pointermove', function (e) {
      if (press && Math.abs(e.clientX - press.x) + Math.abs(e.clientY - press.y) > 12) cancelPress();
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (t) { listEl.addEventListener(t, cancelPress); });
    // Android の ながおし・パソコン の 右クリック・キーボード の メニューキー
    listEl.addEventListener('contextmenu', function (e) {
      var a = e.target.closest('a.place');
      if (!a) return;
      e.preventDefault();
      cancelPress();
      openMemo(a.dataset.id);
    });
    listEl.addEventListener('click', function (e) {
      if (!suppressClick) return;
      suppressClick = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
  }
  bindLongPress($('today-list'));
  bindLongPress($('place-list'));
  bindLongPress($('near-list'));

  var memoId = null;
  function updateMemoCount() { $('memo-count').textContent = String(Array.from($('memo-text').value).length); }
  function openMemo(id) {
    var p = placeById(id);
    var d = $('memo');
    if (!p || d.open) return;
    memoId = id;
    $('memo-title').textContent = '「' + p.name + '」　の　メモ';
    $('memo-address').textContent = p.address;
    $('memo-text').value = p.memo || '';
    updateMemoCount();
    openDialog(d);
    $('memo-text').focus();
  }
  $('memo-text').addEventListener('input', updateMemoCount);
  $('memo-save').addEventListener('click', function () {
    var p = placeById(memoId);
    closeDialog($('memo'));
    if (!p) return;
    p.memo = cleanMemo($('memo-text').value, LIMITS.memo);
    if (!save()) return;
    renderAll();
    toast(p.memo ? '「' + p.name + '」の　メモ　を　かきこんだ！' : '「' + p.name + '」の　メモ　を　けした。');
  });
  $('memo-cancel').addEventListener('click', function () { closeDialog($('memo')); });
  $('memo').addEventListener('cancel', function (e) { e.preventDefault(); closeDialog($('memo')); });

  $('btn-next').addEventListener('click', onNextClick);
  $('today-list').addEventListener('click', onTodayListClick);
  $('pick-list').addEventListener('click', onPickClick);
  $('near-list').addEventListener('click', onPickClick);
  $('btn-near').addEventListener('click', onNearClick);
  $('btn-restart').addEventListener('click', function () {
    state.today.next = 0;
    save();
    renderToday();
  });
  function clearToday() {
    ask('いきさき　を　クリア　して　いい？（ばしょ　いちらん　は　きえないよ）').then(function (yes) {
      if (!yes) return;
      state.today = { ids: [], next: 0 };
      save();
      renderToday();
      toast('いきさき　を　クリア　した。');
    });
  }
  $('btn-clear-today').addEventListener('click', clearToday);

  // 許可ダイアログ: 「はい」はリンクなので、押した操作でそのまま Google マップが開く
  $('perm-allow').addEventListener('click', function () {
    var index = state.today.next;
    state.autoOpen = 'granted';
    save();
    closeDialog($('perm'));
    renderManage();
    advanceAfterOpen(index);
  });
  $('perm-deny').addEventListener('click', function () {
    state.autoOpen = 'denied';
    save();
    closeDialog($('perm'));
    renderManage();
    toast('わかった。じどう　で　は　ひらかない。せってい　で　いつでも　かえられるよ。');
  });
  $('perm').addEventListener('cancel', function (e) { e.preventDefault(); closeDialog($('perm')); });

  $('place-form').addEventListener('submit', onSubmit);
  $('f-cancel').addEventListener('click', resetForm);
  $('manage-list').addEventListener('click', onManageClick);
  document.querySelectorAll('input[name="autoOpen"], input[name="mode"], input[name="nearOk"]').forEach(function (r) {
    r.addEventListener('change', function () {
      if (r.name === 'autoOpen' && PERMS.indexOf(r.value) !== -1) state.autoOpen = r.value;
      if (r.name === 'nearOk' && PERMS.indexOf(r.value) !== -1) state.nearOk = r.value;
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
    if (!state.places.length) { toast('けす　データ　が　ないよ。'); return; }
    ask('ばしょ　を　ぜんぶ　けすよ。もと　には　もどせない。ほんとう　に　いい？').then(function (yes) {
      if (!yes) return;
      state.places = [];
      state.today = { ids: [], next: 0 };
      save();
      resetForm();
      renderAll();
      toast('ばしょ　を　ぜんぶ　けした。');
    });
  });
  // 別タブでの変更を反映
  window.addEventListener('storage', function (ev) {
    if (ev.key === STORAGE_KEY) { state = load(); renderAll(); }
  });
  window.addEventListener('hashchange', route);

  // オープニング: 約3秒の演出のあと「はじめる」で本画面へ。途中でタップするとスキップ
  var opening = $('opening');
  var wrap = document.querySelector('.wrap');
  function focusStart() { if (!opening.hidden) $('op-start').focus({ preventScroll: true }); }
  function finishOpening() { opening.classList.add('op-skip'); focusStart(); }
  $('op-start').addEventListener('animationend', focusStart);
  if (reduceMotion) focusStart();
  function closeOpening() {
    opening.classList.add('op-out');
    wrap.removeAttribute('inert');
    document.body.classList.remove('op-lock');
    setTimeout(function () { opening.hidden = true; }, reduceMotion ? 0 : 400);
  }
  opening.addEventListener('click', function (e) {
    if (e.target.closest('#op-start')) closeOpening(); else finishOpening();
  });

  renderAll();
  route();
  window.__onetapReady = true;
  document.getElementById('boot').hidden = true;

  // スマホのホーム画面から電波がなくても起動できるようにする（https で公開したときのみ有効）
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }
})();
