// 統合テスト: 模擬 RTDB（台帳の全ゲーム分の実ルール）に複数の端末をつなぐ（仕様 §7-4）
// 実行: node --experimental-eventsource --test tests/integration.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const F = require('../src/famnet.js');
const E = require('../src/engine.js');
const G = require('../src/game.js');
const { createMock } = require('./mock_rtdb.cjs');
const { combinedRules } = require(path.join(__dirname, '..', '..', 'ゲーム仕様書', 'tools', 'make_rules.cjs'));

const ODAI = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'odai.json'), 'utf8'));
const IDS = ODAI.items.map((x) => x.id);
const PASS = 'えんぎは試験の合言葉-0123456789';
let mock, base, fk, NOW = 1_000_000;
function seeded(seed) { let x = seed >>> 0; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; }; }

test.before(async () => {
  fk = await F.familyKey(PASS);
  mock = createMock(combinedRules(fk), { clock: () => NOW });
  base = 'http://127.0.0.1:' + (await mock.listen());
});
test.after(() => mock.close());

const server = () => { const t = mock.tree(); return (t && t[fk] && t[fk][G.ID]) || {}; };
let opened = [];
function client(pid, name) {
  const db = new F.DbClient(base, fk + '/' + G.ID);
  db.listen(() => {}, () => {});
  const c = { pid, name, db };
  opened.push(c);
  return c;
}
async function waitFor(fn, label, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error('timeout: ' + label);
}
test.afterEach(async () => {
  for (const c of opened) c.db.close();
  opened = [];
  const tmp = new F.DbClient(base, fk + '/' + G.ID);
  // ルールどおり1つずつ消す（tables や presence を丸ごとは消せない）
  const s = server();
  await tmp.remove('current');
  for (const tid of Object.keys(s.tables || {})) await tmp.remove('tables/' + tid);
  for (const pid of Object.keys(s.presence || {})) await tmp.remove('presence/' + pid);
  await tmp.remove('used');
  const mt = mock.tree();
  if (mt && mt[fk] && mt[fk][G.ID]) delete mt[fk][G.ID].hall; // hall は一度だけ書ける場所なので、試験の後始末だけ直接消す
});
async function join(cs) {
  for (const c of cs) await G.Actions.presence(c.db, c.pid, c.name);
  await waitFor(() => cs.every((c) => c.db.ready), 'ready');
  return F.onlinePlayers(server(), NOW, 0);
}
const view = (c) => G.derive(c.db.tree);
/** 全端末が、サーバーと同じ状態（再生の結果）になるまで待つ */
const sig = (tree) => { const v = G.derive(tree); return v.st ? JSON.stringify([v.table.id, v.st.phase, v.st.turn, v.st.scores, Object.keys(v.table.ok).length, v.st.votes]) : String(tree && tree.current); };
const synced = (cs) => waitFor(() => cs.every((c) => sig(c.db.tree) === sig(server())), '同期');

/** 全員が同じ規則で遊ぶ。投票は半分くらいが正解 */
async function playThrough(cs, rnd) {
  for (let guard = 0; guard < 400; guard++) {
    await synced(cs);
    const { table, st } = view(cs[0]);
    if (st.phase === 'result') return { table, st };
    const actor = cs.find((c) => c.pid === st.pids[st.actor]);
    if (st.phase === 'role') { await Promise.all(cs.map((c) => G.Actions.ok(c.db, table.id, c.pid))); continue; }
    if (st.phase === 'act') { await G.Actions.act(actor.db, table.id, table.log.length, { p: actor.pid, k: 'done' }); NOW += 1000; continue; }
    if (st.phase === 'vote') {
      // 全員がほぼ同時に投票（番号の取り合いは無い）
      await Promise.all(cs.filter((c) => c !== actor).map((c) => G.Actions.vote(c.db, table.id, st.turn, c.pid, rnd() < 0.5 ? table.meta.roles[st.actor] : Math.floor(rnd() * 8))));
      continue;
    }
    if (st.phase === 'reveal') { await G.Actions.act(actor.db, table.id, table.log.length, { p: actor.pid, k: 'next', f: st.mark }); continue; }
  }
  throw new Error('終わらない');
}

