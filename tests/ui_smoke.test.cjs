// 画面コードの通し試験（ブラウザ無しで実行するため、最小限の DOM 代役を使う。仕様 §7-5）
// public/index.html の script をそのまま 3 人分の独立した環境で動かし、
// 入口→楽屋→開演→お題→担当→演技→投票→正解発表→…→授賞式→もう1ゲーム→中止、と進める。
// 他人の担当が画面に出ないこと、実行時エラーが無いことを確かめる。見た目（CSS）は検査しない。
// DOM 代役は短歌・ポーカーの試験と同じもの。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../src/famnet.js');
const G = require('../src/game.js');
const { createMock } = require('./mock_rtdb.cjs');
const { combinedRules } = require(path.join(__dirname, '..', '..', 'ゲーム仕様書', 'tools', 'make_rules.cjs'));
const ODAI = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'odai.json'), 'utf8'));

// ---- DOM 代役 ----
class Text { constructor(t) { this.nodeType = 3; this.data = String(t); this.parent = null; } get textContent() { return this.data; } }
class El {
  constructor(tag) { this.nodeType = 1; this.tagName = tag.toUpperCase(); this.attrs = {}; this.children = []; this.parent = null; this.ls = {}; this.style = {}; this.value = ''; this.checked = false; this.disabled = false; this._cls = new Set(); }
  get className() { return [...this._cls].join(' '); }
  set className(v) { this._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get classList() { const s = this._cls; return { toggle: (c, on) => (on ?? !s.has(c)) ? s.add(c) : s.delete(c), add: (c) => s.add(c), contains: (c) => s.has(c) }; }
  get id() { return this.attrs.id; }
  set id(v) { this.attrs.id = v; }
  set innerHTML(v) { this.children = []; this.html = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  setAttribute(k, v) { if (k === 'value') this.value = v; else if (k === 'disabled') this.disabled = true; else if (k === 'class') this.className = v; this.attrs[k] = String(v); }
  get textContent() { return this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this.replaceChildren(new Text(v)); }
  append(...xs) { for (const x of xs) { const n = (x == null || typeof x !== 'object') ? new Text(String(x)) : x; n.parent = this; this.children.push(n); } }
  replaceChildren(...xs) { this.children = []; this.append(...xs); }
  addEventListener(t, f) { (this.ls[t] = this.ls[t] || []).push(f); }
  fire(t, ev) { for (const f of this.ls[t] || []) f(Object.assign({ type: t, target: this, preventDefault() {}, isComposing: false }, ev)); }
  all() { const out = []; const rec = (n) => { for (const c of n.children) if (c.nodeType === 1) { out.push(c); rec(c); } }; rec(this); return out; }
}
const isLocalUrl = (u) => { const h = new URL(String(u)).hostname; return h === '127.0.0.1' || h === 'localhost'; };
const localOnlyFetch = (u, o) => { if (!isLocalUrl(u)) throw new Error('試験で外部に接続しようとしました: ' + u); return globalThis.fetch(u, o); };
class LocalOnlyEventSource extends globalThis.EventSource {
  constructor(u, o) { if (!isLocalUrl(u)) throw new Error('試験で外部に接続しようとしました: ' + u); super(u, o); }
}
function makeEnv(origin, errors, label) {
  const store = new Map();
  const body = new El('body');
  const appEl = new El('div'); appEl.attrs.id = 'app';
  const toastEl = new El('div'); toastEl.attrs.id = 'toast';
  body.append(appEl, toastEl);
  const timers = [];
  const u = new URL(origin);
  const loc = { hash: u.hash, search: u.search, pathname: u.pathname, origin: u.origin, hostname: u.hostname, href: u.href, reload() {} };
  const ctx = {
    console: { log() {}, warn() {}, error: (...a) => errors.push(label + ': ' + a.map((x) => (x && x.stack) || x).join(' ')) },
    document: {
      createElement: (t) => new El(t), createTextNode: (t) => new Text(t),
      getElementById: (id) => body.all().find((e) => e.id === id) || null,
      addEventListener() {}, visibilityState: 'visible', body,
    },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    location: loc,
    history: { replaceState: () => { loc.hash = ''; } },
    navigator: {},
    confirm: () => true, prompt: () => {},
    setTimeout, clearTimeout,
    setInterval: (f, ms) => { const t = setInterval(f, ms); timers.push(t); return t; },
    URL, URLSearchParams, TextEncoder, TextDecoder, crypto: globalThis.crypto, atob, btoa, fetch: localOnlyFetch, EventSource: LocalOnlyEventSource,
    addEventListener() {},
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  return { ctx, appEl, toastEl, store, stop: () => timers.forEach(clearInterval) };
}

const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1]);
async function until(fn, label, ms = 6000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 15)); }
  throw new Error('timeout: ' + label);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const btn = (env, re) => env.appEl.all().find((e) => e.tagName === 'BUTTON' && re.test(e.textContent) && !e.disabled && e.style.display !== 'none');
