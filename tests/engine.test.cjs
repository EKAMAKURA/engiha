// 進行の再生（仕様 §2〜§4、§7-3）
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.js');

function seeded(seed) { let x = seed >>> 0; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; }; }
const T0 = 1_000_000;
function meta(n, roles, order) {
  return { players: Array.from({ length: n }, (_, i) => 'p' + i), roles: roles || Array.from({ length: n }, (_, i) => i % 8), order: order || Array.from({ length: n }, (_, i) => i), createdAt: T0 };
}
/** 記録を作る道具。t は 1ずつ進む（明示もできる） */
function logger() {
  const log = []; let t = T0;
  const add = (p, k, extra, at) => { t = at != null ? at : t + 1; log.push(Object.assign({ p, k, t }, extra || {})); return log; };
  return { log, add, now: () => t };
}
const allOk = (L, n) => { for (let i = 0; i < n; i++) L.add('p' + i, 'ok'); };

test('担当: 3・8人はかぶり無し、9・10人は8つ全部＋かぶり', () => {
  for (let s = 1; s < 40; s++) {
    for (const n of [3, 8]) {
      const r = E.dealRoles(n, seeded(s));
      assert.equal(r.length, n); assert.equal(new Set(r).size, n); assert.ok(r.every((x) => x >= 0 && x < 8));
    }
    for (const n of [9, 10]) {
      const r = E.dealRoles(n, seeded(s));
      assert.equal(r.length, n); assert.equal(new Set(r).size, 8, '8つ全部が出る');
    }
    const o = E.dealOrder(6, seeded(s));
    assert.deepEqual(o.slice().sort(), [0, 1, 2, 3, 4, 5]);
  }
  assert.throws(() => E.dealRoles(2, seeded(1)), /3〜10人/);
  assert.throws(() => E.dealRoles(11, seeded(1)), /3〜10人/);
});

test('お題: 出たものは一巡するまで出さない。一巡したら直前以外から', () => {
  const ids = Array.from({ length: 55 }, (_, i) => i + 1);
  const rnd = seeded(5);
  const used = [];
  for (let i = 0; i < 55; i++) { const r = E.pickOdai(ids, used, used[used.length - 1], rnd); assert.equal(r.reset, false); assert.ok(!used.includes(r.id)); used.push(r.id); }
  assert.deepEqual(used.slice().sort((a, b) => a - b), ids);
  for (let i = 0; i < 30; i++) { const r = E.pickOdai(ids, used, 17, rnd); assert.equal(r.reset, true); assert.notEqual(r.id, 17); }
});

test('得点の計算例（6人）: 5人中3人が当てたら、当てた3人に各1点、演じた人に3点', () => {
  const L = logger(); allOk(L, 6);
  let st = E.replay(meta(6), L.log);
  assert.equal(st.phase, 'act'); assert.equal(st.actor, 0);
  L.add('p0', 'done');
  // 演じた人 p0 の担当は 0。p1,p2,p3 が正解、p4 はずれ、p5 は時間切れ
  L.add('p1', 'v', { v: 0 }); L.add('p2', 'v', { v: 0 }); L.add('p3', 'v', { v: 0 }); L.add('p4', 'v', { v: 5 });
  st = E.replay(meta(6), L.log);
  assert.equal(st.phase, 'vote');
  L.add('px', 'to', { f: 'vote:0' }, st.start + E.LIMIT.vote);
  st = E.replay(meta(6), L.log);
  assert.equal(st.phase, 'reveal');
  assert.deepEqual(st.turns[0].correct, [1, 2, 3]);
  assert.deepEqual(st.scores, [3, 1, 1, 1, 0, 0]);
  assert.equal(st.turns[0].votes[5], undefined, '投票しなかった人は記録なし（0点）');
});

test('全員が投票したら20秒を待たずに締まる。二重投票・演じた人の投票・範囲外は無視', () => {
  const L = logger(); allOk(L, 3);
  L.add('p0', 'done');
  L.add('p0', 'v', { v: 0 });         // 演じた人は投票できない
  L.add('p1', 'v', { v: 1 });
  L.add('p1', 'v', { v: 0 });         // 二重投票は無視（最初の 1 が有効）
  L.add('p2', 'v', { v: 8 });         // 範囲外
  L.add('p2', 'v', { v: 1.5 });       // 整数でない
  let st = E.replay(meta(3), L.log);
  assert.equal(st.phase, 'vote');
  L.add('p2', 'v', { v: 0 });
  st = E.replay(meta(3), L.log);
  assert.equal(st.phase, 'reveal');
  assert.deepEqual(st.turns[0].votes, { 1: 1, 2: 0 });
  assert.deepEqual(st.scores, [1, 0, 1]);
});