for (const n of [3, 10]) {
  test(n + '人で通しのゲーム（全員が同じ状態・得点の合計が合う・同時投票が全部数えられる・演技派賞が一度だけ）', async () => {
    const cs = Array.from({ length: n }, (_, i) => client('p' + i, '人' + i));
    const online = await join(cs);
    assert.equal(online.length, n);
    const tid = await G.Actions.start(cs[0].db, server(), online, cs[0].pid, IDS, seeded(n), NOW);
    assert.ok(tid);
    const { table, st } = await playThrough(cs, seeded(n + 1));
    for (const c of cs) assert.deepEqual(view(c).st.scores, st.scores, '全員の得点が同じ');
    for (const t of st.turns) assert.equal(Object.keys(t.votes).length, n - 1, '同時に投票しても全員分');
    const correct = st.turns.reduce((a, t) => a + t.correct.length, 0);
    assert.equal(st.scores.reduce((a, b) => a + b, 0), correct * 2, '当てた人の1点＋演じた人の1点');
    if (n === 10) assert.equal(new Set(table.meta.roles).size, 8);
    // 授賞式: 演技派賞を一度だけ書く（2人同時でも1つ）
    const d = G.duty(cs[0].db.tree, table, st, NOW);
    if (st.awards.actor.length === 0) assert.equal(d, null);
    else {
      assert.equal(d.kind, 'hall');
      const r = await Promise.all([G.Actions.hall(cs[0].db, tid, d.names), G.Actions.hall(cs[1].db, tid, d.names)]);
      assert.equal(r.filter(Boolean).length, 1);
      await waitFor(() => cs[0].db.tree.hall && cs[0].db.tree.hall[tid], 'hall');
      assert.equal(G.duty(cs[0].db.tree, table, st, NOW), null, '書いたあとは当番なし');
      const counts = G.hallCounts(cs[0].db.tree);
      for (const nm of d.names) assert.equal(counts[nm], 1);
    }
    assert.equal(typeof server().used[table.meta.odai], 'number', '出たお題が used に（時刻）');
    assert.equal(G.lastOdai(server()), table.meta.odai);
  });
}

