// 進行の再生（仕様 §2〜§4、§7-3）
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.js');

function seeded(seed) { let x = seed >>> 0; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; }; }
const T0 = 1_000_000;
function meta(n, roles, order) {
  return { players: Array.from({ length: n }, (_, i) => 'p' + i), roles: roles || Array.from({ length: n }, (_, i) => i % 8), order: order || Array.from({ length: n }, (_, i) => i), createdAt: T0 };
}
/** 記録を作る道具。時刻は 1ずつ進む（明示もできる） */
function rec() {
  const r = { log: [], ok: {}, votes: {} }; let t = T0;
  const tick = (at) => (t = at != null ? at : t + 1);
  r.add = (p, k, extra, at) => { r.log.push(Object.assign({ p, k, t: tick(at) }, extra || {})); return r; };
  r.ok1 = (p, at) => { if (!r.ok[p]) r.ok[p] = { t: tick(at) }; return r; };
  r.vote = (k, p, v, at) => { r.votes[k] = r.votes[k] || {}; if (!r.votes[k][p]) r.votes[k][p] = { v, t: tick(at) }; return r; };
  r.allOk = (n) => { for (let i = 0; i < n; i++) r.ok1('p' + i); return r; };
  r.now = () => t;
  return r;
}
const play = (m, r) => E.replay(m, r);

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

test('おぼえた: 全員そろったら最後の時刻で演技へ。30秒を過ぎてそろっても to を待つ', () => {
  let r = rec().allOk(3);
  let st = play(meta(3), r);
  assert.equal(st.phase, 'act'); assert.equal(st.start, T0 + 3); assert.equal(st.actor, 0);
  r = rec(); r.ok1('p0'); r.ok1('p1'); r.ok1('p2', T0 + E.LIMIT.role + 5);
  st = play(meta(3), r);
  assert.equal(st.phase, 'role', '締め切り後にそろっても自動では進まない');
  r.add('px', 'to', { f: 'role:0' }, T0 + E.LIMIT.role + 10);
  st = play(meta(3), r);
  assert.equal(st.phase, 'act'); assert.equal(st.start, T0 + E.LIMIT.role + 10);
});

test('得点の計算例（6人）: 5人中3人が当てたら、当てた3人に各1点、演じた人に3点', () => {
  const r = rec().allOk(6);
  r.add('p0', 'done');
  const v0 = r.now();
  r.vote(0, 'p1', 0); r.vote(0, 'p2', 0); r.vote(0, 'p3', 0); r.vote(0, 'p4', 5); // p5 は投票しない
  let st = play(meta(6), r);
  assert.equal(st.phase, 'vote'); assert.equal(st.start, v0);
  assert.deepEqual(st.votes, { 1: 0, 2: 0, 3: 0, 4: 5 });
  r.add('px', 'to', { f: 'vote:0' }, v0 + E.LIMIT.vote);
  st = play(meta(6), r);
  assert.equal(st.phase, 'reveal');
  assert.deepEqual(st.turns[0].correct, [1, 2, 3]);
  assert.deepEqual(st.scores, [3, 1, 1, 1, 0, 0]);
  assert.equal(st.turns[0].votes[5], undefined, '投票しなかった人は記録なし（0点）');
});

test('投票: 全員そろえば20秒を待たずに締まる（最後の票の時刻）。演じた人・範囲外・締め切り後・開始前の票は数えない', () => {
  const r = rec().allOk(4);
  r.vote(0, 'p1', 0, T0 + 4);           // 開始（done）より前の票は無効
  r.add('p0', 'done', null, T0 + 10);
  const v0 = T0 + 10;
  r.vote(0, 'p0', 0);                  // 演じた人
  r.votes[0].p1 = { v: 1, t: v0 + 1 };  // 開始前の票を書き直した形（場所は一度だけだが、再生も時刻で判定）
  r.vote(0, 'p2', 9);                  // 範囲外
  let st = play(meta(4), r);
  assert.equal(st.phase, 'vote');
  r.votes[0].p2 = { v: 0, t: v0 + 3 };
  r.vote(0, 'p3', 0, v0 + E.LIMIT.vote);  // 締め切りちょうどは無効
  st = play(meta(4), r);
  assert.equal(st.phase, 'vote', '締め切り後の票では締まらない');
  r.votes[0].p3 = { v: 0, t: v0 + 7 };
  st = play(meta(4), r);
  assert.equal(st.phase, 'reveal'); assert.equal(st.start, v0 + 7, '最後の票の時刻');
  assert.deepEqual(st.turns[0].votes, { 1: 1, 2: 0, 3: 0 });
  assert.deepEqual(st.scores, [2, 0, 1, 1]);
});