test('時間切れ: 締め切り前・印違いは無視。30秒で演技へ、15秒で次の人へ', () => {
  const L = logger();
  L.add('p0', 'ok');
  L.add('p9', 'to', { f: 'role:0' }, T0 + E.LIMIT.role - 1); // 締め切り前
  assert.equal(E.replay(meta(3), L.log).phase, 'role');
  L.add('p9', 'to', { f: 'vote:0' }, T0 + E.LIMIT.role);     // 印違い
  assert.equal(E.replay(meta(3), L.log).phase, 'role');
  L.add('p9', 'to', { f: 'role:0' }, T0 + E.LIMIT.role);
  let st = E.replay(meta(3), L.log);
  assert.equal(st.phase, 'act'); assert.equal(st.start, T0 + E.LIMIT.role);
  L.add('p0', 'ok');                                         // 演技に入ったあとの おぼえた は無視
  L.add('p1', 'done');                                       // 演じる人以外の 演技おわり は無視
  assert.equal(E.replay(meta(3), L.log).phase, 'act');
  L.add('p0', 'done'); L.add('p1', 'v', { v: 0 }); L.add('p2', 'v', { v: 0 });
  st = E.replay(meta(3), L.log);
  assert.equal(st.phase, 'reveal'); assert.equal(st.deadline, st.start + E.LIMIT.reveal);
  L.add('p9', 'to', { f: 'reveal:0' }, st.start + E.LIMIT.reveal);
  st = E.replay(meta(3), L.log);
  assert.equal(st.phase, 'act'); assert.equal(st.turn, 1); assert.equal(st.deadline, null, '演技は制限なし');
});

test('次の人へ: 印つき。二人が同時に押しても1つしか進まない', () => {
  const L = logger(); allOk(L, 3);
  L.add('p0', 'done'); L.add('p1', 'v', { v: 0 }); L.add('p2', 'v', { v: 3 });
  L.add('p0', 'next', { f: 'reveal:0' }); L.add('p1', 'next', { f: 'reveal:0' });
  const st = E.replay(meta(3), L.log);
  assert.equal(st.phase, 'act'); assert.equal(st.turn, 1);
});

test('飛ばし: 印つき。二重の飛ばしで次の人まで飛ばない。飛ばした人は0点', () => {
  const L = logger(); allOk(L, 3);
  L.add('p2', 'skip', { f: 'act:0' }); L.add('p1', 'skip', { f: 'act:0' });
  let st = E.replay(meta(3), L.log);
  assert.equal(st.phase, 'act'); assert.equal(st.turn, 1);
  assert.equal(st.turns[0].skipped, true); assert.deepEqual(st.scores, [0, 0, 0]);
  L.add('p1', 'skip', { f: 'act:1' }); L.add('p0', 'skip', { f: 'act:2' });
  st = E.replay(meta(3), L.log);
  assert.equal(st.phase, 'result');
  assert.deepEqual(st.awards.star, [], '全員0点なら該当なし');
});

test('通しで授賞式: 同点は全員受賞、順位は同点で同じ', () => {
  // 3人、担当 p0=0 p1=1 p2=2、順番 0,1,2
  const L = logger(); allOk(L, 3);
  const turn = (actor, votes, k) => {
    L.add('p' + actor, 'done');
    for (const [s, v] of votes) L.add('p' + s, 'v', { v });
    L.add('p' + actor, 'next', { f: 'reveal:' + k });
  };
  turn(0, [[1, 0], [2, 0]], 0); // p1,p2 正解 → p0 +2, p1 +1, p2 +1
  turn(1, [[0, 1], [2, 5]], 1); // p0 正解 → p1 +1, p0 +1
  turn(2, [[0, 2], [1, 2]], 2); // p0,p1 正解 → p2 +2, p0 +1, p1 +1
  const st = E.replay(meta(3, [0, 1, 2]), L.log);
  assert.equal(st.phase, 'result');
  assert.deepEqual(st.scores, [4, 3, 3]);
  assert.deepEqual(st.hits, [2, 1, 2]);
  assert.deepEqual(st.guessed, [2, 2, 1]);
  assert.deepEqual(st.awards.star, [0]);
  assert.deepEqual(st.awards.actor, [0, 2], '演技派賞は同点で2人');
  assert.deepEqual(st.awards.detective, [0, 1]);
  assert.deepEqual(st.awards.rank.map((r) => [r.seat, r.place]), [[0, 1], [1, 2], [2, 2]]);
  // 授賞式のあとの記録は無視
  L.add('p0', 'v', { v: 1 });
  assert.deepEqual(E.replay(meta(3, [0, 1, 2]), L.log).scores, [4, 3, 3]);
});

test('9人以上で担当がかぶっても、正解は演じた人の担当1つだけ', () => {
  const roles = [0, 1, 2, 3, 4, 5, 6, 7, 0]; // p0 と p8 が同じ担当 0
  const L = logger(); allOk(L, 9);
  L.add('p8', 'done', null); // p8 は順番 0 ではないので無効
  L.add('p0', 'done');
  for (let s = 1; s < 9; s++) L.add('p' + s, 'v', { v: s === 8 ? 0 : 1 });
  const st = E.replay(meta(9, roles), L.log);
  assert.equal(st.phase, 'reveal');
  assert.deepEqual(st.turns[0].correct, [8]);
  assert.equal(st.scores[0], 1); assert.equal(st.scores[8], 1);
});

test('参加者以外の記録は 時間切れ 以外は無視。決定性（同じ記録→同じ状態）', () => {
  const L = logger();
  L.add('stranger', 'ok'); L.add('stranger', 'skip', { f: 'role:0' });
  allOk(L, 3);
  const a = E.replay(meta(3), L.log), b = E.replay(meta(3), JSON.parse(JSON.stringify(L.log)));
  assert.deepEqual(a, b);
  assert.equal(a.phase, 'act');
});
