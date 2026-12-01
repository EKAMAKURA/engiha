/* あなた演技派ね。: 進行の再生（純粋な計算。仕様 docs/01_spec.md §2〜§4）
 * 全端末が同じ meta と記録（log）から同じ状態を出す。乱数は使わない（くじは開演時に meta に書く）。
 * ブラウザでは window.EGE、Node では module.exports。 */
(function (root) {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;

  const ENGINE_VER = 2; // 2: 時間制限なし（meta.untimed、仕様 U3）（2026-12-01）
  const MIN_PLAYERS = 3, MAX_PLAYERS = 10, SCENES = 8;
  const LIMIT = { role: 30000, vote: 20000, reveal: 15000 }; // ms。演技は制限なし
  const UNTIMED_PHASES = ['role', 'vote']; // 時間制限なし（U3）で締め切りを外す、人が操作する場面。reveal は表示だけなので時間で進む
  /** 場面の制限時間（ms）。時間制限なしの人が操作する場面は Infinity、制限の無い場面は undefined */
  const limitOf = (untimed, phase) => (untimed && UNTIMED_PHASES.includes(phase) ? Infinity : LIMIT[phase]);
  const KINDS = ['done', 'skip', 'next', 'to']; // log の種類（おぼえた・投票は人ごとの場所）

  // ---- 開演時のくじ（乱数は呼び出し側から。rnd() は 0 以上 1 未満） ----
  function shuffle(arr, rnd) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  /** 担当（席順）: 8人以下はかぶり無し、9人以上は8つ全部＋残りは無作為 */
  function dealRoles(n, rnd) {
    if (n < MIN_PLAYERS || n > MAX_PLAYERS) throw new Error(MIN_PLAYERS + '〜' + MAX_PLAYERS + '人で遊べます（いま' + n + '人）');
    const all = shuffle([0, 1, 2, 3, 4, 5, 6, 7], rnd);
    if (n <= SCENES) return all.slice(0, n);
    const extra = []; for (let i = SCENES; i < n; i++) extra.push(Math.floor(rnd() * SCENES));
    return shuffle(all.concat(extra), rnd);
  }
  /** 演技の順番（席番号の並び） */
  function dealOrder(n, rnd) { return shuffle(Array.from({ length: n }, (_, i) => i), rnd); }
  /**
   * お題を選ぶ。used: 出たお題の id の配列。全部出ていたら一巡（reset）して、直前（last）以外から。
   * 戻り値 { id, reset }
   */
  function pickOdai(ids, used, last, rnd) {
    const u = new Set(used || []);
    let pool = ids.filter((id) => !u.has(id)), reset = false;
    if (pool.length === 0) { reset = true; pool = ids.filter((id) => id !== last); if (pool.length === 0) pool = ids.slice(); }
    return { id: pool[Math.floor(rnd() * pool.length)], reset };
  }

  // ---- 再生 ----
  /** 場面の印（to・skip・next の f に使う） */
  const mark = (phase, k) => phase + ':' + k;

  /** meta の形が正しいか（担当と順番の数・値）。正しくなければ理由の文字列 */
  function badMeta(meta) {
    const n = meta.players.length;
    if (n < MIN_PLAYERS || n > MAX_PLAYERS) return '人数';
    if (new Set(meta.players).size !== n) return '参加者の重複';
    if (meta.roles.length !== n || !meta.roles.every((r) => Number.isInteger(r) && r >= 0 && r < SCENES)) return '担当';
    if (meta.order.length !== n || new Set(meta.order).size !== n || !meta.order.every((s) => Number.isInteger(s) && s >= 0 && s < n)) return '順番';
    return null;
  }

  /**
   * 記録から状態を出す（仕様 §3 の表）。端末の時刻や presence は見ない。
   * rec = { log: [{p,k,t,f?}]（番号順・欠番なし）, ok: {pid:{t}}, votes: {k:{pid:{v,t}}} }
   * 戻り値 st = { n, pids, phase, turn, actor, start, deadline, mark, oks[], votes{seat:v}, turns[], scores[], hits[], guessed[], chances[], awards, stopped }
   *   phase: 'role' | 'act' | 'vote' | 'reveal' | 'result'
   *   turns[k] = { actor, role, votes:{seat:v}, correct:[seat], skipped }
   */
  function replay(meta, rec) {
    const pids = meta.players.slice(), n = pids.length;
    const roles = meta.roles, order = meta.order;
    const log = (rec && rec.log) || [], okRec = (rec && rec.ok) || {}, voteRec = (rec && rec.votes) || {};
    const st = {
      n, pids, phase: 'role', turn: 0, start: meta.createdAt, oks: Array(n).fill(false), votes: {},
      turns: [], scores: Array(n).fill(0), hits: Array(n).fill(0), guessed: Array(n).fill(0), chances: Array(n).fill(0),
      awards: null, stopped: null, untimed: meta.untimed === true,
    };
    const bad = badMeta(meta);
    if (bad) { st.stopped = bad; return finish(st, order); }
    const actorOf = (k) => order[k];
    const lim = (phase) => limitOf(st.untimed, phase);
    const begin = (phase, t) => { st.phase = phase; st.start = t; };
    const nextTurn = (t) => {
      st.turn += 1;
      if (st.turn >= n) { begin('result', t); st.awards = awards(st); } else begin('act', t);
    };
    /** おぼえた: 参加者ごとの時刻（無ければ null） */
    const okTimes = () => pids.map((pid) => { const r = okRec[pid]; return r && typeof r.t === 'number' ? r.t : null; });
    /** 今の番の有効な票 {seat: {v,t}}（演じる人以外・開始以降・締め切り前・0..7） */
    const validVotes = () => {
      const out = {}, vr = voteRec[st.turn] || {};
      const actor = actorOf(st.turn);
      for (let s = 0; s < n; s++) {
        const r = vr[pids[s]];
        if (s === actor || !r || typeof r.t !== 'number' || !Number.isInteger(r.v) || r.v < 0 || r.v >= SCENES) continue;
        if (r.t < st.start || r.t >= st.start + lim('vote')) continue;
        out[s] = { v: r.v, t: r.t };
      }
      return out;
    };
    const plain = (vv) => { const o = {}; for (const s of Object.keys(vv)) o[s] = vv[s].v; return o; };
    const finishTurn = (t, skipped) => {
      const actor = actorOf(st.turn), role = roles[actor];
      const votes = skipped ? {} : plain(validVotes());
      const correct = Object.keys(votes).map(Number).filter((s) => votes[s] === role).sort((a, b) => a - b);
      st.turns.push({ actor, role, votes, correct, skipped: !!skipped });
      if (!skipped) for (let s = 0; s < n; s++) if (s !== actor) st.chances[s] += 1;
      for (const s of correct) { st.scores[s] += 1; st.guessed[s] += 1; }
      st.scores[actor] += correct.length; st.hits[actor] = correct.length;
      if (skipped) nextTurn(t); else begin('reveal', t);
    };
    /** 人ごとの記録で今の場面が締まる時刻（締まらなければ null） */
    const closeAt = () => {
      if (st.phase === 'role') {
        const ts = okTimes();
        if (ts.some((t) => t == null)) return null;
        const mx = Math.max(...ts);
        return mx < st.start + lim('role') ? Math.max(mx, st.start) : null;
      }
      if (st.phase === 'vote') {
        const vv = validVotes(), keys = Object.keys(vv);
        if (keys.length < n - 1) return null;
        return Math.max(...keys.map((s) => vv[s].t));
      }
      return null;
    };
    /** 時刻 t までに締まる場面を進める */
    const settle = (t) => {
      for (let guard = 0; guard < 4 * n + 4; guard++) {
        const c = closeAt();
        if (c == null || c > t) return;
        if (st.phase === 'role') begin('act', c); else finishTurn(c, false);
      }
    };

    for (const a of log) {
      if (!a || typeof a.t !== 'number' || !KINDS.includes(a.k)) continue;
      settle(a.t);
      if (st.phase === 'result') break;
      const seat = pids.indexOf(a.p);
      const m = mark(st.phase, st.turn);
      if (a.k === 'to') { // 時間切れ: 印が今と一致し、締め切りを過ぎていること（書いた人は誰でもよい）
        const L = lim(st.phase); // 時間制限なしの role・vote は Infinity（to は効かない）
        if (!L || !Number.isFinite(L) || a.f !== m || a.t < st.start + L) continue;
        if (st.phase === 'role') begin('act', a.t);
        else if (st.phase === 'vote') finishTurn(a.t, false);
        else if (st.phase === 'reveal') nextTurn(a.t);
        continue;
      }
      if (seat < 0) continue; // 観戦者の記録は無視（時間切れ以外）
      if (a.k === 'done') {
        if (st.phase !== 'act' || seat !== actorOf(st.turn)) continue;
        begin('vote', a.t);
      } else if (a.k === 'skip') {
        if (st.phase !== 'act' || a.f !== m) continue;
        finishTurn(a.t, true);
      } else if (a.k === 'next') {
        if (st.phase !== 'reveal' || a.f !== m) continue;
        nextTurn(a.t);
      }
    }
    settle(Infinity);
    st.oks = okTimes().map((t) => t != null);       // 画面用: おぼえた人
    if (st.phase === 'vote') st.votes = plain(validVotes()); // 画面用: いまの番の票
    return finish(st, order);
  }
  function finish(st, order) {
    st.actor = st.phase === 'result' || st.stopped ? -1 : order[st.turn];
    st.mark = mark(st.phase, st.turn);
    const L = limitOf(st.untimed, st.phase);
    st.deadline = !st.stopped && L && Number.isFinite(L) ? st.start + L : null;
    return st;
  }

  /** 表彰（同点は全員。最大が 0 なら該当なし＝空） */
  function awards(st) {
    const best = (arr) => { const mx = Math.max(...arr); return mx > 0 ? arr.map((v, i) => (v === mx ? i : -1)).filter((i) => i >= 0) : []; };
    const rank = st.scores.map((s, i) => ({ seat: i, score: s })).sort((a, b) => b.score - a.score || a.seat - b.seat);
    let place = 0;
    rank.forEach((r, i) => { if (i === 0 || r.score !== rank[i - 1].score) place = i + 1; r.place = place; });
    return { star: best(st.scores), actor: best(st.hits), detective: best(st.guessed), rank };
  }

  const api = { ENGINE_VER, MIN_PLAYERS, MAX_PLAYERS, SCENES, LIMIT, UNTIMED_PHASES, limitOf, KINDS, shuffle, dealRoles, dealOrder, pickOdai, mark, badMeta, replay, awards };
  if (isNode) module.exports = api;
  else root.EGE = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
