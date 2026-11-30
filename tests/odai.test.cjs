// お題データの検査（原本 data/odai.json の写し。仕様 §7-2）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const D = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'odai.json'), 'utf8'));

test('55個・id は 1〜55・各8場面・kind は normal/henka', () => {
  assert.deepEqual(D.letters, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
  assert.equal(D.items.length, 55);
  assert.deepEqual(D.items.map((x) => x.id), Array.from({ length: 55 }, (_, i) => i + 1));
  for (const x of D.items) {
    assert.ok(typeof x.word === 'string' && x.word.length > 0, x.id + ' のことば');
    assert.equal(x.scenes.length, 8, x.id + ' の場面数');
    assert.ok(x.scenes.every((s) => typeof s === 'string' && s.length > 0), x.id + ' の場面');
    assert.ok(['normal', 'henka'].includes(x.kind), x.id + ' の kind');
    if (x.note != null) assert.equal(typeof x.note, 'string');
  }
  assert.deepEqual(D.items.filter((x) => x.kind === 'henka').map((x) => x.id), [51, 52, 53, 54, 55]);
});

test('原本と同じ内容', () => {
  // 原本は 02_実装中 → 03_公開済み へ移る
  const cands = ['02_実装中', '03_公開済み'].map((d) => path.join(__dirname, '..', '..', 'ゲーム仕様書', d, 'あなた演技派ね_20261130', 'data', 'odai.json'));
  const orig = cands.find((p) => fs.existsSync(p));
  assert.ok(orig, '原本の odai.json が見つかりません: ' + cands.join(' / '));
  assert.deepEqual(JSON.parse(fs.readFileSync(orig, 'utf8')), D);
});