test('開演の同時押しで1ゲームに決まる。決まっていない場所・形の違う記録は拒否', async () => {
  const cs = [client('a', 'はは'), client('b', 'ちち'), client('c', 'こ')];
  const online = await join(cs);
  const r = await Promise.all(cs.map((c, i) => G.Actions.start(c.db, server(), online, c.pid, IDS, seeded(10 + i), NOW)));
  assert.equal(r.filter(Boolean).length, 1);
  const tid = r.find(Boolean);
  await waitFor(() => Object.keys(server().tables).length === 1, '負けた側のテーブルが消える');
  assert.equal(Object.keys(server().used).length, 1, 'used は勝った1つだけ');
  const db = cs[0].db, D = F.DeniedError, T = 'tables/' + tid;
  const now = F.SERVER_TIME;
  await assert.rejects(db.put('junk', 1), D);
  await assert.rejects(db.put(T + '/junk', 1), D);
  await assert.rejects(db.put(T + '/meta/odai', 3), D, 'meta は書き換えられない');
  await assert.rejects(db.put(T + '/log/a0', { p: 'a', k: 'ok', t: now }), D, 'log の種類が違う');
  await assert.rejects(db.put(T + '/log/a0', { p: 'a', k: 'skip', t: now }), D, 'skip には印が要る');
  await assert.rejects(db.put(T + '/log/a0', { p: 'a', k: 'done', t: 5 }), D, '時刻のごまかし');
  await assert.rejects(db.put(T + '/log/x0', { p: 'a', k: 'done', t: now }), D, '番号の形');
  await assert.rejects(db.put(T + '/votes/0/b', { v: 8, t: now }), D, '投票は 0..7');
  await assert.rejects(db.put(T + '/votes/x/b', { v: 1, t: now }), D, '番は数字');
  await assert.rejects(db.put('used/3', true), D, 'used は時刻');
  await assert.rejects(db.put('used/abc', now), D);
  await assert.rejects(db.put('hall/zzz', { names: ['a'], t: now }), D, 'current でないゲームの hall');
  assert.equal(await G.Actions.ok(db, tid, 'a'), true);
  assert.equal(await G.Actions.ok(db, tid, 'a'), false, 'おぼえた は一度だけ');
  assert.equal(await G.Actions.vote(db, tid, 0, 'b', 3), true);
  assert.equal(await G.Actions.vote(cs[1].db, tid, 0, 'b', 4), false, '投票は一度だけ');
  assert.equal(await G.Actions.act(db, tid, 0, { p: 'a', k: 'done' }), true);
  assert.equal(await G.Actions.act(cs[1].db, tid, 0, { p: 'b', k: 'done' }), false, '同じ番号は先着1人');
  // 中止すると current もテーブルも消え、記録は書けない
  assert.equal(await G.Actions.abort(db, tid), true);
  await assert.rejects(db.put(T + '/ok/b', { t: now }), D);
  await assert.rejects(db.put('hall/' + tid, { names: ['a'], t: now }), D, '中止したゲームの hall');
});

test('授賞式のあと: もう1ゲームと待合室への同時押しで1つに決まり、そのあとは書けない', async () => {
  const cs = [client('a', 'はは'), client('b', 'ちち'), client('c', 'こ')];
  const online = await join(cs);
  const tid = await G.Actions.start(cs[0].db, server(), online, 'a', IDS, seeded(1), NOW);
  const { st } = await playThrough(cs, seeded(2));
  assert.equal(st.phase, 'result');
  const names = st.awards.actor.map((s) => ['はは', 'ちち', 'こ'][['a', 'b', 'c'].indexOf(st.pids[s])]);
  const res = await Promise.all([
    G.Actions.after(cs[0].db, cs[0].db.tree, tid, 'again', 'a', online, IDS, seeded(3), NOW, names),
    G.Actions.after(cs[1].db, cs[1].db.tree, tid, 'lobby', 'b', online, IDS, seeded(4), NOW, names),
    G.Actions.after(cs[2].db, cs[2].db.tree, tid, 'again', 'c', online, IDS, seeded(5), NOW, names),
  ]);
  assert.equal(res.filter(Boolean).length, 1, '1人だけが実行');
  const win = res.find(Boolean);
  if (win === 'lobby') assert.equal(server().current, undefined);
  else { assert.equal(server().current, win); assert.notEqual(win, tid); }
  if (names.length) assert.ok(server().hall[tid], '演技派賞は current を消す前に書かれる');
  await assert.rejects(cs[0].db.put('tables/' + tid + '/after', { k: 'lobby', by: 'a', t: F.SERVER_TIME }), F.DeniedError);
  await assert.rejects(cs[0].db.put('tables/' + tid + '/log/a99', { p: 'a', k: 'done', t: F.SERVER_TIME }), F.DeniedError);
});