test('9人の同時投票がすべて数えられる（同じ時刻でも）', () => {
  const r = rec().allOk(10);
  r.add('p0', 'done');
  const t = r.now() + 5;
  for (let s = 1; s < 10; s++) r.vote(0, 'p' + s, s % 2 ? 0 : 3, t);
  const st = play(meta(10, [0, 1, 2, 3, 4, 5, 6, 7, 0, 1]), r);
  assert.equal(st.phase, 'reveal');
  assert.equal(Object.keys(st.turns[0].votes).length, 9);
  assert.deepEqual(st.turns[0].correct, [1, 3, 5, 7, 9]);
  assert.equal(st.scores[0], 5);
});

test('時間切れ: 締め切り前・印違いは無視。15秒で次の人へ。演技は制限なし', () => {
  const r = rec().allOk(3);
  r.add('p1', 'done');                   // 演じる人以外の 演技おわり は無視
  assert.equal(play(meta(3), r).phase, 'act');
  r.add('p0', 'done'); r.vote(0, 'p1', 0); r.vote(0, 'p2', 0);
  let st = play(meta(3), r);
  assert.equal(st.phase, 'reveal'); assert.equal(st.deadline, st.start + E.LIMIT.reveal);
  r.add('p9', 'to', { f: 'reveal:0' }, st.start + E.LIMIT.reveal - 1);
  r.add('p9', 'to', { f: 'vote:0' }, st.start + E.LIMIT.reveal);
  assert.equal(play(meta(3), r).phase, 'reveal');
  r.add('p9', 'to', { f: 'reveal:0' }, st.start + E.LIMIT.reveal);
  st = play(meta(3), r);
  assert.equal(st.phase, 'act'); assert.equal(st.turn, 1); assert.equal(st.deadline, null, '演技は制限なし');
});

test('同時押し: next と to、next の二重、skip の二重、done と skip — どれも1つしか進まない', () => {
  // next と to が同時
  let r = rec().allOk(3);
  r.add('p0', 'done'); r.vote(0, 'p1', 0); r.vote(0, 'p2', 0);
  const rv = play(meta(3), r).start;
  r.add('p9', 'to', { f: 'reveal:0' }, rv + E.LIMIT.reveal); r.add('p0', 'next', { f: 'reveal:0' }, rv + E.LIMIT.reveal); r.add('p1', 'next', { f: 'reveal:0' }, rv + E.LIMIT.reveal);
  let st = play(meta(3), r);
  assert.equal(st.phase, 'act'); assert.equal(st.turn, 1);
  // skip の二重
  r = rec().allOk(3);
  r.add('p2', 'skip', { f: 'act:0' }); r.add('p1', 'skip', { f: 'act:0' });
  st = play(meta(3), r);
  assert.equal(st.phase, 'act'); assert.equal(st.turn, 1);
  assert.equal(st.turns[0].skipped, true); assert.deepEqual(st.scores, [0, 0, 0]);
  // done と skip が同時（先の done が有効、skip は場面違いで無視）
  r = rec().allOk(3);
  r.add('p0', 'done'); r.add('p1', 'skip', { f: 'act:0' });
  st = play(meta(3), r);
  assert.equal(st.phase, 'vote'); assert.equal(st.turn, 0);
  // skip が先なら、遅れた done（次の人の番ではない）は無視
  r = rec().allOk(3);
  r.add('p1', 'skip', { f: 'act:0' }); r.add('p0', 'done');
  st = play(meta(3), r);
  assert.equal(st.phase, 'act'); assert.equal(st.turn, 1);
});