const has = (env, re) => re.test(env.appEl.textContent);
const noJunk = (users, where) => users.forEach((u) => assert.ok(!/null|undefined|NaN|\[object/.test(u.appEl.textContent), where + ': ' + u.name + ' の画面に null/undefined/NaN: ' + u.appEl.textContent.slice(0, 300)));

test('画面: 3人で 入口→楽屋→開演→担当→演技→投票→正解発表→授賞式→もう1ゲーム→中止', { timeout: 90000 }, async () => {
  const PASS = 'ui-engiha-pass-0123456789';
  const fk = await F.familyKey(PASS);
  const mock = createMock(combinedRules(fk));
  const dbPort = await mock.listen();
  const db = encodeURIComponent('http://127.0.0.1:' + dbPort);
  const errors = [];
  const names = ['はは', 'ちち', 'むすめ'];
  const users = names.map((name) => {
    const env = makeEnv('http://127.0.0.1:8080/engiha/?db=' + db + '#' + encodeURIComponent(PASS), errors, name);
    env.name = name;
    for (const s of scripts) vm.runInContext(s, env.ctx, { filename: 'index.html' });
    return env;
  });
  const onUnhandled = (e) => errors.push('unhandled: ' + (e && e.stack || e));
  process.on('unhandledRejection', onUnhandled);
  const server = () => mock.tree()[fk][G.ID];
  const view = () => G.derive(server());
  try {
    // 入口: 名前とアイコン（合言葉はリンクから）
    for (const [k, u] of users.entries()) {
      assert.ok(has(u, /楽屋に入る/), '入口');
      assert.ok(has(u, /声と表情だけで演じて/));
      u.appEl.all().find((e) => e.tagName === 'INPUT').value = u.name;
      u.appEl.all().filter((e) => e.tagName === 'BUTTON' && e.parent && e.parent.className === 'icons')[k].fire('click');
      btn(u, /楽屋に入る/).fire('click');
    }
    await until(() => users.every((u) => btn(u, /開演する（3人で始める）/)), '楽屋に3人');
    noJunk(users, '楽屋');
    assert.ok(has(users[0], /演技派賞 0回/));
    assert.ok(users[0].appEl.all().some((e) => e.tagName === 'A' && e.className === 'home' && e.getAttribute('href') === '/'), '🏠');
    // 楽屋の「時間制限」の切り替え（U3）: 押すと全員の画面が変わる。1ゲーム目は「あり」に戻して遊ぶ
    assert.ok(users.every((u) => has(u, /時間制限: あり/)));
    btn(users[2], /時間制限: あり/).fire('click');
    await until(() => server().settings && server().settings.untimed === true && users.every((u) => has(u, /時間制限: なし（ゆっくり）/)), '時間制限: なし');
    btn(users[0], /時間制限: なし/).fire('click');
    await until(() => server().settings.untimed === false && users.every((u) => has(u, /時間制限: あり/)), '時間制限: あり に戻す');
    btn(users[1], /開演する/).fire('click');

    // お題発表 → 自分の担当 → おぼえた
    await until(() => users.every((u) => has(u, /今回のことば/)), 'お題発表');
    const t1 = view();
    const od = ODAI.items.find((x) => x.id === t1.table.meta.odai);
    assert.equal(t1.table.meta.host, server().presence && Object.keys(server().presence).find((p) => server().presence[p].name === 'ちち'), '押した人が座長');
    for (const u of users) { assert.ok(has(u, new RegExp(od.scenes[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))), '8場面'); btn(u, /自分の担当を見る/).fire('click'); }
    await until(() => users.every((u) => has(u, /あなたの担当/)), '担当');
    noJunk(users, '担当');
    const seatOf = (u) => t1.table.meta.players.indexOf(t1.table.meta.players.find((p) => t1.table.meta.names[p] === u.name));
    for (const u of users) {
      const s = seatOf(u), role = t1.table.meta.roles[s];
      const card = u.appEl.all().find((e) => e.className.includes('myrole'));
      assert.match(card.textContent, new RegExp('あなたの担当' + 'ABCDEFGH'[role]), u.name + ' の担当');
      // 他人の担当（自分と違う担当の場面）が担当カードに出ない
      for (let o = 0; o < 3; o++) if (o !== s && t1.table.meta.roles[o] !== role) assert.ok(!card.textContent.includes(od.scenes[t1.table.meta.roles[o]]), '他人の担当が見えない');
      assert.ok(has(u, new RegExp('3人中 ' + (t1.table.meta.order.indexOf(s) + 1) + '番目')), '出番');
    }
    for (const u of users) btn(u, /^おぼえた$/).fire('click');

    // 3人が順に演技 → 投票 → 正解発表
    for (let turn = 0; turn < 3; turn++) {
      await until(() => view().st.phase === 'act' && view().st.turn === turn, (turn + 1) + '番目の演技');
      const st = view().st;
      const actor = users.find((u) => seatOf(u) === st.actor);
      const others = users.filter((u) => u !== actor);
      await until(() => has(actor, /あなたの番です/) && others.every((u) => has(u, /さんの演技中/)), '演技の画面');
      noJunk(users, '演技');
      assert.ok(has(actor, /このことばを演じて/));
      btn(actor, /演技おわり/).fire('click');
      await until(() => others.every((u) => has(u, /どの場面？/)) && has(actor, /みんなが投票中/), '投票の画面');
      noJunk(users, '投票');
      const role = t1.table.meta.roles[st.actor];
      for (const [i, u] of others.entries()) {
        const pick = i === 0 ? role : (role + 1) % 8; // 1人は正解、1人ははずれ
        const choices = u.appEl.all().filter((e) => e.tagName === 'BUTTON' && e.className.includes('scene'));
        assert.equal(choices.length, 8);
        choices[pick].fire('click');
        btn(u, new RegExp('ABCDEFGH'[pick] + 'で投票する')).fire('click');
      }
      await until(() => users.every((u) => has(u, /の正解は/)), '正解発表');
      noJunk(users, '正解発表');
      assert.ok(users.every((u) => has(u, /2人中 1人が正解/)));
      assert.ok(has(actor, /\+1点/));
      if (turn < 2) btn(actor, /次の人へ/).fire('click');
      else btn(actor, /授賞式へ/).fire('click');
    }

    // 授賞式（全員1点ずつ当てて、演じた人も1点ずつ → 同点なら全員）
    await until(() => users.every((u) => has(u, /授賞式/) && has(u, /主演賞/)), '授賞式');
    noJunk(users, '授賞式');
    const st = view().st;
    assert.equal(st.phase, 'result');
    await until(() => server().hall && Object.keys(server().hall).length === 1, '演技派賞の記録');
    await until(() => users.every((u) => has(u, /通算の演技派賞：/)), '通算の表示');

    assert.equal(view().table.meta.untimed, undefined, '1ゲーム目は時間制限あり');
    // もう1ゲーム（2人が同時に押しても1つ）。2ゲーム目は時間制限なし（設定は直接書く。授賞式に切り替えは無い）
    const put = (p, v) => fetch('http://127.0.0.1:' + dbPort + '/' + fk + '/' + G.ID + '/' + p + '.json', { method: 'PUT', body: JSON.stringify(v) });
    await put('settings', { untimed: true });
    await sleep(400); // SSE で各端末に届くのを待つ
    const oldTid = view().table.id;
    btn(users[0], /もう1ゲーム/).fire('click');
    btn(users[2], /もう1ゲーム/).fire('click');
    await until(() => server().current && server().current !== oldTid && users.every((u) => has(u, /今回のことば/)), '2ゲーム目');
    await until(() => server().used && Object.keys(server().used).length === 2, 'お題は2つ目（used は current のあとに書く）');
    assert.notEqual(view().table.meta.odai, t1.table.meta.odai, '同じお題は続けて出ない');

    // 2ゲーム目: おぼえた → 「お題の一覧にもどる」が効く → 演じる人がいなくなったら「いないので飛ばす」
    const t2 = view();
    const seat2 = (u) => t2.table.meta.players.findIndex((p) => t2.table.meta.names[p] === u.name);
    for (const u of users) btn(u, /自分の担当を見る/).fire('click');
    await until(() => users.every((u) => btn(u, /^おぼえた$/)), '担当（2ゲーム目）');
    assert.equal(t2.table.meta.untimed, true, '2ゲーム目は時間制限なし');
    await until(() => users.every((u) => has(u, /全員がおぼえたら演技へ/) && !has(u, /秒で演技へ/)), '時間制限なしの担当の画面');
    for (const u of users) btn(u, /^おぼえた$/).fire('click');
    await until(() => view().st.phase === 'act', '2ゲーム目の演技');
    // 演技に入る前の画面でも、一覧と担当を行き来できる（おぼえた後でも）は単体では見えにくいので、演技の画面に移ったことだけ確かめる
    const actor2 = users.find((u) => seat2(u) === view().st.actor);
    const rest2 = users.filter((u) => u !== actor2);
    const actorPid = t2.table.meta.players[view().st.actor];
    actor2.stop(); // 演じる人の端末が止まった（presence を書かなくなる）
    await put('presence/' + actorPid, { name: actor2.name, lastSeen: 1 }); // 45秒より前に見えたのが最後
    await until(() => rest2.every((u) => btn(u, /さんがいないので飛ばす/)), '「いないので飛ばす」が出る');
    btn(rest2[0], /さんがいないので飛ばす/).fire('click');
    await until(() => view().st.turn === 1, '飛ばして次の人へ');
    assert.equal(view().st.turns[0].skipped, true);
    // 時間制限なしの投票: 秒数（円と棒）が出ず、抜けた人の票を待ちつづける → 中止で戻る
    const actor3 = rest2.find((u) => seat2(u) === view().st.actor);
    const voter3 = rest2.find((u) => u !== actor3);
    await until(() => btn(actor3, /演技おわり/), '2番目の演技（2ゲーム目）');
    btn(actor3, /演技おわり/).fire('click');
    await until(() => has(voter3, /どの場面？/) && has(voter3, /全員の投票がそろったら正解発表へ/), '時間制限なしの投票の画面');
    const timers = (u) => u.appEl.all().filter((e) => e.className === 'timer' || e.className === 'timer hot' || e.className === 'bar');
    assert.ok(timers(voter3).length >= 2 && timers(voter3).every((e) => e.style.display === 'none'), '秒数の円と棒を隠す');
    voter3.appEl.all().filter((e) => e.tagName === 'BUTTON' && e.className.includes('scene'))[0].fire('click');
    btn(voter3, /Aで投票する/).fire('click');
    await until(() => has(voter3, /投票しました/) && has(actor3, /投票ずみ 1人 \/ 2人/), '1人だけ投票');
    await sleep(300);
    assert.equal(view().st.phase, 'vote', '抜けた人の票を待つ（時間切れにならない）');
    assert.equal(view().st.deadline, null);
    noJunk(rest2, '時間制限なしの投票');

    // 中止 → 楽屋（演技派賞の通算が出る）
    rest2[0].appEl.all().find((e) => e.tagName === 'BUTTON' && /ゲームを中止して楽屋に戻す/.test(e.textContent)).fire('click');
    await until(() => users.every((u) => has(u, /楽屋（待合室）/)), '中止で楽屋へ');
    assert.ok(!server().current);
    const hallNames = Object.values(server().hall).flatMap((x) => F.asArray(x.names));
    for (const nm of hallNames.filter((x) => x !== actor2.name)) await until(() => rest2.every((u) => has(u, new RegExp(nm + '[（\\s]*(あなた）)?演技派賞 1回'))), '楽屋で通算 1回: ' + nm);
    noJunk(users, '楽屋に戻った');
    await sleep(300);
    assert.deepEqual(errors, [], '実行時エラーが無い');
  } finally {
    process.off('unhandledRejection', onUnhandled);
    users.forEach((u) => { u.stop(); u.ctx.__closed = true; });
    mock.close();
  }
});

test('画面: DB の URL が届かなくても止まらず、つないでいます を出す', async () => {
  const errors = [];
  const env = makeEnv('http://127.0.0.1:8080/engiha/?db=' + encodeURIComponent('http://127.0.0.1:1') + '#' + encodeURIComponent('ui-engiha-pass-0123456789'), errors, 'x');
  env.store.set('tu.name', 'ばば');
  for (const s of scripts) vm.runInContext(s, env.ctx, { filename: 'index.html' });
  await until(() => has(env, /つないでいます/), 'つないでいます');
  env.stop();
});
