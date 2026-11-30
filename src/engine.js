/* あなた演技派ね。: 進行の再生（純粋な計算。仕様 docs/01_spec.md §2〜§4）
 * 全端末が同じ meta と記録（log）から同じ状態を出す。乱数は使わない（くじは開演時に meta に書く）。
 * ブラウザでは window.EGE、Node では module.exports。 */
(function (root) {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;

  const ENGINE_VER = 1;
  const MIN_PLAYERS = 3, MAX_PLAYERS = 10, SCENES = 8;
  const LIMIT = { role: 30000, vote: 20000, reveal: 15000 }; // ms。演技は制限なし
  const KINDS = ['ok', 'done', 'v', 'next', 'skip', 'to'];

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
  /** 場面の印（to と skip の f に使う） */
  const mark = (phase, k) => phase + ':' + k;

  /**
   * meta と記録から状態を出す。log: [{p,k,t,v?,f?}] は番号順・欠番なし。
   * 戻り値 st = { n, pids, phase, turn, actor, start, oks[], votes{seat:v}, turns[], scores[], hits[], guessed[], awards, deadline, mark }
   *   phase: 'role' | 'act' | 'vote' | 'reveal' | 'result'
   *   turns[k] = { actor, role, votes:{seat:v}, correct:[seat], skipped }
   */
  function replay(meta, log) {
    const pids = meta.players.slice(), n = pids.length;
    const roles = meta.roles, order = meta.order;
    const st = {
      n, pids, phase: 'role', turn: 0, start: meta.createdAt, oks: Array(n).fill(false), votes: {},
      turns: [], scores: Array(n).fill(0), hits: Array(n).fill(0), guessed: Array(n).fill(0), awards: null,
    };
    const actorOf = (k) => order[k];
    const begin = (phase, t) => { st.phase = phase; st.start = t; };
    const finishTurn = (t, skipped) => {
      const actor = actorOf(st.turn), role = roles[actor];
      const correct = skipped ? [] : Object.keys(st.votes).map(Number).filter((s) => st.votes[s] === role).sort((a, b) => a - b);
      st.turns.push({ actor, role, votes: Object.assign({}, st.votes), correct, skipped: !!skipped });
      for (const s of correct) { st.scores[s] += 1; st.guessed[s] += 1; }
      st.scores[actor] += correct.length; st.hits[actor] = correct.length;
      st.votes = {};
      if (skipped) nextTurn(t); else begin('reveal', t);
    };
    const nextTurn = (t) => {
      st.turn += 1;
      if (st.turn >= n) { begin('result', t); st.awards = awards(st); } else begin('act', t);
    };
    const votersLeft = () => { let c = 0; for (let s = 0; s < n; s++) if (s !== actorOf(st.turn) && st.votes[s] === undefined) c++; return c; };

    for (const a of log) {
      if (!a || typeof a.t !== 'number' || !KINDS.includes(a.k)) continue;
      if (st.phase === 'result') break;
      const seat = pids.indexOf(a.p);
      const m = mark(st.phase, st.turn);
      if (a.k === 'to') { // 時間切れ: 印が今と一致し、締め切りを過ぎていること（書いた人は誰でもよい）
        const lim = LIMIT[st.phase];
        if (!lim || a.f !== m || a.t < st.start + lim) continue;
        if (st.phase === 'role') begin('act', a.t);
        else if (st.phase === 'vote') finishTurn(a.t, false);
        else if (st.phase === 'reveal') nextTurn(a.t);
        continue;
      }
      if (seat < 0) continue; // 参加者以外の記録は無視（時間切れ以外）
      if (a.k === 'ok') {
        if (st.phase !== 'role' || st.oks[seat]) continue;
        st.oks[seat] = true;
        if (st.oks.every(Boolean)) begin('act', a.t);
      } else if (a.k === 'done') {
        if (st.phase !== 'act' || seat !== actorOf(st.turn)) continue;
        begin('vote', a.t);
      } else if (a.k === 'skip') {
        if (st.phase !== 'act' || a.f !== m) continue;
        finishTurn(a.t, true);
      } else if (a.k === 'v') {
        if (st.phase !== 'vote' || seat === actorOf(st.turn) || st.votes[seat] !== undefined) continue;
        if (!Number.isInteger(a.v) || a.v < 0 || a.v >= SCENES) continue;
        st.votes[seat] = a.v;
        if (votersLeft() === 0) finishTurn(a.t, false);
      } else if (a.k === 'next') {
        if (st.phase !== 'reveal' || a.f !== m) continue;
        nextTurn(a.t);
      }
    }
    st.actor = st.phase === 'result' ? -1 : actorOf(st.turn);
    st.mark = mark(st.phase, st.turn);
    st.deadline = LIMIT[st.phase] ? st.start + LIMIT[st.phase] : null;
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

  const api = { ENGINE_VER, MIN_PLAYERS, MAX_PLAYERS, SCENES, LIMIT, KINDS, shuffle, dealRoles, dealOrder, pickOdai, mark, replay, awards };
  if (isNode) module.exports = api;
  else root.EGE = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
