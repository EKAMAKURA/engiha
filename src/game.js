/* あなた演技派ね。: Firebase ルール・記録の読み書き・進行の当番（仕様 docs/01_spec.md §3〜§4）
 * 進行の計算は engine.js、通信の部品は famnet.js。ブラウザでは window.GAME、Node では module.exports。 */
(function (root) {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;
  const F = isNode ? require('./famnet.js') : root.FAMNET;
  const E = isNode ? require('./engine.js') : root.EGE;
  const ID = 'engiha'; // Firebase 上の置き場所 {家族キー}/engiha （台帳 games.json の id と同じ）
  const ODAI_MAX = 55;

  /**
   * Firebase ルール（{家族キー}/engiha の部分）。共通の道具（ゲーム仕様書/tools/make_rules.cjs）が全ゲーム分にまとめる。
   */
  function rules(fk) {
    const base = fk + '/' + ID;
    const cur = "root.child('" + base + "/current').val() === $tid";
    const open = "!root.child('" + base + "/tables/' + $tid + '/after').exists()"; // 授賞式で after が書かれたら、もう書けない
    const once = (extra) => '!data.exists() && ' + cur + ' && ' + open + (extra ? ' && ' + extra : '');
    const tNow = "newData.child('t').val() === now";
    const kindOk = '(' + E.KINDS.map((k) => "newData.child('k').val() === '" + k + "'").join(' || ') + ')';
    const vOk = '(' + Array.from({ length: E.SCENES }, (_, i) => "newData.child('v').val() === " + i).join(' || ') + ')';
    const optStr = (p, max) => "(!newData.child('" + p + "').exists() || (newData.child('" + p + "').isString() && newData.child('" + p + "').val().length <= " + max + '))';
    return {
      presence: {
        $pid: {
          '.write': true,
          '.validate': "newData.hasChildren(['name','lastSeen']) && newData.child('name').isString() && newData.child('name').val().length <= 12 && newData.child('lastSeen').isNumber() && " + optStr('icon', 20),
        },
      },
      // 楽屋の設定（U3: 時間制限なし）。だれでも書ける
      settings: {
        '.write': true,
        '.validate': "newData.hasChildren(['untimed'])",
        untimed: { '.validate': 'newData.isBoolean()' },
        $other: { '.validate': false },
      },
      current: {
        '.write': '!data.exists() || !newData.exists()',
        '.validate': "newData.isString() && root.child('" + base + "/tables/' + newData.val() + '/meta').exists()",
      },
      // 出たお題（値はサーバー時刻。最大が直前のお題。一巡したら used ごと消す）
      used: { '.write': true, $id: { '.validate': 'newData.val() === now && $id.matches(/^[0-9]+$/)' } },
      // 演技派賞の受賞者（ゲームごとに一度だけ）。通算の回数はこれを名前ごとに数える
      hall: {
        $tid: {
          '.write': '!data.exists() && ' + cur,
          '.validate': "newData.hasChildren(['names','t']) && " + tNow,
          names: { $i: { '.validate': 'newData.isString() && newData.val().length <= 12' } },
          t: { '.validate': true },
          $other: { '.validate': false },
        },
      },
      tables: {
        $tid: {
          '.write': '!newData.exists()', // テーブルごと消す（中止・片付け）だけ
          meta: {
            '.write': '!data.exists()',
            '.validate': "newData.hasChildren(['players','names','host','odai','roles','order','ver','createdAt']) && newData.child('players/2').exists() && !newData.child('players/" + E.MAX_PLAYERS + "').exists() && newData.child('roles/0').exists() && newData.child('order/0').exists() && newData.child('host').isString() && newData.child('odai').isNumber() && newData.child('odai').val() >= 1 && newData.child('odai').val() <= " + ODAI_MAX + " && newData.child('ver').isNumber() && newData.child('createdAt').val() === now",
            untimed: { '.validate': 'newData.isBoolean()' }, // 時間制限なし（U3）。あるときだけ
          },
          ok: { $pid: { '.write': once(), '.validate': "newData.hasChildren(['t']) && " + tNow } },
          votes: {
            $k: {
              $pid: {
                '.write': once("$k.matches(/^[0-9]+$/)"),
                '.validate': "newData.hasChildren(['v','t']) && " + tNow + ' && ' + vOk,
              },
            },
          },
          log: {
            $i: {
              '.write': once("$i.matches(/^a[0-9]+$/)"),
              '.validate': "newData.hasChildren(['p','k','t']) && " + tNow + " && newData.child('p').isString() && newData.child('p').val().length <= 40 && " + kindOk +
                " && (newData.child('k').val() === 'done' || (newData.child('f').isString() && newData.child('f').val().length <= 20))",
            },
          },
          after: {
            '.write': '!data.exists() && ' + cur,
            '.validate': "newData.hasChildren(['k','by','t']) && " + tNow + " && (newData.child('k').val() === 'lobby' || newData.child('k').val() === 'again') && newData.child('by').isString()",
          },
          $other: { '.validate': false },
        },
      },
      $other: { '.validate': false },
    };
  }

  // ---- 木を読む ----
  /** DB の tables/{tid} を整える。meta が無ければ null */
  function parseTable(tid, raw) {
    if (!raw || !raw.meta) return null;
    const m = raw.meta;
    const meta = {
      players: F.asArray(m.players), names: m.names || {}, icons: m.icons || {}, host: m.host, odai: m.odai,
      roles: F.asArray(m.roles), order: F.asArray(m.order), ver: m.ver, createdAt: m.createdAt,
    };
    if (m.untimed === true) meta.untimed = true;
    // votes は番号（0,1,…）のキー。RTDB が配列で返すこともあるので、どちらでも {番: {pid:…}} にする
    const votes = {};
    const vr = raw.votes;
    if (vr && typeof vr === 'object') for (const k of Object.keys(vr)) if (/^\d+$/.test(k) && vr[k]) votes[Number(k)] = vr[k];
    return { id: tid, meta, log: F.seq(raw.log, 'a'), ok: raw.ok || {}, votes, after: raw.after || null };
  }
  /** 木から今のテーブルと状態。table が null ならロビー */
  function derive(tree) {
    const tid = tree && tree.current;
    const table = tid && tree.tables ? parseTable(tid, tree.tables[tid]) : null;
    if (!table) return { table: null, st: null, verMismatch: false };
    if (table.meta.ver !== E.ENGINE_VER) return { table, st: null, verMismatch: true };
    return { table, st: E.replay(table.meta, table), verMismatch: false };
  }
  /** 通算の演技派賞の回数（名前ごと） */
  function hallCounts(tree) {
    const out = {};
    for (const h of Object.values((tree && tree.hall) || {})) for (const nm of F.asArray(h && h.names)) if (typeof nm === 'string') out[nm] = (out[nm] || 0) + 1;
    return out;
  }
  /** 直前のお題（used の時刻が最大のもの） */
  function lastOdai(tree) {
    let best = null, bt = -Infinity;
    for (const [id, t] of Object.entries((tree && tree.used) || {})) if (typeof t === 'number' && t > bt) { bt = t; best = Number(id); }
    return best;
  }

  /** 楽屋の「時間制限なし」（U3）が選ばれているか */
  const untimedOn = (settings) => !!(settings && settings.untimed === true);

  // ---- 書く（拒否＝他の人が先に書いた → false） ----
  const Actions = {
    presence(db, pid, name, icon) {
      const v = { name: String(name).slice(0, 12), lastSeen: F.SERVER_TIME };
      if (icon) v.icon = String(icon).slice(0, 20);
      return db.put('presence/' + pid, v);
    },
    /** 楽屋の「時間制限」を切り替える（U3。設定は untimed だけ） */
    setUntimed: (db, on) => db.put('settings', { untimed: !!on }),
    /**
     * 開演。online: 参加者 [{pid,name,icon}]。odaiIds: お題の id の一覧。rnd: 乱数。now: サーバー時刻（片付けの基準）
     * 戻り値: tid（自分が始めた）/ false（先に始められた）
     */
    async start(db, tree, online, pid, odaiIds, rnd, now) {
      const n = online.length;
      if (n < E.MIN_PLAYERS || n > E.MAX_PLAYERS) throw new Error(E.MIN_PLAYERS + '〜' + E.MAX_PLAYERS + '人で遊べます（いま' + n + '人）');
      const cur = tree && tree.current;
      // 古いテーブル（current 以外、60秒より前に作られたもの）を片付ける
      for (const [old, tv] of Object.entries((tree && tree.tables) || {})) {
        const made = tv && tv.meta && typeof tv.meta.createdAt === 'number' ? tv.meta.createdAt : 0;
        if (old !== cur && (now == null || made < now - 60000)) await db.remove('tables/' + old).catch(F.ignoreDenied);
      }
      const usedIds = Object.keys((tree && tree.used) || {}).map(Number);
      const pick = E.pickOdai(odaiIds, usedIds, lastOdai(tree), rnd);
      const tid = F.newId();
      const names = {}, icons = {};
      for (const p of online) { names[p.pid] = p.name; if (p.icon) icons[p.pid] = p.icon; }
      const meta = {
        players: online.map((p) => p.pid), names, icons, host: pid, odai: pick.id,
        roles: E.dealRoles(n, rnd), order: E.dealOrder(n, rnd), ver: E.ENGINE_VER, createdAt: F.SERVER_TIME,
      };
      if (untimedOn(tree && tree.settings)) meta.untimed = true; // 時間制限なし（U3）
      await db.put('tables/' + tid + '/meta', meta);
      let ok = false;
      try { await db.put('current', tid); ok = true; } catch (e) { F.ignoreDenied(e); }
      if (!ok) {
        // current が中身の消えたテーブルを指して残っていたら片付けてもう一度（短歌・ポーカーと同じ）
        try {
          const c2 = await db.get('current');
          if (c2 && c2 !== tid && !(await db.get('tables/' + c2 + '/meta'))) { await db.remove('current'); await db.put('current', tid); ok = true; }
        } catch (e) { F.ignoreDenied(e); }
      }
      if (!ok) { await db.remove('tables/' + tid).catch(F.ignoreDenied); return false; }
      if (pick.reset) await db.remove('used');
      await db.put('used/' + pick.id, F.SERVER_TIME);
      return tid;
    },
    /** おぼえた（一度だけ） */
    async ok(db, tid, pid) {
      try { await db.put('tables/' + tid + '/ok/' + pid, { t: F.SERVER_TIME }); return true; } catch (e) { return F.ignoreDenied(e); }
    },
    /** 投票（番 k に一度だけ） */
    async vote(db, tid, k, pid, v) {
      try { await db.put('tables/' + tid + '/votes/' + k + '/' + pid, { v, t: F.SERVER_TIME }); return true; } catch (e) { return F.ignoreDenied(e); }
    },
    /** 記録（done・skip・next・to）を i 番に書く。成功 true、先に書かれていたら false */
    async act(db, tid, i, a) {
      const v = { p: a.p, k: a.k, t: F.SERVER_TIME };
      if (a.f != null) v.f = a.f;
      try { await db.put('tables/' + tid + '/log/a' + i, v); return true; } catch (e) { return F.ignoreDenied(e); }
    },
    /** 演技派賞の受賞者を一度だけ書く（該当なしなら書かない） */
    async hall(db, tid, names) {
      if (!names.length) return false;
      try { await db.put('hall/' + tid, { names, t: F.SERVER_TIME }); return true; } catch (e) { return F.ignoreDenied(e); }
    },
    /**
     * 授賞式のあと: k='lobby'（待合室へ）／'again'（もう1ゲーム）。先に after を書けた1人だけが実行する。
     * 戻り値: 'lobby' / 新しい tid / false（ほかの人が先に選んだ）
     */
    async after(db, tree, tid, k, pid, online, odaiIds, rnd, now, hallNames) {
      try { await db.put('tables/' + tid + '/after', { k, by: pid, t: F.SERVER_TIME }); } catch (e) { return F.ignoreDenied(e); }
      // 演技派賞がまだ書かれていなければ、current を消す前に書く（current がこのゲームのときしか書けないため）。
      // 通信エラーでも先へ進む（止まると全員が授賞式から動けなくなる）。書けなかったことは警告に残す
      if (hallNames && hallNames.length && !(tree && tree.hall && tree.hall[tid])) {
        try { await Actions.hall(db, tid, hallNames); } catch (e) { console.warn('演技派賞を書けませんでした', e); }
      }
      if ((await db.get('current')) === tid) await db.remove('current');
      if (k === 'lobby') return 'lobby';
      const t2 = Object.assign({}, tree, { current: null });
      return Actions.start(db, t2, online, pid, odaiIds, rnd, now);
    },
    /** after が書かれたのに current が残っている（選んだ人の処理が途中で止まった）とき、楽屋に戻す */
    async cleanup(db, tid) {
      if ((await db.get('current')) !== tid) return false;
      await db.remove('current').catch(F.ignoreDenied);
      return true;
    },
    /** 中止（ロビーに戻して、テーブルも消す） */
    async abort(db, tid) {
      const cur = await db.get('current');
      if (cur !== tid) return false;
      await db.remove('current').catch(F.ignoreDenied);
      await db.remove('tables/' + tid).catch(F.ignoreDenied);
      return true;
    },
  };

  /**
   * この端末が今書くべき進行の記録（誰が書いてもよい）。now はサーバー時刻
   * { kind:'to', i, f, deadline } / { kind:'hall', names } / { kind:'cleanup' } / null
   */
  const TO_GRACE = 1500, AFTER_STALL = 8000;
  function duty(tree, table, st, now) {
    if (!table || !st || st.stopped) return null;
    if (st.phase === 'result') {
      // 授賞式で選んだ人の処理が途中で止まり、current が残ったまま → 誰かが楽屋に戻す
      if (table.after && typeof table.after.t === 'number' && now >= table.after.t + AFTER_STALL) return { kind: 'cleanup' };
      if (table.after || (tree && tree.hall && tree.hall[table.id])) return null;
      const names = st.awards.actor.map((s) => String(table.meta.names[st.pids[s]] || '').slice(0, 12)).filter(Boolean);
      return names.length ? { kind: 'hall', names } : null;
    }
    if (st.deadline == null) return null; // 締め切りの無い場面（演技・時間制限なしの role・vote）は to を書かない
    if (now >= st.deadline + TO_GRACE) return { kind: 'to', i: table.log.length, f: st.mark, deadline: st.deadline };
    return null;
  }

  const api = { ID, ODAI_MAX, TO_GRACE, AFTER_STALL, rules, parseTable, derive, hallCounts, lastOdai, untimedOn, Actions, duty };
  if (isNode) module.exports = api;
  else root.GAME = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