test('授賞式で after だけ書かれて止まった: もう書けない（open 句）・当番が楽屋に戻す', async () => {
  const cs = [client('a', 'はは'), client('b', 'ちち'), client('c', 'こ')];
  const online = await join(cs);
  const tid = await G.Actions.start(cs[0].db, server(), online, 'a', IDS, seeded(7), NOW);
  // 選んだ人が after を書いた直後に止まった（current は残ったまま）
  await cs[0].db.put('tables/' + tid + '/after', { k: 'again', by: 'a', t: F.SERVER_TIME });
  assert.equal(server().current, tid);
  const D = F.DeniedError, T = 'tables/' + tid, now = F.SERVER_TIME;
  await assert.rejects(cs[1].db.put(T + '/ok/b', { t: now }), D, 'after のあとは ok を書けない');
  await assert.rejects(cs[1].db.put(T + '/votes/0/b', { v: 1, t: now }), D, 'after のあとは票を書けない');
  await assert.rejects(cs[1].db.put(T + '/log/a0', { p: 'b', k: 'done', t: now }), D, 'after のあとは記録を書けない');
  assert.equal(await G.Actions.after(cs[1].db, cs[1].db.tree, tid, 'lobby', 'b', online, IDS, seeded(8), NOW), false, 'ほかの人は選べない');
  // 当番: after から 8 秒たったら楽屋に戻す（授賞式でなくても、after がある時点で再生は授賞式とみなさないので、st を授賞式にして確かめる）
  await waitFor(() => cs[2].db.tree && cs[2].db.tree.tables && cs[2].db.tree.tables[tid] && cs[2].db.tree.tables[tid].after, 'after が届く');
  const { table } = view(cs[2]);
  const stR = { phase: 'result', awards: { actor: [] }, pids: table.meta.players };
  assert.equal(G.duty(cs[2].db.tree, table, stR, table.after.t + G.AFTER_STALL - 1), null);
  assert.deepEqual(G.duty(cs[2].db.tree, table, stR, table.after.t + G.AFTER_STALL), { kind: 'cleanup' });
  assert.equal(await G.Actions.cleanup(cs[2].db, tid), true);
  assert.equal(server().current, undefined, '楽屋に戻った');
  assert.equal(await G.Actions.cleanup(cs[1].db, tid), false, '二度目は何もしない');
});

test('投票の時間切れ: 投票しない人がいても、当番が to を書いて正解発表へ（その人は0点）', async () => {
  const cs = [client('a', 'はは'), client('b', 'ちち'), client('c', 'こ')];
  const online = await join(cs);
  const tid = await G.Actions.start(cs[0].db, server(), online, 'a', IDS, seeded(11), NOW);
  await Promise.all(cs.map((c) => G.Actions.ok(c.db, tid, c.pid)));
  await synced(cs);
  let { table, st } = view(cs[0]);
  assert.equal(st.phase, 'act');
  const actor = cs.find((c) => c.pid === st.pids[st.actor]);
  const voters = cs.filter((c) => c !== actor);
  NOW += 1000;
  await G.Actions.act(actor.db, tid, table.log.length, { p: actor.pid, k: 'done' });
  NOW += 1000;
  await G.Actions.vote(voters[0].db, tid, 0, voters[0].pid, table.meta.roles[st.actor]); // 1人だけ投票
  await synced(cs);
  ({ table, st } = view(cs[0]));
  assert.equal(st.phase, 'vote');
  const d = G.duty(cs[0].db.tree, table, st, st.deadline + G.TO_GRACE);
  assert.equal(d.kind, 'to'); assert.equal(d.f, 'vote:0');
  NOW = st.deadline + G.TO_GRACE;
  // 締め切り後に届いた票は書けるが数えない
  assert.equal(await G.Actions.vote(voters[1].db, tid, 0, voters[1].pid, table.meta.roles[st.actor]), true);
  assert.equal(await G.Actions.act(cs[0].db, tid, d.i, { p: 'a', k: 'to', f: d.f }), true);
  await synced(cs);
  ({ st } = view(cs[1]));
  assert.equal(st.phase, 'reveal');
  const vs = st.pids.indexOf(voters[0].pid), late = st.pids.indexOf(voters[1].pid);
  assert.equal(st.scores[vs], 1); assert.equal(st.scores[late], 0, '締め切り後の票は0点');
  assert.equal(st.scores[st.pids.indexOf(actor.pid)], 1);
});

