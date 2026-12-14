(() => {
  "use strict";

  // ===== バージョン =====
  // 変更を公開するたびにここだけ上げる（画面右上に表示される）
  // 1.0 公開 / 1.1 4択 / 1.2 毎週の英単語テスト / 1.3 まぐれ当たりボタン・バージョン表示
  // 1.4 テストを途中でやめる・続きから再開する／ページを開き直すと記録が消えていた不具合を修正
  const APP_VERSION = "1.4";

  // ===== 設定 =====
  const UNIT_SIZE = 30;  // テスト番号がない本（熟語・ターゲット）は30問ずつ
  // 間違えた日から 1日後 → 3日後 → 7日後 に復習（前回の復習からの間隔で 1, 2, 4 日）
  const INTERVALS = [1, 2, 4];
  const REVIEW_STEPS = INTERVALS.length;
  const STORAGE_KEY = "wordDrill.v1";
  const PAUSE_KEY = "wordDrill.paused";  // 途中でやめたテスト（このブラウザの中だけ）

  // ===== 単語データ =====
  // 本・レベルごとにまとめ（SECTIONS）、その中を単元（UNITS）に分ける。
  // 中学英単語3200 の英単語（id が s…）は、学校の単語テスト（Vocabulary Test No.）の範囲で区切る
  const WORDS = (window.WORDS || []).map((w) => ({ ...w, id: w.id || w.word }));
  const TESTS = (window.TESTS || []).map((t) => ({ ...t, words: [], units: [] }));
  function testOf(w) {
    if (!/^s\d/.test(w.id)) return null;
    return TESTS.find((t) => w.no >= t.from && w.no <= t.to) || null;
  }
  WORDS.forEach((w) => { const t = testOf(w); if (t) { w.test = t; t.words.push(w); } });
  // テスト1回分（約29語）をそのまま1つの単元にする
  TESTS.forEach((t) => { t.words.forEach((w) => { w.unitKey = `t${t.no}`; }); });
  const SECTIONS = [];
  const UNITS = [];
  WORDS.forEach((w) => {
    const key = `${w.book || ""}|${w.level || ""}`;
    let sec = SECTIONS[SECTIONS.length - 1];
    if (!sec || sec.key !== key) {
      const lv = w.level == null || w.level === "" ? "" : typeof w.level === "number" ? `Lv${w.level}` : w.level;
      sec = { key, book: w.book || "", lv, title: [w.book, lv].filter(Boolean).join(" ") || "単語", units: [] };
      SECTIONS.push(sec);
    }
    let unit = sec.units[sec.units.length - 1];
    const brk = w.unitKey ? !unit || unit.key !== w.unitKey : !unit || unit.words.length >= UNIT_SIZE || unit.test;
    if (brk) {
      unit = { index: UNITS.length, section: sec, words: [], key: w.unitKey || null, test: w.test || null };
      sec.units.push(unit);
      UNITS.push(unit);
      if (unit.test) unit.test.units.push(unit);
    }
    unit.words.push(w);
  });
  UNITS.forEach((u) => {
    const nos = u.words.map((w) => w.no).filter((n) => n != null);
    u.label = nos.length ? `No.${nos[0]}〜${nos[nos.length - 1]}` : `Unit ${u.index + 1}`;
  });
  // 毎週の英単語テスト：塾の学習記録シートの予定週ごとに、その週の Vocabulary Test の範囲から出題する
  // （ページ範囲のテストは単語番号がないので出題できない → missing に入れて画面に書く）
  const WEEKLY = (window.WEEKLY || []).map((wk) => {
    const [y, m, d] = wk.start.split("-").map(Number);
    const tests = wk.tests.map((no) => TESTS.find((t) => t.no === no && t.words.length)).filter(Boolean);
    return {
      ...wk,
      startDay: Math.floor(Date.UTC(y, m - 1, d) / 86400000),
      testObjs: tests,
      missing: wk.tests.filter((no) => !tests.some((t) => t.no === no)),
      words: tests.flatMap((t) => t.words),
    };
  });
  // 番号の並びを「61〜64・74〜78」のようにまとめて書く
  function noRanges(nos) {
    const out = [];
    nos.slice().sort((a, b) => a - b).forEach((n) => {
      const last = out[out.length - 1];
      if (last && n === last[1] + 1) last[1] = n; else out.push([n, n]);
    });
    return out.map(([a, b]) => a === b ? `${a}` : `${a}〜${b}`).join("・");
  }

  // 同じ英単語の意味を、本をまたいでまとめる（どちらの本の訳で答えても正解にするため）
  const byHead = new Map();
  WORDS.forEach((w) => {
    const k = headKey(w.word);
    (byHead.get(k) || byHead.set(k, []).get(k)).push(w);
  });
  // 意味（の中心部分）→ その意味を持つ見出し語（「大きい」→ big / large など）。初回の答え合わせで作る
  let meaningIndex = null;
  function wordsWithMeaning(core) {
    if (!meaningIndex) {
      meaningIndex = new Map();
      const put = (k, w) => (meaningIndex.get(k) || meaningIndex.set(k, new Set()).get(k)).add(w);
      WORDS.forEach((w) => jaVariants(w.meaning).forEach((v) => {
        put("=" + v, w);                    // 意味の言い方がまったく同じ（「店」→ shop / store）
        const c = jaCore(v);
        if (c.length >= 2) put(c, w);       // 中心部分が同じ（「大きい」「大きな」→ big / large）
      }));
    }
    return meaningIndex.get(core) || [];
  }
  function headKey(word) {
    return String(word).toLowerCase().replace(/[~〜～…―.()（）]/g, " ").replace(/\s+/g, " ").trim();
  }

  // ===== 保存データ =====
  // 進み具合は「英語 → 意味」(en2ja) と「意味 → 英語」(ja2en) で別々に記録する
  const DIRS = ["en2ja", "ja2en"];
  const DIR_LABEL = { en2ja: "英語 → 意味", ja2en: "意味 → 英語" };
  const byId = new Map(WORDS.map((w) => [w.id, w]));

  // 答え方：入力する（type）か 4択から選ぶ（choice）か。記録はどちらも同じ方向の記録に入る
  const STYLES = ["type", "choice"];
  const STYLE_LABEL = { type: "入力して答える", choice: "4択で答える" };
  // 読み込みは STYLES を決めた後に行う（先に読むと migrate でエラーになり、記録が空として扱われていた）
  let state = load();
  function blankState() {
    return { progress: { en2ja: {}, ja2en: {} }, settings: { mode: "en2ja", style: "type" }, weekly: {} };
  }
  // 以前の形式（方向の区別なし）の記録は、両方の方向に引き継ぐ
  function migrate(s) {
    const out = blankState();
    out.settings = { ...out.settings, ...(s.settings || {}) };
    if (!DIRS.includes(out.settings.mode)) out.settings.mode = "en2ja";
    if (!STYLES.includes(out.settings.style)) out.settings.style = "type";
    if (s.weekly && typeof s.weekly === "object") out.weekly = { ...s.weekly };
    const p = s.progress || {};
    if (p.en2ja || p.ja2en) {
      DIRS.forEach((d) => { out.progress[d] = { ...(p[d] || {}) }; });
    } else {
      Object.entries(p).forEach(([id, v]) => { if (v && v.status) DIRS.forEach((d) => { out.progress[d][id] = { ...v }; }); });
    }
    return out;
  }
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (s && s.progress) return migrate(s);
    } catch (e) { /* 読めないときは初期状態 */ }
    return blankState();
  }
  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* 保存できない環境 */ }
  }
  // ===== 途中でやめたテスト =====
  // 答えた問題はその場で記録されるので、ここには「出題の順番・いま何問目か・それまでの結果」だけを残す
  function sessionRef(s) {
    if (s.kind === "weekly") return { week: s.unit.week.label };
    if (s.kind === "unit") return s.unit.label === "全範囲" && s.unit.test ? { test: s.unit.test.no } : { unit: s.unit.index };
    return null;
  }
  function savePaused() {
    const s = session;
    if (!s || s.kind === "practice" || s.i <= 0 || s.i >= s.items.length) return;
    const data = {
      kind: s.kind, dir: s.dir, style: s.style, i: s.i, ref: sessionRef(s), at: Date.now(),
      items: s.items.map((x) => [x.w.id, x.dir]),
      results: s.results.map((r) => ({ id: r.w.id, dir: r.dir, ok: r.ok, typed: r.typed || "", lucky: r.lucky, after: r.after })),
    };
    try { localStorage.setItem(PAUSE_KEY, JSON.stringify(data)); } catch (e) { /* 保存できない環境 */ }
  }
  function clearPaused() {
    try { localStorage.removeItem(PAUSE_KEY); } catch (e) { /* 保存できない環境 */ }
  }
  // 保存した続きを、出題できる形に戻す。単語データが変わって戻せないときは null
  function loadPaused() {
    let d;
    try { d = JSON.parse(localStorage.getItem(PAUSE_KEY)); } catch (e) { d = null; }
    if (!d || !Array.isArray(d.items) || !Array.isArray(d.results)) return null;
    if (!["unit", "review", "weekly"].includes(d.kind) || !DIRS.includes(d.dir) || !STYLES.includes(d.style)) return null;
    const items = d.items.map(([id, dir]) => ({ w: byId.get(id), dir }));
    const results = d.results.map((r) => ({ ...r, w: byId.get(r.id) }));
    if (items.some((x) => !x.w || !DIRS.includes(x.dir)) || results.some((r) => !r.w)) return null;
    if (!(d.i > 0 && d.i < items.length) || results.length !== d.i) return null;
    let unit = null;
    const ref = d.ref || {};
    if (d.kind === "weekly") {
      const wk = WEEKLY.find((x) => x.label === ref.week);
      if (!wk) return null;
      unit = { week: wk };
    } else if (d.kind === "unit") {
      if (ref.test != null) {
        const t = TESTS.find((x) => x.no === ref.test && x.units.length);
        if (!t) return null;
        const last = t.units[t.units.length - 1];
        unit = { index: last.index, section: last.section, label: "全範囲", test: t };
      } else {
        unit = UNITS[ref.unit];
        if (!unit) return null;
      }
    }
    return { kind: d.kind, unit, dir: d.dir, style: d.style, i: d.i, results, items, at: d.at };
  }
  // 途中でやめる：答えて「次へ」を押す前なら、その答えも記録してからやめる
  // then: やめたあとに開く画面（ふつうはホーム、⚙ を押したときは設定）
  function pauseSession(then = renderHome) {
    const s = session;
    if (!s) { then(); return; }
    if (s.answer) {
      commitAnswer();
      if (s.i >= s.items.length) { if (s.kind !== "practice") clearPaused(); renderResult(); return; }
    }
    savePaused();
    then();
  }
  function inQuestion() { return !!(session && session.i < session.items.length && $app.querySelector(".q-card")); }
  function resumePaused() {
    const p = loadPaused();
    if (!p) { clearPaused(); renderHome(); return; }
    session = { ...p, resumed: true };
    renderQuestion();
    window.scrollTo(0, 0);
  }

  function curDir() { return state.settings.mode; }
  function curStyle() { return state.settings.style || "type"; }
  function prog(id, dir = curDir()) {
    return state.progress[dir][id] || { status: "new", stage: 0, due: null, ok: 0, ng: 0 };
  }
  function setProg(dir, id, p) {
    state.progress[dir][id] = p;
    save();
    cloud.markDirty(dir, id);
  }

  // ===== アカウントへの保存（claude.ai で開いたとき。スマホとパソコンで記録を共有） =====
  // 自分だけが読み書きできる場所 data/users/<自分のid>/ に、方向・本・番号500件ごとにまとめて保存する
  const STATUS_CODE = { new: 0, learning: 1, mastered: 2 };
  const CODE_STATUS = ["new", "learning", "mastered"];
  const cloud = {
    col: null, ready: false, dirty: new Set(), timer: null, writing: false,
    chunkOf(dir, id) {
      const w = byId.get(id);
      return `${dir}~${String(id).replace(/[0-9]+$/, "").replace(/[^A-Za-z]/g, "") || "x"}~${Math.floor(((w && w.no) || 0) / 500)}`;
    },
    markDirty(dir, id) {
      if (!this.col) return;
      this.dirty.add(this.chunkOf(dir, id));
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.flush(), 1500);
    },
    markAll() {
      if (!this.col) return;
      DIRS.forEach((d) => {
        WORDS.forEach((w) => this.dirty.add(this.chunkOf(d, w.id)));
        Object.keys(state.progress[d]).forEach((id) => this.dirty.add(this.chunkOf(d, id)));
      });
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.flush(), 300);
    },
    async flush() {
      if (!this.col || this.writing) return;
      this.writing = true;
      try {
        while (this.dirty.size) {
          const key = this.dirty.values().next().value;
          this.dirty.delete(key);
          const dir = key.split("~")[0];
          const body = {};
          Object.entries(state.progress[dir] || {}).forEach(([id, p]) => {
            if (this.chunkOf(dir, id) === key) body[id] = [STATUS_CODE[p.status] || 0, p.stage || 0, p.due ?? null, p.ok || 0, p.ng || 0];
          });
          try { await this.col.doc(key).set({ p: body }); }
          catch (e) {
            if (e && e.code === "unavailable") { this.dirty.add(key); await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1500)); }
            else { setSyncNote("アカウントに保存できませんでした。記録はこのブラウザに残っています。"); break; }
          }
        }
      } finally { this.writing = false; }
    },
  };
  function unpack(a) {
    return { status: CODE_STATUS[a[0]] || "new", stage: a[1] || 0, due: a[2] ?? null, ok: a[3] || 0, ng: a[4] || 0 };
  }
  let syncNote = "";
  function setSyncNote(t) { syncNote = t; const el = document.getElementById("syncNote"); if (el) el.textContent = t; }
  async function initCloud() {
    if (!window.claude || typeof window.claude.use !== "function") return;
    try {
      const [db, user] = await Promise.all([window.claude.use("db"), window.claude.use("user")]);
      if (!db || !user) return;
      const uid = await user.id();
      if (!uid) return;
      const col = db.collection("data/users/" + uid);
      const snap = await col.limit(1000).get();
      cloud.col = col;
      if (snap.empty) {
        cloud.markAll();                               // 初めて：このブラウザの記録をアカウントに送る
      } else {
        const remote = { en2ja: {}, ja2en: {} };
        snap.docs.forEach((d) => {
          const dir = d.id.split("~")[0];
          if (!remote[dir]) return;
          Object.entries((d.data() || {}).p || {}).forEach(([id, a]) => { remote[dir][id] = unpack(a); });
        });
        // 両方にある単語は、答えた回数が多い方（新しい方）を採用。こちらにしかない記録は送る
        DIRS.forEach((dir) => {
          Object.entries(state.progress[dir]).forEach(([id, p]) => {
            const r = remote[dir][id];
            const n = (x) => (x.ok || 0) + (x.ng || 0);
            if (!r || n(p) > n(r)) { remote[dir][id] = p; cloud.markDirty(dir, id); }
          });
        });
        state.progress = remote;
        save();
      }
      cloud.ready = true;
      setSyncNote("記録はあなたのアカウントに保存され、スマホとパソコンで共有されます。");
      if (!session) renderHome();
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") cloud.flush(); });
    } catch (e) {
      setSyncNote("アカウントに接続できませんでした。記録はこのブラウザに保存されます。");
    }
  }

  // ===== 日付（ローカル日付を「日番号」で扱う） =====
  function today() {
    const d = new Date();
    return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
  }
  function fmtDay(n) {
    const d = new Date(n * 86400000);
    const diff = n - today();
    const md = `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
    if (diff <= 0) return `今日 (${md})`;
    if (diff === 1) return `明日 (${md})`;
    return `${diff}日後 (${md})`;
  }

  // ===== 復習スケジュール =====
  // 結果を記録した後の状態を返す（state はまだ変更しない）
  function nextProgress(id, ok, kind, dir) {
    const p = { ...prog(id, dir) };
    if (kind === "practice") return p;
    if (ok) p.ok++; else p.ng++;
    const t = today();
    if (!ok) {
      p.status = "learning"; p.stage = 0; p.due = t + INTERVALS[0];
    } else if (p.status === "new") {
      p.status = "mastered"; p.due = null;
    } else if (kind === "review" && p.status === "learning" && p.due <= t) {
      p.stage++;
      if (p.stage >= REVIEW_STEPS) { p.status = "mastered"; p.due = null; }
      else p.due = t + INTERVALS[p.stage];
    }
    return p;
  }
  function describe(before, after, ok, kind) {
    if (kind === "practice") return "練習モードなので記録はされません。";
    if (!ok) return before.status === "new"
      ? "明日の復習に出ます（明日 → 3日後 → 1週間後）。"
      : "復習をやり直します。明日もう一度出ます。";
    if (after.status === "mastered" && before.status !== "mastered") return "🎉 この単語はマスターしました！";
    if (after.status === "mastered") return "マスター済みの単語です。";
    if (after.stage > before.stage) return `復習 ${after.stage}/${REVIEW_STEPS} クリア。次は ${fmtDay(after.due)} に出ます。`;
    return `復習予定はそのままです（次回 ${fmtDay(after.due)}）。`;
  }
  function dueWords(dir = curDir()) {
    const t = today();
    return WORDS.filter((w) => { const p = prog(w.id, dir); return p.status === "learning" && p.due <= t; });
  }

  // ===== 答え合わせ =====
  function splitVariants(s) {
    return String(s || "").split(/\s*[\/／;；]\s*/).map((v) => v.trim()).filter(Boolean);
  }
  // 見出し語の別解：「a, an」はそれぞれ、「a little (～)」はカッコあり・なしの両方
  function enVariants(word) {
    const out = new Set();
    splitVariants(word).forEach((v) => v.split(/\s*,\s*/).forEach((x) => {
      out.add(x.replace(/\s*[（(][^）)]*[）)]/g, ""));
      out.add(x.replace(/[（()）]/g, ""));
      const inner = x.match(/[（(]([^）)]*)[）)]/);
      if (inner && normEn(inner[1]).length >= 2) out.add(inner[1]);
    }));
    return [...out];
  }
  const POSSESSIVE = /\b(one's|someone's|my|your|his|her|our|their|its)\b/g;
  const REFLEXIVE = /\b(oneself|myself|yourself|himself|herself|itself|ourselves|yourselves|themselves)\b/g;
  function normEn(s, loose) {
    let t = String(s).normalize("NFKC").toLowerCase()
      .replace(/[’‘`]/g, "'")
      .replace(/[~〜～…―]+\s*ing\b/g, " ")
      .replace(/[~〜～…―]/g, " ")
      .replace(/\bing\b/g, " ")
      .replace(/\./g, "")
      .replace(/[,!?。、]/g, " ");
    if (loose) t = t.replace(POSSESSIVE, "one's").replace(REFLEXIVE, "oneself");
    return t.replace(/\s+/g, " ").trim();
  }
  function matchEn(typed, word) {
    return enVariants(word.word).some((v) => {
      const loose = /one's|oneself/i.test(v);
      const t = normEn(typed, loose), n = normEn(v, loose);
      return t !== "" && (t === n || (n.startsWith("be ") && t === n.slice(3)));
    });
  }
  // 結果: 0 = 不正解, 1 = 正解, 2 = 近い答えなので正解にした
  function checkEn(typed, word) {
    if (matchEn(typed, word)) return 1;
    // 同じ意味を持つ別の見出し語（「大きい」に large と答えた など）でも正解にする
    const vs = jaVariants(word.meaning);
    const cores = new Set([...vs.map((v) => "=" + v), ...vs.map(jaCore).filter((c) => c.length >= 2)]);
    for (const c of cores) {
      for (const w of wordsWithMeaning(c)) {
        if (w !== word && matchEn(typed, w)) return 2;
      }
    }
    return 0;
  }

  // --- 日本語の答え合わせ ---
  const KANJI_NUM = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
  const NUM_READ = {
    "〇": "ぜろ|れい", "一": "ひと|いち|いっ|ひ", "二": "ふた|に|ふつ", "三": "み|みっ|さん", "四": "よ|よん|よっ|し",
    "五": "いつ|ご", "六": "む|むっ|ろく|ろっ", "七": "なな|しち", "八": "や|やっ|はち|はっ", "九": "ここの|きゅう|く",
    "十": "とお|と|じゅう|じゅっ|じっ",
  };
  function normJa(s) {
    return String(s).normalize("NFKC")
      // 「1つ」「一つ」「ひとつ」を同じに扱うため、単独の数字（0〜10）は漢数字にそろえる
      .replace(/(?<![0-9])(10|[0-9])(?![0-9])/g, (d) => KANJI_NUM[+d])
      .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))  // カタカナ→ひらがな
      .replace(/[\s「」『』、。,.・!?！？~〜～…―()（）\[\]［］]/g, "");
  }
  function jaVariants(meaning) {
    const out = new Set();
    splitVariants(meaning).forEach((v) => {
      v.split(/[、,，]/).forEach((x) => {
        out.add(normJa(x.replace(/[（(][^）)]*[）)]/g, "").replace(/[［\[][^］\]]*[］\]]/g, "")));  // カッコ内を除く
        out.add(normJa(x));                                                                          // カッコ内も含める
      });
    });
    out.delete("");
    return [...out];
  }
  // 中心部分：前後の助詞・活用語尾など、言い方で変わりやすい部分を取り除く
  const JA_HEAD = /^(を|に|と|の|が|へ|で|は|から|より|について|に対して|として)+/;
  const JA_TAIL = /(している|していた|させる|される|しない|しません|します|しました|した|して|する|ません|ました|ます|できる|です|だった|だ|こと|もの|かった|くて|的な|的に|な|に|の|を|が|て|た|る|う|い|く|さ|み)$/;
  function jaCore(s) {
    let t = normJa(s);
    const h = t.replace(JA_HEAD, "");
    if (h) t = h;
    for (let i = 0; i < 2; i++) {
      const c = t.replace(JA_TAIL, "");
      if (c.length >= 1 && c !== t) t = c; else break;
    }
    return t;
  }
  function editDistance(a, b) {
    const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    return dp[a.length][b.length];
  }
  // ひらがなで答えた場合：漢字の部分を「かな1〜4文字」とみなして照合（例：たべる → 食べる）
  const KANJI = /[一-鿿々〆]/;
  function kanaMatch(t, v) {
    // 漢字だけの意味（「犬」など）は読みがわからないので対象外（「ねこ」を誤って正解にしないため）
    if (!/^[ぁ-んー]+$/.test(t) || !KANJI.test(v) || !/[ぁ-ん]/.test(v)) return false;
    // 漢数字は読み方を決めておく（「もう一つ」に「もうふたつ」を正解にしないため）。ほかの漢字は かな1〜4文字
    const src = [...v].map((c) => NUM_READ[c] ? `(?:${NUM_READ[c]})`
      : KANJI.test(c) ? "[ぁ-んー]{1,4}" : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("");
    return new RegExp(`^${src}$`).test(t);
  }
  function jaSimilar(t, v) {
    if (t === v) return 1;
    const ct = jaCore(t), cv = jaCore(v);
    if (ct && ct === cv) return 1;
    if (kanaMatch(t, v) || kanaMatch(ct, cv) || kanaMatch(v, t) || kanaMatch(cv, ct)) return 1;
    // 片方がもう片方を含む（「心配」と「心配して」、「親切」と「親切な人」など）
    const [s, l] = ct.length <= cv.length ? [ct, cv] : [cv, ct];
    if (s.length >= 2 && l.includes(s) && s.length >= l.length * 0.5) return 2;
    // 1〜2文字の打ち間違い・送りがなの違い
    const min = Math.min(ct.length, cv.length);
    const d = editDistance(ct, cv);
    if ((min >= 3 && d <= 1) || (min >= 6 && d <= 2)) return 2;
    return 0;
  }
  function checkJa(typed, word) {
    // 「、」や「/」で複数書いた場合はどれか1つ合っていればよい
    const answers = String(typed).split(/[、,，\/／]/).map(normJa).filter(Boolean);
    if (!answers.length) return 0;
    // 同じ英単語が別の本にもあれば、その本の訳でも正解にする
    const pool = new Set();
    (byHead.get(headKey(word.word)) || [word]).forEach((w) => jaVariants(w.meaning).forEach((v) => pool.add(v)));
    let best = 0;
    for (const t of answers) for (const v of pool) {
      const r = jaSimilar(t, v);
      if (r === 1) return 1;
      if (r === 2) best = 2;
    }
    return best;
  }

  // ===== 4択の選択肢 =====
  // 正解1つ + 同じ単語データから選んだダミー3つ。なるべく同じ本・レベルで、品詞が同じ単語から選ぶ。
  // 正解とも取れる単語（同じ英単語・同じ意味の単語）はダミーにしない
  function choiceText(w, dir) { return dir === "en2ja" ? w.meaning : w.word; }
  function makeChoices(w, dir) {
    const sec = SECTIONS.find((s) => s.units.some((u) => u.words.includes(w)));
    const posKey = (x) => String(x.pos || "").split(/[・\/]/)[0];
    const near = sec ? sec.units.flatMap((u) => u.words) : [];
    const pools = [
      shuffle(near.filter((x) => posKey(x) === posKey(w))),
      shuffle(near),
      shuffle(WORDS.filter((x) => posKey(x) === posKey(w))),
      shuffle(WORDS),
    ];
    const seen = new Set([headKey(w.word), normJa(w.meaning), choiceText(w, dir)]);
    const picks = [];
    let tried = 0;
    for (const pool of pools) {
      for (const x of pool) {
        if (picks.length >= 3 || tried > 300) break;
        if (x === w) continue;
        const text = choiceText(x, dir);
        if (seen.has(text) || seen.has(headKey(x.word)) || seen.has(normJa(x.meaning))) continue;
        tried++;
        // ダミーが正解扱いになってしまう単語は使わない
        if (dir === "en2ja" ? checkJa(x.meaning, w) > 0 : checkEn(x.word, w) > 0) continue;
        // ダミーどうしが同じ意味にならないように
        if (picks.some((p) => dir === "en2ja" ? checkJa(x.meaning, p) > 0 : checkEn(x.word, p) > 0)) continue;
        picks.push(x);
        seen.add(text); seen.add(headKey(x.word)); seen.add(normJa(x.meaning));
      }
      if (picks.length >= 3) break;
    }
    return shuffle([w, ...picks]).map((x) => ({ text: choiceText(x, dir), correct: x === w }));
  }

  // ===== 表示ユーティリティ =====
  const $app = document.getElementById("app");
  const $title = document.getElementById("title");
  const $ver = document.getElementById("appVersion");
  if ($ver) $ver.textContent = "v" + APP_VERSION;
  const $back = document.getElementById("backBtn");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const canSpeak = "speechSynthesis" in window;

  function speak(text) {
    if (!canSpeak) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text.replace(/[~〜～…―]/g, " "));
    u.lang = "en-US"; u.rate = 0.9;
    speechSynthesis.speak(u);
  }

  // 例文の強調表示用：見た目が大きく変わる変化形
  const IRREGULAR = {
    say: "said", get: "got gotten", find: "found", give: "gave given", buy: "bought", write: "wrote written",
    sleep: "slept", send: "sent", lose: "lost", win: "won", build: "built", spend: "spent", break: "broke broken",
    catch: "caught", pay: "paid", lie: "lying lay lain", fight: "fought", tooth: "teeth", lead: "led", leaf: "leaves",
    steal: "stole stolen", wake: "woke woken", hide: "hid hidden", lily: "lilies", shoot: "shot", fry: "fried",
    lay: "laid", make: "made making", take: "took taken taking", come: "came coming", go: "went gone", see: "saw seen",
    eat: "ate eaten", run: "ran", sit: "sat", stand: "stood", think: "thought", teach: "taught", bring: "brought",
    tell: "told", leave: "left", meet: "met", feel: "felt", keep: "kept", hold: "held", hear: "heard", know: "knew known",
    begin: "began begun", swim: "swam", sing: "sang", drink: "drank", fly: "flew", draw: "drew", grow: "grew",
    throw: "threw", wear: "wore", sell: "sold", understand: "understood", become: "became", choose: "chose",
    forget: "forgot", fall: "fell", ride: "rode", drive: "drove", rise: "rose", shine: "shone", hang: "hung",
    feed: "fed", lend: "lent", bend: "bent", dig: "dug", shake: "shook", blow: "blew", slide: "slid", beat: "beat",
    child: "children", man: "men", woman: "women", foot: "feet", mouse: "mice", knife: "knives", shelf: "shelves",
  };

  // 例文の中の見出し語を強調する
  function highlight(example, word) {
    const first = enVariants(word.word)[0] || "";
    const tokens = first.split(/\s+/)
      .map((t) => t.replace(/[~〜～…―?!.]/g, ""))
      .filter((t) => t && t !== "ing");
    if (!tokens.length) return esc(example);
    const stem = (t) => t.length > 4 ? t.replace(/[ey]$/, "") : t;
    const tok = (t) => {
      if (t === "one's") return "\\w+(?:'s)?";
      if (t === "oneself") return "\\w+(?:self|selves)";
      if (t === "be") return "(?:be|is|am|are|was|were|been|being)";
      return t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    };
    const gap = "\\s+(?:\\w+\\s+)?";  // 間に1語入ってもよい（get along well with など）
    const rest = tokens.slice(1).map(tok).join(gap);
    const head = tokens[0].toLowerCase();
    const forms = [tok(stem(tokens[0])) + "\\w*", ...(IRREGULAR[head] || "").split(" ").filter(Boolean)];
    const tries = [
      "(?:" + forms.join("|") + ")" + (rest ? gap + rest : ""),
      tokens.length > 1 ? "\\w+\\s+" + rest : null,
    ];
    for (const src of tries) {
      if (!src) continue;
      const m = new RegExp("\\b(" + src + ")\\b", "i").exec(example);
      if (m) return esc(example.slice(0, m.index)) + `<mark>${esc(m[1])}</mark>` + esc(example.slice(m.index + m[1].length));
    }
    return esc(example);
  }

  function entryHtml(w) {
    return `
      <div class="entry">
        <div class="head">
          <span class="w">${esc(w.word)}</span>
          ${w.pos ? `<span class="pos">${esc(w.pos)}</span>` : ""}
          ${canSpeak ? `<button class="speak" data-speak="${esc(w.word)}" aria-label="発音">🔊</button>` : ""}
        </div>
        <div class="meaning">${esc(w.meaning)}</div>
        ${w.usage ? `<div class="usage">${esc(w.usage)}</div>` : ""}
        ${w.example ? `
          <div class="example">
            <div>${highlight(w.example, w)} ${canSpeak ? `<button class="speak" data-speak="${esc(w.example)}" aria-label="例文の発音">🔊</button>` : ""}</div>
            ${w.exampleJa ? `<div class="ja">${esc(w.exampleJa)}</div>` : ""}
          </div>` : ""}
      </div>`;
  }

  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-speak]");
    if (b) speak(b.dataset.speak);
  });

  // ===== 画面: ホーム =====
  function renderHome() {
    session = null;
    $title.textContent = "英単語ドリル";
    $back.hidden = true;

    let mastered = 0, learning = 0;
    WORDS.forEach((w) => { const s = prog(w.id).status; if (s === "mastered") mastered++; else if (s === "learning") learning++; });
    const fresh = WORDS.length - mastered - learning;
    const due = dueWords();
    const upcoming = WORDS.map((w) => prog(w.id)).filter((p) => p.status === "learning" && p.due > today()).map((p) => p.due);
    const nextDue = upcoming.length ? Math.min(...upcoming) : null;
    const mode = curDir();
    const other = DIRS.find((d) => d !== mode);
    const otherDue = dueWords(other).length;
    const paused = loadPaused();

    $app.innerHTML = `
      <div class="mode-switch" role="tablist" aria-label="出題のしかた">
        ${DIRS.map((d) => `<button data-mode="${d}" role="tab" aria-selected="${d === mode}" class="${d === mode ? "on" : ""}">${DIR_LABEL[d]}</button>`).join("")}
      </div>
      <div class="mode-switch style-switch" role="radiogroup" aria-label="答え方">
        ${STYLES.map((st) => `<button data-style="${st}" role="radio" aria-checked="${st === curStyle()}" class="${st === curStyle() ? "on" : ""}">${st === "choice" ? "🔘 " : "⌨️ "}${STYLE_LABEL[st]}</button>`).join("")}
      </div>
      <p class="muted mode-note">進み具合は「${DIR_LABEL.en2ja}」と「${DIR_LABEL.ja2en}」で別々に記録されます（入力と4択は共通）。いま表示しているのは <b>${DIR_LABEL[mode]}</b> です。</p>

      ${paused ? pausedCardHtml(paused) : ""}

      <div class="card">
        <div class="stats">
          <div class="stat mastered"><b>${mastered}</b><span>マスター</span></div>
          <div class="stat learning"><b>${learning}</b><span>復習中</span></div>
          <div class="stat"><b>${fresh}</b><span>未学習</span></div>
        </div>
        <div class="bar"><div style="width:${WORDS.length ? (mastered / WORDS.length) * 100 : 0}%"></div></div>
        <p class="muted" style="margin:6px 0 0;text-align:right">全 ${WORDS.length} 語中 ${mastered} 語マスター</p>
      </div>

      <div class="card review-card ${due.length ? "has" : ""}">
        <b>今日の復習 ${due.length} 問</b><span class="muted">（${DIR_LABEL[mode]}）</span>
        <p>${due.length
          ? "前に間違えた単語です。先にこちらをやりましょう。"
          : nextDue ? `今日の復習は終わりました。次の復習は ${fmtDay(nextDue)} です。` : "今のところ復習する単語はありません。"}</p>
        <button class="btn block ${due.length ? "warn" : "plain"}" id="startReview" ${due.length ? "" : "disabled"}>復習をはじめる</button>
        ${otherDue ? `<p class="other-due">「${DIR_LABEL[other]}」にも今日の復習が ${otherDue} 問あります。<button class="link-btn" id="switchDir">切り替える</button></p>` : ""}
      </div>

      ${weeklyCardHtml()}

      <div class="section-title">単元（テスト番号ごと）</div>
      ${SECTIONS.map((sec, i) => {
        const ws = sec.units.flatMap((u) => u.words);
        const heading = i === 0 || SECTIONS[i - 1].book !== sec.book
          ? `<div class="book-title">${esc(sec.book)}${i === 0 ? "" : "（参考）"}</div>` : "";
        const m = ws.filter((w) => prog(w.id).status === "mastered").length;
        const open = sec.key === openSectionKey();
        return `${heading}
          <details class="level" data-sec="${esc(sec.key)}" ${open ? "open" : ""}>
            <summary>
              <span class="lv-title">${esc(sec.lv || sec.title)}</span>
              <span class="lv-count">${m} / ${ws.length}</span>
              <span class="lv-bar"><span style="width:${ws.length ? (m / ws.length) * 100 : 0}%"></span></span>
            </summary>
            ${open ? unitsHtml(sec) : ""}
          </details>`;
      }).join("")}`;

    $app.querySelector("#startReview").onclick = () => startSession("review", shuffle(dueWords()));
    const rs = $app.querySelector("#resumeBtn");
    if (rs) rs.onclick = () => resumePaused();
    // 続きを消すのは、同じボタンを2回押したとき
    const dp = $app.querySelector("#dropPaused");
    if (dp) {
      let armed = false;
      dp.onclick = () => {
        if (!armed) { armed = true; dp.textContent = "もう一度押すと続きを消します（答えた分の記録は残ります）"; return; }
        clearPaused(); renderHome();
      };
    }
    $app.querySelectorAll("[data-mode]").forEach((b) => b.onclick = () => {
      state.settings.mode = b.dataset.mode; save(); renderHome();
    });
    $app.querySelectorAll("[data-style]").forEach((b) => b.onclick = () => {
      state.settings.style = b.dataset.style; save(); renderHome();
    });
    const sw = $app.querySelector("#switchDir");
    if (sw) sw.onclick = () => { state.settings.mode = other; save(); renderHome(); };
    $app.querySelectorAll("[data-weekly-start]").forEach((b) => b.onclick = () => {
      startWeekly(WEEKLY[+b.dataset.weeklyStart], +b.dataset.count);
    });
    $app.querySelectorAll("[data-week-pick]").forEach((b) => b.onclick = () => {
      weekPick = +b.dataset.weekPick; renderHome();
      const c = $app.querySelector(".weekly-card");
      if (c) c.scrollIntoView({ block: "start" });
    });
    $app.querySelectorAll("details.level").forEach((d) => d.addEventListener("toggle", () => {
      if (!d.open) return;
      // 開いたレベルを覚えておき、ほかのレベルは閉じる
      state.settings.openSection = d.dataset.sec; save();
      $app.querySelectorAll("details.level").forEach((o) => { if (o !== d && o.open) o.open = false; });
      if (!d.querySelector(".units")) {
        d.insertAdjacentHTML("beforeend", unitsHtml(SECTIONS.find((s) => s.key === d.dataset.sec)));
      }
    }));
    window.scrollTo(0, 0);
  }
  $app.addEventListener("click", onUnitClick);

  function onUnitClick(e) {
    const tb = e.target.closest("[data-test]");
    if (tb && !session) {
      const t = TESTS.find((x) => x.no === +tb.dataset.test);
      const last = t.units[t.units.length - 1];
      startSession("unit", shuffle(t.words), { index: last.index, section: last.section, label: "全範囲", test: t });
      return;
    }
    const b = e.target.closest("[data-unit]");
    if (!b || session) return;
    const u = UNITS[+b.dataset.unit];
    startSession("unit", shuffle(u.words), u);
  }

  function pausedCardHtml(p) {
    const correct = p.results.filter((r) => r.ok).length;
    const d = p.at ? new Date(p.at) : null;
    const when = d ? `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}` : "";
    return `
      <div class="card resume-card">
        <b>⏸ 途中のテストがあります</b>
        <p><b>${esc(titleOf(p))}</b><br>
          ${p.i} / ${p.items.length} 問まで解答（正解 ${correct}）・${STYLE_LABEL[p.style]}${when ? `・${when} にやめました` : ""}</p>
        <button class="btn block" id="resumeBtn">▶ 途中から続ける（${p.i + 1}問目から）</button>
        <p class="muted resume-note">別のテストを解きはじめると、この続きは新しいテストに置きかわります。</p>
        <button class="link-btn" id="dropPaused">この続きを消す</button>
      </div>`;
  }

  // ===== 毎週の英単語テスト =====
  const WEEKLY_SIZE = 20;  // 1回のテストの問題数（「全問」も選べる）
  let weekPick = null;     // ホームで別の週を選んだとき
  // 今日が入っている週。なければ次の週、それもなければ最後の週
  function currentWeekIndex() {
    const t = today();
    let i = WEEKLY.findIndex((wk) => t >= wk.startDay && t < wk.startDay + 7);
    if (i < 0) i = WEEKLY.findIndex((wk) => wk.startDay > t);
    if (i < 0) i = WEEKLY.length - 1;
    return i;
  }
  function weekRange(wk) {
    const md = (n) => { const d = new Date(n * 86400000); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };
    return `${md(wk.startDay)}〜${md(wk.startDay + 6)}`;
  }
  function weekTitle(wk) { return `${wk.label}（${wk.round === 2 ? "2回目" : "1回目"}）`; }

  function weeklyCardHtml() {
    if (!WEEKLY.length) return "";
    const cur = currentWeekIndex();
    const idx = weekPick != null && WEEKLY[weekPick] ? weekPick : cur;
    const wk = WEEKLY[idx];
    const t = today();
    const when = idx === cur && t >= wk.startDay && t < wk.startDay + 7 ? "今週" : wk.startDay > t ? "これからの週" : "前の週";
    const rec = (state.weekly || {})[wk.label];
    const n = wk.words.length;
    const small = Math.min(WEEKLY_SIZE, n);
    return `
      <div class="section-title">毎週の英単語テスト</div>
      <div class="card weekly-card">
        <div class="wk-head"><span class="q-tag">${when}</span> <b>${esc(weekTitle(wk))}</b> <span class="muted">${weekRange(wk)}</span></div>
        <p class="wk-range">Vocabulary Test No.${noRanges(wk.testObjs.map((x) => x.no))}（${n}語）</p>
        ${wk.missing.length ? `<p class="muted wk-note">No.${noRanges(wk.missing)} は教材のページ範囲で単語番号がないため、ここには入っていません。</p>` : ""}
        <p class="muted wk-note">前半は英語 → 意味、後半は意味 → 英語（入力で答えるときは頭文字ヒントつき）です。答え方はいまの設定（${STYLE_LABEL[curStyle()]}）です。</p>
        ${rec ? `<p class="wk-rec">前回 <b>${rec.last.score} / ${rec.last.total}</b>（${esc(rec.last.date)}）${rec.best ? `・ベスト ${rec.best.score} / ${rec.best.total}` : ""}</p>` : ""}
        ${n ? `<button class="btn block" data-weekly-start="${idx}" data-count="${small}">${small}問のテストをはじめる</button>
        ${n > small ? `<button class="btn block ghost" data-weekly-start="${idx}" data-count="${n}">全${n}問でテストする</button>` : ""}`
        : `<p class="muted">この週は出題できる単語がありません。</p>`}
        <details class="wk-list">
          <summary>ほかの週を選ぶ</summary>
          <div class="wk-weeks">
            ${WEEKLY.map((x, i) => {
              const r = (state.weekly || {})[x.label];
              return `<button class="wk-week ${i === idx ? "on" : ""}" data-week-pick="${i}">
                <span><b>${esc(weekTitle(x))}</b>${i === cur ? ` <span class="badge warn">今週</span>` : ""}<small>No.${noRanges(x.tests)}</small></span>
                <span class="badge ${r ? "ok" : ""}">${r ? `${r.best.score}/${r.best.total}` : "未受験"}</span>
              </button>`;
            }).join("")}
          </div>
        </details>
      </div>`;
  }

  // 各テスト番号から均等に選び、前半を英語→意味、後半を意味→英語にする
  function startWeekly(wk, count) {
    const pools = wk.testObjs.map((t) => shuffle(t.words));
    const picked = [];
    const want = Math.min(count, wk.words.length);
    while (picked.length < want) {
      let added = false;
      for (const p of shuffle(pools)) {
        if (picked.length >= want) break;
        if (p.length) { picked.push(p.pop()); added = true; }
      }
      if (!added) break;
    }
    const words = shuffle(picked);
    const half = Math.ceil(words.length / 2);
    const items = words.map((w, i) => ({ w, dir: i < half ? "en2ja" : "ja2en" }));
    startItems("weekly", items, { week: wk });
  }

  // 前回開いていたレベル。なければ、まだマスターしていない語がある最初のレベル
  function openSectionKey() {
    const saved = state.settings.openSection;
    if (saved && SECTIONS.some((s) => s.key === saved)) return saved;
    const sec = SECTIONS.find((s) => s.units.some((u) => u.words.some((w) => prog(w.id).status !== "mastered")));
    return (sec || SECTIONS[0]).key;
  }

  function unitsHtml(sec) {
    return `<div class="units">${sec.units.map((u, i) => {
      const ps = u.words.map((w) => prog(w.id));
      const m = ps.filter((p) => p.status === "mastered").length;
      const l = ps.filter((p) => p.status === "learning").length;
      const touched = ps.some((p) => p.status !== "new");
      const done = m === u.words.length;
      const badge = done ? `<span class="badge ok">マスター</span>`
        : touched ? `<span class="badge ${l ? "warn" : ""}">${m}/${u.words.length}${l ? ` ・復習${l}` : ""}</span>`
        : `<span class="badge">未学習</span>`;
      return `
        <button class="unit ${done ? "done" : ""}" data-unit="${u.index}">
          <span class="num">${u.test ? u.test.no : i + 1}</span>
          <span class="info"><b>${u.test ? `Vocabulary Test No.${u.test.no}` : esc(u.label)}</b><small>${u.test ? `単語番号 ${u.test.from}〜${u.test.to}（${u.words.length}問）` : `${u.words.length}問`}・${u.words.slice(0, 3).map((w) => esc(w.word)).join(", ")} …</small></span>
          ${badge}
        </button>`;
    }).join("")}</div>`;
  }

  // ===== 画面: 出題 =====
  let session = null;

  function startSession(kind, words, unit = null, dir = curDir(), style = curStyle()) {
    startItems(kind, words.map((w) => ({ w, dir })), unit, dir, style);
  }
  // items: [{ w: 単語, dir: "en2ja" | "ja2en" }]（毎週のテストは1回の中で方向がまざる）
  function startItems(kind, items, unit = null, dir = curDir(), style = curStyle()) {
    if (!items.length) return;
    session = { kind, unit, dir, style, i: 0, results: [], items };
    renderQuestion();
  }

  function sessionTitle() { return titleOf(session); }
  function titleOf(s) {
    if (s.kind === "review") return `今日の復習（${DIR_LABEL[s.dir]}）`;
    if (s.kind === "practice") return "間違えた問題の練習";
    if (s.kind === "weekly") return `${s.unit.week.label}の英単語テスト`;
    const u = s.unit;
    return u.test ? `Vocabulary Test No.${u.test.no}` : `${u.section.title} ${u.label}`;
  }

  function renderQuestion() {
    const s = session;
    const { w, dir } = s.items[s.i];
    s.answer = null;
    $title.textContent = sessionTitle();
    $back.hidden = false;
    const en2ja = dir === "en2ja";
    const choice = s.style === "choice";
    const tag = (s.kind === "weekly" ? `<span class="q-tag review">週テスト</span> <span class="q-tag">${en2ja ? "英語 → 意味" : "意味 → 英語"}</span>`
      : s.kind === "review" ? `<span class="q-tag review">復習</span>`
      : s.kind === "practice" ? `<span class="q-tag">練習</span>` : `<span class="q-tag">${en2ja ? "英語 → 意味" : "意味 → 英語"}</span>`)
      + (choice ? ` <span class="q-tag">4択</span>` : "");
    if (choice) s.choices = makeChoices(w, dir);

    $app.innerHTML = `
      <div class="progress-row">
        <span>${s.i + 1} / ${s.items.length}</span>
        <div class="bar"><div style="width:${(s.i / s.items.length) * 100}%"></div></div>
      </div>
      <div class="card q-card">
        ${tag}
        ${en2ja
          ? `<div class="q-word">${esc(w.word)} ${canSpeak ? `<button class="speak" data-speak="${esc(w.word)}" aria-label="発音">🔊</button>` : ""}</div>`
          : `<div class="q-word ja">${esc(w.meaning)}</div>`}
        ${w.pos ? `<div class="q-pos"><span class="pos">${esc(w.pos)}</span></div>` : ""}
        <div class="q-prompt">${choice ? (en2ja ? "正しい意味を選んでください" : "正しい英語を選んでください")
          : en2ja ? "意味を日本語で入力してください" : "英語を入力してください"}</div>
      </div>
      ${choice ? `
      <div class="choices ${en2ja ? "ja" : "en"}" id="choices">
        ${s.choices.map((c, i) => `<button class="choice" data-choice="${i}"><span class="key">${i + 1}</span><span class="txt">${esc(c.text)}</span></button>`).join("")}
      </div>` : `
      <form class="answer-box" id="answerForm" autocomplete="off">
        <input id="answer" type="text" enterkeyhint="done"
          ${en2ja ? 'lang="ja" placeholder="意味"' : 'lang="en" placeholder="English" autocapitalize="off" autocorrect="off" spellcheck="false" inputmode="latin"'}>
        <button class="btn" type="submit">答える</button>
      </form>`}
      <div class="sub-actions">
        <button class="link-btn" id="dontKnow">わからない</button>
        ${en2ja || choice || s.kind === "weekly" ? "" : `<button class="link-btn" id="hintBtn">ヒント</button>`}
      </div>
      <div id="hint">${s.kind === "weekly" && !en2ja && !choice ? hintHtml(w) : ""}</div>
      <div id="feedback"></div>
      ${s.kind !== "practice" ? `<div class="pause-wrap"><button class="btn plain small" id="pauseBtn">⏸ 途中でやめる（あとで続きから）</button></div>` : ""}`;

    $app.querySelector("#dontKnow").onclick = () => answer("");
    const pb = $app.querySelector("#pauseBtn");
    if (pb) pb.onclick = () => pauseSession();
    if (choice) {
      $app.querySelectorAll("[data-choice]").forEach((b) => b.onclick = () => answerChoice(+b.dataset.choice));
      return;
    }
    const input = $app.querySelector("#answer");
    input.focus();
    $app.querySelector("#answerForm").onsubmit = (e) => {
      e.preventDefault();
      if (!input.value.trim()) { input.focus(); return; }
      answer(input.value);
    };
    const hintBtn = $app.querySelector("#hintBtn");
    if (hintBtn) hintBtn.onclick = () => { $app.querySelector("#hint").innerHTML = hintHtml(w); };
  }
  // 頭文字ヒント（例: c＿＿＿＿＿ ＿＿）
  function hintHtml(w) {
    const first = splitVariants(w.word)[0];
    return `<div class="hint">${esc(first.replace(/[a-zA-Z]/g, (c, i) => (i === 0 || first[i - 1] === " ") ? c : "＿"))}</div>`;
  }

  function answer(typed) {
    const s = session;
    if (s.answer) return;
    const { w, dir } = s.items[s.i];
    if (s.style === "choice") { answerChoice(-1); return; }
    const r = typed === "" ? 0 : dir === "en2ja" ? checkJa(typed, w) : checkEn(typed, w);
    const ok = r > 0;
    s.answer = { typed, ok, close: r === 2, overridden: false };

    const input = $app.querySelector("#answer");
    input.disabled = true;
    input.classList.add(ok ? "ok" : "ng");
    $app.querySelectorAll("#answerForm button, .sub-actions button").forEach((b) => b.disabled = true);
    renderFeedback();
  }

  // 4択：idx は押した選択肢の番号（-1 は「わからない」）
  function answerChoice(idx) {
    const s = session;
    if (!s || s.answer) return;
    const picked = s.choices[idx];
    const ok = !!(picked && picked.correct);
    s.answer = { typed: picked ? picked.text : "", ok, close: false, overridden: false, lucky: false };
    $app.querySelectorAll("[data-choice]").forEach((b, i) => {
      b.disabled = true;
      if (s.choices[i].correct) b.classList.add("ok");
      else if (i === idx) b.classList.add("ng");
    });
    $app.querySelectorAll(".sub-actions button").forEach((b) => b.disabled = true);
    renderFeedback();
  }

  // 4択はキーボードの 1〜4 でも選べる（パソコン用）
  document.addEventListener("keydown", (e) => {
    if (!session || session.style !== "choice" || session.answer || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!$app.querySelector("#choices")) return;
    const n = "1234".indexOf(e.key);
    if (n >= 0 && n < session.choices.length) { e.preventDefault(); answerChoice(n); }
  });

  function renderFeedback() {
    const s = session;
    const { w, dir } = s.items[s.i];
    const { typed, ok, close, overridden, lucky } = s.answer;
    const before = prog(w.id, dir);
    const after = nextProgress(w.id, ok, s.kind, dir);
    const last = s.i === s.items.length - 1;

    const box = $app.querySelector("#feedback");
    box.innerHTML = `
      <div class="card feedback ${ok ? "ok" : "ng"}">
        <div class="verdict">${ok ? "⭕ 正解！" : lucky ? "🎲 まぐれ当たり" : "❌ 不正解"}</div>
        ${lucky ? `<div class="yours">正解を選びましたが、わかっていなかった単語として記録します。</div>` : ""}
        ${typed && !ok && !lucky ? `<div class="yours">あなたの答え: <s>${esc(typed)}</s></div>` : ""}
        ${overridden ? `<div class="yours">（正解にしました）</div>` : ""}
        ${ok && close && !overridden ? `<div class="yours">あなたの答え「${esc(typed)}」は意味が近いので正解にしました。</div>` : ""}
        ${entryHtml(w)}
        <div class="note">${describe(before, after, ok, s.kind)}</div>
        ${!ok && typed && s.style !== "choice" ? `<button class="link-btn override" id="override">合っていたので正解にする</button>` : ""}
      </div>
      <div class="next-wrap">
        ${s.style === "choice" && ok ? `<button class="btn block lucky" id="luckyBtn">🎲 まぐれだった（わかってなかった）</button>` : ""}
        ${lucky ? `<button class="btn block plain" id="unluckyBtn">取り消す（ちゃんとわかっていた）</button>` : ""}
        <button class="btn block" id="nextBtn">${last ? "結果を見る" : "次へ"}</button>
      </div>`;

    const ov = box.querySelector("#override");
    if (ov) ov.onclick = () => {
      s.answer.ok = true; s.answer.overridden = true;
      const input = $app.querySelector("#answer");
      input.classList.remove("ng"); input.classList.add("ok");
      renderFeedback();
    };
    // 4択で当てずっぽうに当たったときは「わかっていない」扱いにできる（取り消しもできる）
    const lk = box.querySelector("#luckyBtn");
    if (lk) lk.onclick = () => { s.answer.ok = false; s.answer.lucky = true; renderFeedback(); };
    const ul = box.querySelector("#unluckyBtn");
    if (ul) ul.onclick = () => { s.answer.ok = true; s.answer.lucky = false; renderFeedback(); };
    const next = box.querySelector("#nextBtn");
    next.onclick = commitAndNext;
    next.focus({ preventScroll: true });
    box.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // いまの答えを記録して次の問題へ進める（画面は変えない）
  function commitAnswer() {
    const s = session;
    const { w, dir } = s.items[s.i];
    const { ok, typed, lucky } = s.answer;
    const after = nextProgress(w.id, ok, s.kind, dir);
    if (s.kind !== "practice") setProg(dir, w.id, after);
    s.results.push({ w, dir, ok, typed, after, lucky: !!lucky });
    s.answer = null;
    s.i++;
  }
  function commitAndNext() {
    const s = session;
    commitAnswer();
    if (s.i < s.items.length) {
      // 1問答えるごとに続きを保存（ブラウザを閉じても続きから再開できる）。新しいテストを解きはじめると古い続きは置きかわる
      savePaused();
      renderQuestion(); window.scrollTo(0, 0);
    } else {
      if (s.kind !== "practice") clearPaused();
      renderResult();
    }
  }

  // ===== 画面: 結果 =====
  function renderResult() {
    const s = session;
    const correct = s.results.filter((r) => r.ok).length;
    const wrongItems = s.results.filter((r) => !r.ok).map((r) => ({ w: r.w, dir: r.dir }));
    const wrong = wrongItems.map((x) => x.w);
    let weeklyNote = "";
    if (s.kind === "weekly" && !s.saved) {
      // 毎週のテストの点数を記録（このブラウザの中だけ）
      const wk = s.unit.week;
      const d = new Date();
      const rec = { score: correct, total: s.results.length, date: `${d.getMonth() + 1}/${d.getDate()}` };
      const old = (state.weekly || {})[wk.label];
      const rate = (x) => x.score / x.total;
      const best = !old || !old.best || rate(rec) > rate(old.best) || (rate(rec) === rate(old.best) && rec.total >= old.best.total) ? rec : old.best;
      state.weekly = { ...(state.weekly || {}), [wk.label]: { last: rec, best } };
      save();
      s.saved = true;
      weeklyNote = old ? `前回は ${old.last.score} / ${old.last.total} でした。` : "";
    }
    const nextUnit = s.kind === "unit" ? UNITS[s.unit.index + 1] || null : null;
    const remainingDue = dueWords(s.dir).length;

    $title.textContent = sessionTitle() + " 結果";
    $app.innerHTML = `
      <div class="card score">
        <div class="big">${correct}<small> / ${s.results.length}</small></div>
        <p>${correct === s.results.length ? "全問正解！すばらしい！" : `間違えた ${wrong.length} 語は${s.kind === "practice" ? "復習予定に入っています" : "明日の復習に出ます"}。`}</p>
        ${s.kind === "weekly" ? `<p class="muted">${esc(weeklyNote)}点数はホームの「毎週の英単語テスト」に残ります。</p>` : ""}
      </div>
      <div class="card">
        <ul class="list">
          ${s.results.map((r) => `
            <li>
              <span class="mark ${r.ok ? "ok" : "ng"}">${r.ok ? "○" : "×"}</span>
              <div class="body"><div class="w">${esc(r.w.word)} <span class="pos">${esc(r.w.pos || "")}</span>${s.kind === "weekly" ? ` <small class="muted">${r.dir === "en2ja" ? "英→日" : "日→英"}</small>` : ""}</div><div class="m">${esc(r.w.meaning)}</div>${r.lucky ? `<div class="m">🎲 まぐれ当たり</div>` : !r.ok && r.typed ? `<div class="m">あなたの答え: <s>${esc(r.typed)}</s></div>` : ""}</div>
              ${s.kind === "practice" ? "" : r.after.status === "mastered"
                ? `<span class="when ok">マスター</span>`
                : r.after.due ? `<span class="when">${fmtDay(r.after.due).replace(/ \(.*\)/, "")}</span>` : ""}
            </li>`).join("")}
        </ul>
      </div>
      ${wrong.length ? `<button class="btn block ghost" id="practice">間違えた問題をもう一度練習する</button>` : ""}
      ${s.kind !== "review" && remainingDue ? `<button class="btn block warn" id="toReview">今日の復習へ（${remainingDue}問）</button>` : ""}
      ${nextUnit ? `<button class="btn block" id="nextUnit">次へ進む（${nextUnit.test ? `Vocabulary Test No.${nextUnit.test.no}` : `${esc(nextUnit.section.title)} ${esc(nextUnit.label)}`}）</button>` : ""}
      <button class="btn block plain" id="home">ホームへ戻る</button>`;

    const q = (id) => $app.querySelector(id);
    if (q("#practice")) q("#practice").onclick = () => startItems("practice", shuffle(wrongItems), null, s.dir, s.style);
    if (q("#toReview")) q("#toReview").onclick = () => startSession("review", shuffle(dueWords(s.dir)), null, s.dir, s.style);
    if (q("#nextUnit")) q("#nextUnit").onclick = () => startSession("unit", shuffle(nextUnit.words), nextUnit, s.dir, s.style);
    q("#home").onclick = renderHome;
    window.scrollTo(0, 0);
  }

  // ===== 画面: 設定・使い方 =====
  function renderSettings() {
    session = null;
    $title.textContent = "使い方・設定";
    $back.hidden = false;
    $app.innerHTML = `
      <div class="card help">
        <b>復習のしくみ</b>
        <ol>
          <li>学校の単語テスト（Vocabulary Test No.）1回分ずつ解きます。テスト番号がない熟語などは${UNIT_SIZE}問ずつです。</li>
          <li>最初に正解した単語は、その場で <b>マスター</b> になります。</li>
          <li>間違えた単語は <b>翌日 → 3日後 → 1週間後</b> に「今日の復習」に出ます。</li>
          <li>3回の復習をすべて正解すると <b>マスター</b> です。</li>
          <li>復習で間違えたら、また翌日からやり直しになります。</li>
        </ol>
        <p class="muted">「毎週の英単語テスト」は、塾の学習記録シートの予定週に合わせて、その週の Vocabulary Test の範囲から出題します（前半は英語 → 意味、後半は意味 → 英語）。結果は単元で解いたときと同じように記録され、間違えた単語は翌日の復習に出ます。週の範囲は 2026年12月14日時点のシートの内容です。</p>
        <p class="muted">日本語で答える問題は、言い方が違って不正解になったときに「合っていたので正解にする」を押せます。</p>
        <p class="muted">ホームの「4択で答える」を選ぶと、入力のかわりに4つの選択肢から答えを選べます（パソコンでは 1〜4 キーでも選べます）。記録は入力で答えたときと同じです。当てずっぽうで正解したときは「🎲 まぐれだった」を押すと、不正解と同じように記録され、翌日の復習に出ます。</p>
        <p class="muted">テストの途中で「⏸ 途中でやめる」を押すと、ホームに「途中から続ける」ボタンが出て、次に解く問題から再開できます（答えた分はその場で記録されています）。左上の ‹ で戻ったときやブラウザを閉じたときも、1問以上答えていれば続きが残ります。続きはこのブラウザの中だけに保存され、残るのは1つだけです。</p>
      </div>

      <div class="card help">
        <b>学習記録の保存場所</b>
        <p class="muted" id="syncNote">${esc(syncNote || "記録はこのブラウザの中に保存されています。")}</p>
        <b>学習記録のバックアップ</b>
        <p class="muted">別のブラウザに記録を移すときは、下の文字をコピーして、移した先の「読み込む」に貼り付けてください。</p>
        <textarea id="backup" readonly>${esc(JSON.stringify(state))}</textarea>
        <button class="btn block ghost" id="copy">コピーする</button>
        <textarea id="restore" placeholder="ここにバックアップを貼り付け"></textarea>
        <button class="btn block ghost" id="load">読み込む</button>
        <p class="muted msg" id="backupMsg" role="status"></p>
      </div>

      <div class="card help">
        <b>記録のリセット</b>
        <p class="muted">すべての単語を未学習に戻します（両方の方向）。元には戻せません。</p>
        <button class="btn block plain danger" id="reset">学習記録をすべて消す</button>
        <p class="muted msg" id="resetMsg" role="status"></p>
      </div>`;

    const bmsg = $app.querySelector("#backupMsg");
    $app.querySelector("#copy").onclick = async () => {
      const t = $app.querySelector("#backup");
      try { await navigator.clipboard.writeText(t.value); bmsg.textContent = "コピーしました。"; }
      catch (e) { t.focus(); t.select(); bmsg.textContent = "文字を選択しました。長押しまたは Ctrl+C でコピーしてください。"; }
    };
    // 確認ダイアログは使えないので、同じボタンを2回押すと実行する
    let loadArmed = false, resetArmed = false;
    $app.querySelector("#load").onclick = (ev) => {
      let b;
      try { b = JSON.parse($app.querySelector("#restore").value); } catch (e) { b = null; }
      if (!b || typeof b.progress !== "object") { bmsg.textContent = "バックアップの形式が正しくありません。コピーした文字をそのまま貼り付けてください。"; return; }
      if (!loadArmed) { loadArmed = true; ev.target.textContent = "もう一度押すと今の記録を上書きします"; return; }
      state = migrate(b); save(); cloud.markAll(); renderHome();
    };
    $app.querySelector("#reset").onclick = (ev) => {
      if (!resetArmed) { resetArmed = true; ev.target.textContent = "もう一度押すとすべて消えます"; $app.querySelector("#resetMsg").textContent = "やめるときはホームに戻ってください。"; return; }
      state = { ...blankState(), settings: state.settings }; save(); cloud.markAll(); renderHome();
    };
    window.scrollTo(0, 0);
  }

  // ===== ナビゲーション =====
  // 途中でやめても、答えた分はすでに記録されている。出題中に戻ったときは続きも保存する
  $back.onclick = () => {
    if (inQuestion()) pauseSession();
    else renderHome();
  };
  document.getElementById("menuBtn").onclick = () => { if (inQuestion()) pauseSession(renderSettings); else renderSettings(); };

  if (!WORDS.length) {
    $app.innerHTML = `<div class="card">単語データがありません。data/words.js を確認してください。</div>`;
  } else {
    renderHome();
    initCloud();
  }
})();
