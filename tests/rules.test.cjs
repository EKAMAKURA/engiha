// 実ルール（台帳の全ゲーム分）を模擬 RTDB で評価し、ロビーの読み書きと、他のゲームの場所を壊さないことを確かめる
// 実行: node --experimental-eventsource --test tests/rules.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const F = require('../src/famnet.js');
const G = require('../src/game.js');
const { createMock } = require('./mock_rtdb.cjs');
const { combinedRules } = require(path.join(__dirname, '..', '..', 'ゲーム仕様書', 'tools', 'make_rules.cjs'));

const PASS = 'engiha試験の合言葉-0123456789';
let mock, base, fk;
test.before(async () => {
  fk = await F.familyKey(PASS);
  mock = createMock(combinedRules(fk), { clock: () => 1_000_000 });
  base = 'http://127.0.0.1:' + (await mock.listen());
});
test.after(() => mock.close());

test('ルールに自分の場所がある', () => {
  const r = combinedRules(fk);
  assert.ok(r.rules[fk][G.ID], '台帳 games.json に rules が登録されていない');
});

test('ロビー: presence を書いて、SSE で届く', async () => {
  const db = new F.DbClient(base, fk + '/' + G.ID);
  let tree = null;
  db.listen((t) => { tree = t; }, () => {});
  await db.put('presence/p1', { name: 'はは', lastSeen: F.SERVER_TIME });
  const t0 = Date.now();
  while (!(tree && tree.presence && tree.presence.p1) && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 10));
  assert.equal(F.onlinePlayers(tree, 1_000_000).length, 1);
  db.close();
});

test('決まっていない場所・形の違う presence は拒否', async () => {
  const db = new F.DbClient(base, fk + '/' + G.ID);
  await assert.rejects(db.put('junk', 1), F.DeniedError);
  await assert.rejects(db.put('presence/p2', { name: 'x'.repeat(13), lastSeen: 1 }), F.DeniedError);
});

test('時間制限なし（U3）: settings.untimed と meta.untimed は真偽値だけ。settings にほかの項目は書けない', async () => {
  const db = new F.DbClient(base, fk + '/' + G.ID);
  const D = F.DeniedError;
  await G.Actions.setUntimed(db, true);
  assert.deepEqual(mock.tree()[fk][G.ID].settings, { untimed: true });
  await G.Actions.setUntimed(db, false);
  assert.deepEqual(mock.tree()[fk][G.ID].settings, { untimed: false });
  await assert.rejects(db.put('settings', { untimed: 'yes' }), D, '文字列');
  await assert.rejects(db.put('settings', { untimed: 1 }), D, '数');
  await assert.rejects(db.put('settings', { hints: true }), D, 'untimed が無い（{} は RTDB では削除なので別の形で）');
  await assert.rejects(db.put('settings', { untimed: true, junk: 1 }), D, 'ほかの項目');
  await assert.rejects(db.put('settings/untimed', 'no'), D);
  const meta = (extra) => Object.assign({ players: ['a', 'b', 'c'], names: { a: 'A', b: 'B', c: 'C' }, host: 'a', odai: 1, roles: [0, 1, 2], order: [0, 1, 2], ver: 2, createdAt: F.SERVER_TIME }, extra);
  await assert.rejects(db.put('tables/u1/meta', meta({ untimed: 'yes' })), D, 'meta.untimed が文字列');
  await assert.rejects(db.put('tables/u2/meta', meta({ untimed: 0 })), D, 'meta.untimed が数');
  await db.put('tables/u3/meta', meta({ untimed: true }));
  await db.put('tables/u4/meta', meta());
  await db.remove('tables/u3'); await db.remove('tables/u4'); await db.remove('settings');
  db.close();
});