test('通しで授賞式: 同点は全員受賞、順位は同点で同じ、全員0は該当なし。n回中m回の n は投票できた回数', () => {
  // 3人、担当 p0=0 p1=1 p2=2、順番 0,1,2
  const r = rec().allOk(3);
  const turn = (actor, votes, k) => {
    r.add('p' + actor, 'done');
    for (const [s, v] of votes) r.vote(k, 'p' + s, v);
    r.add('p' + actor, 'next', { f: 'reveal:' + k });
  };
  turn(0, [[1, 0], [2, 0]], 0); // p1,p2 正解 → p0 +2, p1 +1, p2 +1
  turn(1, [[0, 1], [2, 5]], 1); // p0 正解 → p1 +1, p0 +1
  turn(2, [[0, 2], [1, 2]], 2); // p0,p1 正解 → p2 +2, p0 +1, p1 +1
  const st = play(meta(3, [0, 1, 2]), r);
  assert.equal(st.phase, 'result');
  assert.deepEqual(st.scores, [4, 3, 3]);
  assert.deepEqual(st.hits, [2, 1, 2]);
  assert.deepEqual(st.guessed, [2, 2, 1]);
  assert.deepEqual(st.chances, [2, 2, 2]);
  assert.deepEqual(st.awards.star, [0]);
  assert.deepEqual(st.awards.actor, [0, 2], '演技派賞は同点で2人');
  assert.deepEqual(st.awards.detective, [0, 1]);
  assert.deepEqual(st.awards.rank.map((x) => [x.seat, x.place]), [[0, 1], [1, 2], [2, 2]]);
  r.vote(2, 'p2', 2); r.add('p0', 'skip', { f: 'act:2' }); // 授賞式のあとの記録は無視
  assert.deepEqual(play(meta(3, [0, 1, 2]), r).scores, [4, 3, 3]);
  // 全員飛ばし → 全員0 → 該当なし
  const z = rec().allOk(3);
  z.add('p0', 'skip', { f: 'act:0' }); z.add('p0', 'skip', { f: 'act:1' }); z.add('p0', 'skip', { f: 'act:2' });
  const sz = play(meta(3), z);
  assert.equal(sz.phase, 'result');
  assert.deepEqual([sz.awards.star, sz.awards.actor, sz.awards.detective], [[], [], []]);
  assert.deepEqual(sz.chances, [0, 0, 0], '飛ばした番は投票できた回数に入れない');
});

test('9・10人で担当がかぶっても、正解は演じた人の担当1つだけ', () => {
  const roles = [0, 1, 2, 3, 4, 5, 6, 7, 0]; // p0 と p8 が同じ担当 0
  const r = rec().allOk(9);
  r.add('p8', 'done');                 // p8 は順番 0 ではないので無効
  r.add('p0', 'done');
  for (let s = 1; s < 9; s++) r.vote(0, 'p' + s, s === 8 ? 0 : 1);
  const st = play(meta(9, roles), r);
  assert.equal(st.phase, 'reveal');
  assert.deepEqual(st.turns[0].correct, [8]);
  assert.equal(st.scores[0], 1); assert.equal(st.scores[8], 1);
});

test('観戦者の記録は 時間切れ 以外は無視。不正な meta は止まる。同じ記録なら同じ状態', () => {
  const r = rec();
  r.ok1('stranger'); r.add('stranger', 'skip', { f: 'role:0' }); r.allOk(3);
  r.add('stranger', 'done'); r.add('stranger', 'skip', { f: 'act:0' });
  const a = play(meta(3), r), b = play(meta(3), JSON.parse(JSON.stringify({ log: r.log, ok: r.ok, votes: r.votes })));
  assert.deepEqual(a, b);
  assert.equal(a.phase, 'act'); assert.equal(a.turn, 0);
  assert.equal(play(meta(3, [0, 1]), r).stopped, '担当');
  assert.equal(play(meta(3, [0, 1, 9]), r).stopped, '担当');
  assert.equal(play(meta(3, null, [0, 0, 1]), r).stopped, '順番');
  assert.equal(play(meta(3, null, [0, 1, 3]), r).stopped, '順番');
  const dup = meta(3); dup.players = ['p0', 'p0', 'p1'];
  assert.equal(play(dup, r).stopped, '参加者の重複');
  assert.equal(play(meta(3, null, [0, 0, 1]), r).deadline, null);
});