test('時間切れの当番: 締め切り＋猶予を過ぎたら to を書き、その場面が進む', async () => {
  const cs = [client('a', 'はは'), client('b', 'ちち'), client('c', 'こ')];
  const online = await join(cs);
  const tid = await G.Actions.start(cs[0].db, server(), online, 'a', IDS, seeded(3), NOW);
  await synced(cs);
  let { table, st } = view(cs[1]);
  assert.equal(st.phase, 'role');
  assert.equal(G.duty(cs[1].db.tree, table, st, st.deadline + G.TO_GRACE - 1), null, '猶予の前は書かない');
  const d = G.duty(cs[1].db.tree, table, st, st.deadline + G.TO_GRACE);
  assert.equal(d.kind, 'to'); assert.equal(d.f, 'role:0');
  NOW = st.deadline + G.TO_GRACE; // 模擬サーバーの時計を進める
  assert.equal(await G.Actions.act(cs[1].db, tid, d.i, { p: 'b', k: 'to', f: d.f }), true);
  await synced(cs);
  ({ table, st } = view(cs[2]));
  assert.equal(st.phase, 'act');
  assert.equal(G.duty(cs[2].db.tree, table, st, NOW + 999999), null, '演技は制限なし');
});

test('お題が一巡したら used を空にして、直前以外から選び直す', async () => {
  const cs = [client('a', 'はは'), client('b', 'ちち'), client('c', 'こ')];
  for (const id of IDS) { NOW += 1; await cs[0].db.put('used/' + id, F.SERVER_TIME); }
  const last = IDS[IDS.length - 1];
  const online = await join(cs);
  await waitFor(() => cs[0].db.tree && cs[0].db.tree.used && Object.keys(cs[0].db.tree.used).length === 55, 'used');
  assert.equal(G.lastOdai(cs[0].db.tree), last);
  const tid = await G.Actions.start(cs[0].db, cs[0].db.tree, online, 'a', IDS, seeded(9), NOW);
  const u = server().used;
  const pick = server().tables[tid].meta.odai;
  assert.deepEqual(Object.keys(u), [String(pick)]);
  assert.notEqual(pick, last);
});

test('時間制限なし（U3）: 楽屋の設定で meta.untimed、締め切りなし（当番は to を書かない）で3人の通し。設定を戻せばふつうの meta', async () => {
  const cs = Array.from({ length: 3 }, (_, i) => client('u' + i, '人' + i));
  const online = await join(cs);
  await G.Actions.setUntimed(cs[0].db, true);
  await waitFor(() => G.untimedOn(cs[0].db.tree.settings), 'settings');
  const tid = await G.Actions.start(cs[0].db, cs[0].db.tree, online, cs[0].pid, IDS, seeded(31), NOW);
  assert.ok(tid);
  assert.equal(server().tables[tid].meta.untimed, true);
  await synced(cs);
  const v0 = view(cs[0]);
  assert.equal(v0.table.meta.untimed, true);
  assert.equal(v0.st.deadline, null);
  assert.equal(G.duty(cs[0].db.tree, v0.table, v0.st, NOW + 10_000_000), null, '何分たっても to を書かない');
  const { st } = await playThrough(cs, seeded(32));
  assert.equal(st.phase, 'result');
  for (const t of st.turns) assert.equal(Object.keys(t.votes).length, 2);
  assert.equal(await G.Actions.abort(cs[0].db, tid), true, '中止で楽屋に戻れる');
  await G.Actions.setUntimed(cs[0].db, false);
  await waitFor(() => cs[0].db.tree.settings && cs[0].db.tree.settings.untimed === false, 'settings を戻す');
  const tid2 = await G.Actions.start(cs[0].db, cs[0].db.tree, online, cs[0].pid, IDS, seeded(33), NOW);
  assert.ok(tid2);
  assert.equal(server().tables[tid2].meta.untimed, undefined, 'ふつうの meta には untimed を書かない');
  await cs[0].db.remove('settings');
});