test('時間制限なし（U3）: role・vote は締め切りなし（to は効かない・遅い票も数える・全員そろえば進む）、reveal は15秒で進む。ふつうの meta は今まで通り', () => {
  const G = require('../src/game.js');
  const um = (n) => Object.assign(meta(n), { untimed: true });
  const tbl = (r, m) => ({ id: 't1', meta: m, log: r.log, ok: r.ok, votes: r.votes, after: null });
  const far = T0 + 10_000_000;
  const r = rec(); r.ok1('p0'); r.ok1('p1');
  let st = play(um(3), r);
  assert.equal(st.untimed, true);
  assert.equal(st.phase, 'role'); assert.equal(st.deadline, null, '担当を見る場面に締め切りなし');
  assert.equal(G.duty(null, tbl(r, um(3)), st, far), null, '当番は to を書かない');
  r.add('px', 'to', { f: 'role:0' }, T0 + E.LIMIT.role + 10);
  assert.equal(play(um(3), r).phase, 'role', 'role の to は効かない');
  assert.equal(play(meta(3), r).phase, 'act', 'ふつうの meta では to で進む（今まで通り）');
  r.ok1('p2', T0 + 100000);
  st = play(um(3), r);
  assert.equal(st.phase, 'act'); assert.equal(st.start, T0 + 100000, '全員の おぼえた がそろった時刻で演技へ');
  assert.equal(st.deadline, null);
  r.add('p0', 'done', null, T0 + 200000);
  r.add('px', 'to', { f: 'vote:0' }, T0 + 200000 + E.LIMIT.vote + 100);
  r.vote(0, 'p1', 1, T0 + 200000 + E.LIMIT.vote + 5000); // 20秒を過ぎた票
  st = play(um(3), r);
  assert.equal(st.phase, 'vote', 'vote の to は効かない・1人足りないので待つ');
  assert.equal(st.deadline, null);
  assert.deepEqual(st.votes, { 1: 1 }, '20秒を過ぎた票も数える');
  assert.equal(G.duty(null, tbl(r, um(3)), st, far), null, '当番は to を書かない');
  const timed = play(meta(3), r);
  assert.equal(timed.phase, 'reveal', 'ふつうの meta では to で締まる');
  assert.deepEqual(timed.turns[0].votes, {}, 'ふつうの meta では締め切り後の票は数えない');
  r.vote(0, 'p2', 0, T0 + 300000);
  st = play(um(3), r);
  assert.equal(st.phase, 'reveal', '全員そろえば進む'); assert.equal(st.start, T0 + 300000);
  assert.deepEqual(st.turns[0].votes, { 1: 1, 2: 0 }); assert.deepEqual(st.turns[0].correct, [2]);
  assert.equal(st.deadline, T0 + 300000 + E.LIMIT.reveal, '正解発表は15秒のまま');
  const d = G.duty(null, tbl(r, um(3)), st, st.deadline + G.TO_GRACE);
  assert.equal(d && d.kind, 'to'); assert.equal(d.f, 'reveal:0');
  r.add('px', 'to', { f: 'reveal:0' }, T0 + 300100); // 15秒前は無視
  assert.equal(play(um(3), r).phase, 'reveal');
  r.add('px', 'to', { f: 'reveal:0' }, T0 + 300000 + E.LIMIT.reveal);
  st = play(um(3), r);
  assert.equal(st.phase, 'act'); assert.equal(st.turn, 1);
  // untimed が true 以外（文字列など）はふつうの扱い
  const odd = Object.assign(meta(3), { untimed: 'yes' });
  const r2 = rec();
  assert.equal(play(odd, r2).deadline, T0 + E.LIMIT.role);
  assert.equal(play(meta(3), r2).deadline, T0 + E.LIMIT.role);
  assert.equal(play(meta(3), r2).untimed, false);
});
