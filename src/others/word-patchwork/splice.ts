/**
 * 継ぎはぎ（はしょれメロス風）。
 *
 * 原文を頭から読み進めながら、短い語句を拾っては先へ飛ばし、
 * 文法的につながる所（「〜から」→名詞、「〜の」→名詞、「気｜が」→「が沈む」など）でだけ (中略) で継ぐ。
 * 継ぎ目はふつう文節の切れ目で、ときどき文節の中の「名詞｜助詞」の間にもなる。
 * 出力の文は必ず原文の文末（。！？や改行）で終わる。
 */
import { OMIT_MARK } from "./render";
import { PieceKind, Token, classifyPinned, countChars, splitPieces } from "./units";

/** トークン位置の半開区間 [start, end) */
export type Span = { start: number; end: number };

/**
 * 継ぎ目の左側（ここで切ったときに、後ろに何が来られるか）
 * - start: 文が終わった（次は新しい文）
 * - renyou: 用言にかかる形（「〜から」「〜は」「〜て、」「ずんずん」）
 * - rentai: 体言にかかる形（「〜の」「長い」「湧き出る」）
 * - noun: 文節の途中の名詞で切った（次は助詞「が沈む」）
 */
export type LeftState = "start" | "renyou" | "rentai" | "noun";

/** 継ぎ目の右側（ここから拾い始めたときの頭の種類） */
export type Landing = "noun" | "rentai" | "pred" | "adv" | "conj" | "open" | "close" | "particle";

const JOINS: Record<LeftState, Landing[]> = {
  start: ["noun", "rentai", "pred", "adv", "conj", "open", "close"],
  renyou: ["noun", "rentai", "pred", "adv"],
  rentai: ["noun"],
  noun: ["particle"],
};

const canJoin = (left: LeftState, landing: Landing) => JOINS[left].includes(landing);

/** (中略) の文字数 */
export const MARK_CHARS = countChars(OMIT_MARK);

export type SpliceDoc = {
  tokens: Token[];
  n: number;
  /** トークン → classifyPinned の結果 */
  pinned: (PieceKind | null)[];
  /** トークンが改行を含む空白か */
  newline: Uint8Array;
  /** prefix[i] = tokens[0..i) の空白を除く文字数 */
  prefix: number[];
  /** 位置 i（tokens[i-1] と tokens[i] の間）で切れるか。長さ n+1 */
  cut: Uint8Array;
  /** 位置 i で終えたときの左側の状態。null は終えられない */
  left: (LeftState | null)[];
  /** left が「裸の名詞」による renyou か */
  bare: Uint8Array;
  /** 位置 i から始めたときの頭の種類。null は始められない */
  landing: (Landing | null)[];
  /** 位置 i で開いている一番内側の括弧（開き括弧のトークン位置。-1 は括弧の外） */
  ctx: Int32Array;
  /** 開き括弧のトークン位置 → 対応する閉じ括弧の位置（なければ -1） */
  closeOf: Int32Array;
  /** 位置 i より後ろの最初の切れ目（i = n なら n） */
  nextCut: Int32Array;
  /** 文節の切れ目以外の切れ目の種類 */
  intra: ("aux" | "noun" | null)[];
  /** トークン → 文番号 */
  sentence: Int32Array;
  /** 位置 i から始めた文の終わり（括弧の外の文が続くならその終わり）。長さ n+1 */
  closeAt: Int32Array;
  /** 文番号 → 文の始まりの位置 */
  sentStart: number[];
  /** 文番号 → 文の終わりの位置（文末記号の後ろ） */
  sentEnd: number[];
  /** 文番号 → 最後の文節の開始位置（-1 は文節なし） */
  finalStart: number[];
  /** 文番号 → 最後から 2 番目の文節の開始位置（文節が 1 つなら finalStart） */
  penultStart: number[];
  /** 空白を除く全文字数 */
  totalChars: number;
};

const isNoun = (t: Token) =>
  (t.pos === "名詞" && t.pos_detail_1 !== "非自立" && t.pos_detail_1 !== "接尾") || t.pos === "接頭詞";

/** 節を閉じる語（ここで格の重複チェックをリセットする） */
const isPredicate = (t: Token) =>
  ((t.pos === "動詞" || t.pos === "形容詞") && t.pos_detail_1 === "自立") ||
  (t.pos === "助動詞" && (t.basic_form === "だ" || t.basic_form === "です") && t.conjugated_form === "基本形");

/** 1 つの節に 2 回出てはいけない格（「下人は (中略) 老婆は」を避ける） */
const caseOf = (t: Token): string | null => {
  if (t.pos !== "助詞") return null;
  const s = t.surface_form;
  if (t.pos_detail_1 === "格助詞" && (s === "が" || s === "を")) return s;
  if (t.pos_detail_1 === "係助詞" && s === "は") return s;
  return null;
};

/** 名詞と、その後ろの助詞・「だ」の間で切れるか（「ような気｜がした」も切る。「の｜だ」は切らない） */
const nounCut = (prev: Token, t: Token) =>
  prev.pos === "名詞" &&
  prev.surface_form !== "の" &&
  prev.surface_form !== "ん" &&
  ((t.pos === "助詞" &&
    (t.pos_detail_1 === "格助詞" || t.pos_detail_1 === "係助詞" || t.pos_detail_1 === "副助詞") &&
    t.surface_form !== "の") ||
    (t.pos === "助動詞" && t.basic_form === "だ" && t.surface_form !== "な"));

/** 語で終わるときの左側の状態。名詞で終わるとき（renyou）は「裸の名詞」 */
function wordState(l: Token, next: Token | undefined): LeftState | null {
  const cf = l.conjugated_form;
  switch (l.pos) {
    case "助詞":
      switch (l.pos_detail_1) {
        case "格助詞":
        case "係助詞":
        case "副助詞":
        case "接続助詞":
        case "副詞化":
          return "renyou";
        case "連体化":
        case "並立助詞":
          return "rentai";
        default:
          return null;
      }
    case "連体詞":
      return "rentai";
    case "副詞":
    case "接続詞":
      return "renyou";
    case "動詞":
    case "形容詞":
    case "助動詞":
      if (cf.startsWith("連用")) return "renyou";
      if (cf.startsWith("体言接続")) return "rentai";
      if (cf === "基本形" && next && isNoun(next)) return "rentai";
      return null;
    case "名詞":
      return l.pos_detail_1 === "非自立" ? null : "renyou";
    default:
      return null;
  }
}

/**
 * 前に補語がないと意味をなさない用言。ここから拾い始めない
 * （「メロスは (中略) なった。」「(中略) なく聞いていた」「門へ (中略) しながら」）
 */
const NEEDS_COMPLEMENT = new Set([
  "する", "なる", "ある", "ない", "無い", "いる", "居る", "おる", "できる", "出来る", "いう",
]);

function landingOf(t: Token, kind: PieceKind | null): Landing | null {
  switch (kind) {
    case "open":
      return "open";
    case "close":
      return "close";
    case "end":
    case "space":
      return null;
  }
  if (isNoun(t)) return "noun";
  switch (t.pos) {
    case "連体詞":
      return "rentai";
    case "動詞":
    case "形容詞":
      return t.pos_detail_1 === "自立" && !NEEDS_COMPLEMENT.has(t.basic_form) ? "pred" : null;
    case "副詞":
      return "adv";
    case "接続詞":
    case "感動詞":
      return "conj";
    default:
      return null;
  }
}

export function prepare(tokens: Token[]): SpliceDoc {
  const n = tokens.length;
  const pinned = tokens.map(classifyPinned);
  const newline = new Uint8Array(n);
  for (let i = 0; i < n; i++) newline[i] = pinned[i] === "space" && /[\r\n]/.test(tokens[i].surface_form) ? 1 : 0;
  const pieces = splitPieces(tokens, pinned);

  const prefix = new Array<number>(n + 1);
  prefix[0] = 0;
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + countChars(tokens[i].surface_form);

  const cut = new Uint8Array(n + 1);
  const intra: ("aux" | "noun" | null)[] = new Array(n + 1).fill(null);
  cut[n] = 1;
  for (const p of pieces) {
    cut[p.start] = 1;
    if (p.kind !== "word") continue;
    for (let i = p.start + 1; i < p.end; i++) {
      const prev = tokens[i - 1];
      const t = tokens[i];
      if (
        prev.pos === "助詞" &&
        prev.pos_detail_1 === "接続助詞" &&
        (prev.surface_form === "て" || prev.surface_form === "で") &&
        t.pos === "動詞" &&
        t.pos_detail_1 === "非自立"
      ) {
        cut[i] = 1;
        intra[i] = "aux"; // 「湧き出て｜いる」
      } else if (nounCut(prev, t)) {
        cut[i] = 1;
        intra[i] = "noun"; // 「気｜がした」
      }
    }
  }

  // 括弧
  const ctx = new Int32Array(n + 1);
  const closeOf = new Int32Array(n).fill(-1);
  {
    const stack: number[] = [];
    for (let i = 0; i < n; i++) {
      ctx[i] = stack.length > 0 ? stack[stack.length - 1] : -1;
      if (pinned[i] === "open") stack.push(i);
      else if (pinned[i] === "close" && stack.length > 0) closeOf[stack.pop()!] = i;
      else if (newline[i]) stack.length = 0; // 閉じていない括弧が後ろを全部飲み込まないように
    }
    ctx[n] = stack.length > 0 ? stack[stack.length - 1] : -1;
  }

  // 文: 括弧に入ると新しい文、出ると外側の文に戻る。開き・閉じ括弧は外側の文に属する
  const sentence = new Int32Array(n);
  const sentStart: number[] = [];
  const sentEnd: number[] = [];
  const finalStart: number[] = [];
  const penultStart: number[] = [];
  {
    const newSentence = () => {
      sentEnd.push(0);
      finalStart.push(-1);
      penultStart.push(-1);
      return sentStart.push(-1) - 1;
    };
    const hasWord = (s: number) => finalStart[s] >= 0;
    let cur = newSentence();
    const stack: number[] = [];
    let lastEnded = -1;
    for (const p of pieces) {
      let sid = cur;
      switch (p.kind) {
        case "word":
          lastEnded = -1;
          penultStart[cur] = hasWord(cur) ? finalStart[cur] : p.start;
          finalStart[cur] = p.start;
          break;
        case "end":
          if (hasWord(cur)) {
            lastEnded = cur;
            cur = newSentence();
          } else if (lastEnded >= 0) {
            sid = lastEnded; // 「！？」の後ろの句点
          }
          break;
        case "open":
          stack.push(cur);
          cur = newSentence();
          lastEnded = -1;
          break;
        case "close":
          if (stack.length > 0) cur = stack.pop()!;
          sid = cur;
          lastEnded = -1;
          break;
        case "space":
          if (newline[p.start]) {
            stack.length = 0;
            if (hasWord(cur)) cur = newSentence();
            sid = cur;
            lastEnded = -1;
          }
          break;
      }
      for (let i = p.start; i < p.end; i++) sentence[i] = sid;
      if (sentStart[sid] < 0) sentStart[sid] = p.start;
      sentEnd[sid] = Math.max(sentEnd[sid], p.end);
    }
  }

  // 継ぎ目の左右
  const left: (LeftState | null)[] = new Array(n + 1).fill(null);
  const bare = new Uint8Array(n + 1);
  const landing: (Landing | null)[] = new Array(n + 1).fill(null);
  /** 切れ目 b で終えたときの左側の状態 */
  const leftAt = (b: number): LeftState | null => {
    const kl = pinned[b - 1];
    const kn = b < n ? pinned[b] : null;
    if (kl === "open") return null;
    if (b === n || newline[b]) return "start";
    if (kl === "space") {
      let j = b - 1;
      while (j > 0 && pinned[j - 1] === "space") j--;
      return j === 0 || pinned[j - 1] === "end" ? "start" : null;
    }
    if (kl === "end") return kn === "end" || kn === "close" ? null : "start";
    if (kl === "close") {
      let j = b - 1;
      while (j >= 0 && pinned[j] === "close") j--;
      return j >= 0 && pinned[j] === "end" && (kn === "open" || kn === "space") ? "start" : null;
    }
    if (intra[b] === "noun") return "noun";
    const l = tokens[b - 1];
    if (l.pos !== "記号") return wordState(l, tokens[b]);
    // 読点は透過（「〜て、」「下人は、」）
    const comma = l.surface_form === "、" || l.surface_form === "，";
    return comma && b >= 2 && pinned[b - 2] === null ? wordState(tokens[b - 2], tokens[b]) : null;
  };
  left[0] = "start";
  for (let b = 1; b <= n; b++) {
    if (!cut[b]) continue;
    left[b] = leftAt(b);
    if (left[b] === "renyou") {
      // 名詞（読点の前の名詞を含む）で終わる renyou が「裸の名詞」
      const w = tokens[b - 1].pos === "記号" ? tokens[b - 2] : tokens[b - 1];
      bare[b] = w.pos === "名詞" ? 1 : 0;
    }
  }
  for (let b = 0; b < n; b++) {
    if (!cut[b]) continue;
    if (intra[b] === "noun") landing[b] = "particle";
    else if (intra[b] === null) landing[b] = landingOf(tokens[b], pinned[b]);
  }

  // 位置 i から文の終わりまで: 閉じ括弧・文末・空白は 1 つずつ、語句はその文の終わりまで進む
  const closeAt = new Int32Array(n + 1);
  closeAt[n] = n;
  for (let i = n - 1; i >= 0; i--) {
    const k = pinned[i];
    if (left[i] === "start") closeAt[i] = i;
    else if (k === "close" || k === "end" || k === "space") closeAt[i] = closeAt[i + 1];
    else closeAt[i] = closeAt[Math.max(i + 1, sentEnd[sentence[i]])];
  }

  const nextCut = new Int32Array(n + 1);
  nextCut[n] = n;
  {
    let nc = n;
    for (let i = n - 1; i >= 0; i--) {
      nextCut[i] = nc;
      if (cut[i]) nc = i;
    }
  }

  return {
    tokens,
    n,
    pinned,
    newline,
    prefix,
    cut,
    left,
    bare,
    landing,
    ctx,
    closeOf,
    nextCut,
    intra,
    sentence,
    closeAt,
    sentStart,
    sentEnd,
    finalStart,
    penultStart,
    totalChars: prefix[n],
  };
}

export type SpliceResult =
  | { kind: "original"; outputChars: number }
  | { kind: "all"; outputChars: number }
  | { kind: "spans"; spans: Span[]; outputChars: number };

/** シード付き乱数（mulberry32） */
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 1 つの継ぎ目のあいだに飛ばす最低文字数 */
const MIN_SKIP = 10;
/** 拾う語句の長さの目安 */
const SPAN_CHARS = 8;
/** 残り予算がこれを切ったら、文が終わったところで止める */
const STOP_MARGIN = 12;
/** 残り予算がこれを切ったら、文を閉じにいく */
const CLOSE_MARGIN = 24;
/** 着地点を探す範囲（切れ目の数） */
const SEARCH_CUTS = 1500;
/** 文を閉じたあと、続く短い文（RUN_ON_CHARS 文字まで）までつなげる確率 */
const RUN_ON_RATE = 0.25;
const RUN_ON_CHARS = 20;
/** 語句を文節の途中の名詞で終える確率（「気 (中略) が沈む」） */
const NOUN_END_RATE = 0.3;
/** 1 つの語句の文節数は 1〜MAX_PIECES から選ぶ */
const MAX_PIECES = 3;
/** 文の長さの目安は、文ごとに SENTENCE_CHARS〜SENTENCE_CHARS + SENTENCE_CHARS_RANGE から選ぶ */
const SENTENCE_CHARS = 30;
const SENTENCE_CHARS_RANGE = 40;
/** 最初の語句を原文の頭から拾う確率 */
const HEAD_START_RATE = 0.6;
/** 裸の名詞での継ぎ目 1 つあたりの減点 */
const BARE_JOIN_PENALTY = 0.03;
/*
 * 以下の 3 つは「自然な文」（natural）のときだけ使う
 */
/** 文を閉じない語句の最低文字数（「その (中略)」「私 (中略)」を避ける） */
const MIN_SPAN_CHARS = 4;
/** 1 つの文の中の (中略) の上限は、文ごとに 1〜MAX_JOINS から選ぶ */
const MAX_JOINS = 4;
/** これより短い文のすぐ次の文は、この文字数に届くまで閉じない（短い文を続けない） */
const MIN_SENTENCE_CHARS = 20;

type Walk = { spans: Span[]; outputChars: number; bareJoins: number };

/** 位置 end より後ろに原文が残っていれば、末尾の (後略) の文字数 */
const tailMarkChars = (doc: SpliceDoc, end: number) => (doc.totalChars > doc.prefix[end] ? MARK_CHARS : 0);

function walk(doc: SpliceDoc, target: number, rng: () => number, natural: boolean): Walk {
  const { n, prefix, tokens, left, closeAt } = doc;
  const total = doc.totalChars;
  const spans: Span[] = [];
  let pos = 0;
  let state: LeftState = "start";
  let outputChars = 0;
  let sentenceChars = 0;
  const newSentenceTarget = () => SENTENCE_CHARS + rng() * SENTENCE_CHARS_RANGE;
  let sentenceTarget = newSentenceTarget();
  const newJoinLimit = () => (natural ? 1 + Math.floor(rng() * MAX_JOINS) : Infinity);
  let joinLimit = newJoinLimit();
  const cases = new Set<string>();
  /** 今の文の中の (中略) の数 */
  let joins = 0;
  /** 直前の文が MIN_SENTENCE_CHARS より短かったか */
  let prevShort = false;
  let bareJoins = 0;

  const hasPredicate = (a: number, b: number) => {
    for (let i = a; i < b; i++) if (isPredicate(tokens[i])) return true;
    return false;
  };

  const caseConflict = (a: number, b: number) => {
    if (cases.size === 0) return false;
    for (let i = a; i < b; i++) {
      if (isPredicate(tokens[i])) return false;
      const c = caseOf(tokens[i]);
      if (c && cases.has(c)) return true;
    }
    return false;
  };

  /** b から拾う語句の終わり */
  const buildSpan = (b: number, landing: Landing, pieces: number, minChars: number, close: boolean) => {
    let e = b;
    if (close || landing === "open") {
      e = closeAt[b + 1];
    } else {
      let steps = 0;
      let needPredicate = landing === "particle"; // 「が」だけで終わらない（「が沈む」まで）
      /** 名詞で切る（「気 (中略) が沈む」）のはときどき */
      const nounEnd = rng() < NOUN_END_RATE;
      for (;;) {
        const e2 = doc.nextCut[e];
        if (needPredicate && hasPredicate(e, e2)) needPredicate = false;
        e = e2;
        if (doc.intra[e] === null) steps++;
        const st = left[e];
        if (e >= n || st === "start") break;
        if (st === null || needPredicate || prefix[e] - prefix[b] < minChars) continue;
        if (st === "noun" && !nounEnd) continue;
        // 名詞での切れ目は文節の途中なので、その文節を数に入れる
        if (steps + (st === "noun" ? 1 : 0) < pieces) continue;
        // 文の最後の文節は、文を閉じる語句にしか入れない
        const f = doc.finalStart[doc.sentence[e - 1]];
        if (e <= f || doc.intra[e] === "aux") break;
      }
    }
    if (left[e] === "start" && e < n && rng() < RUN_ON_RATE) {
      // 「が沈む。ずんずん沈む。」のように、続く短い文まで拾う
      let s = e;
      while (s < n && doc.pinned[s] === "space" && !doc.newline[s]) s++;
      if (s < n && doc.pinned[s] === null) {
        const e2 = closeAt[Math.max(s + 1, doc.sentEnd[doc.sentence[s]])];
        if (prefix[e2] - prefix[e] <= RUN_ON_CHARS) e = e2;
      }
    }
    return e;
  };

  const emit = (b: number, e: number) => {
    const last = spans[spans.length - 1];
    const seam = prefix[b] > prefix[last?.end ?? 0];
    if (seam) {
      outputChars += MARK_CHARS;
      if (state !== "start") {
        // 文の中の (中略) だけを、その文の長さと継ぎ目の数に入れる
        joins++;
        sentenceChars += MARK_CHARS;
      }
      if (last && doc.bare[last.end]) bareJoins++;
    }
    if (last && !seam) last.end = e;
    else spans.push({ start: b, end: e });
    const chars = prefix[e] - prefix[b];
    outputChars += chars;
    sentenceChars += chars;
    pos = e;
    state = left[e] ?? "start";
    if (state !== "start") {
      for (let i = b; i < e; i++) {
        const t = tokens[i];
        if (isPredicate(t)) cases.clear();
        else {
          const c = caseOf(t);
          if (c) cases.add(c);
        }
      }
    } else {
      prevShort = natural && sentenceChars < MIN_SENTENCE_CHARS;
      sentenceChars = 0;
      sentenceTarget = newSentenceTarget();
      cases.clear();
      joins = 0;
      joinLimit = newJoinLimit();
    }
  };

  while (pos < n) {
    const restText = total - prefix[pos];
    if (restText === 0) break;
    const budget = target - outputChars;
    // 括弧の中では止めない（閉じ括弧まで行く）
    if (state === "start" && spans.length > 0 && budget < STOP_MARGIN && doc.ctx[pos] < 0) break;
    if (budget >= restText) {
      emit(pos, n);
      break;
    }
    const close =
      state !== "start" && (sentenceChars >= sentenceTarget || budget < CLOSE_MARGIN || joins + 1 >= joinLimit);

    // 飛ばす文字数: 残りの原文と残りの予算の比から決める
    let skip = 0;
    let minChars = 0;
    if (!(spans.length === 0 && rng() < HEAD_START_RATE)) {
      const r = Math.max(budget, 1) / restText;
      skip = (SPAN_CHARS + MARK_CHARS) / r - SPAN_CHARS;
      if (skip < MIN_SKIP) {
        skip = MIN_SKIP;
        minChars = Math.max(0, (r * MIN_SKIP - MARK_CHARS) / (1 - r));
      }
      skip *= 0.5 + rng(); // 0.5〜1.5 倍に揺らす
    }
    if (natural) minChars = Math.max(minChars, MIN_SPAN_CHARS);
    const pieces = 1 + Math.floor(rng() * MAX_PIECES);

    let q = lowerBound(prefix, prefix[pos] + skip, pos, n);
    const c = doc.ctx[pos];
    const quoteEnd = c >= 0 ? doc.closeOf[c] : -1;
    if (quoteEnd >= 0 && q > quoteEnd) {
      // 括弧の中からは括弧の外へ飛べない: 括弧の中の最後の文（なければ閉じ括弧）に着地する
      const last = doc.sentStart[doc.sentence[quoteEnd - 1]];
      if (state === "start" && last === pos) {
        // 最後の文がすぐ後ろ: 飛ばさずに閉じ括弧の先まで続ける
        emit(pos, closeAt[pos + 1]);
        continue;
      }
      q = last > pos ? last : quoteEnd;
    }
    if (q > 0 && q === pos && spans.length > 0) q++;

    let found: { b: number; e: number } | null = null;
    let b = doc.cut[q] ? q : doc.nextCut[q];
    for (let k = 0; k < SEARCH_CUTS && b < n; k++, b = doc.nextCut[b]) {
      const landing = doc.landing[b];
      if (!landing || doc.ctx[b] !== c || !canJoin(state, landing)) continue;
      const s = doc.sentence[b];
      if (state === "start" && b > 0 && landing !== "open" && landing !== "close") {
        // 「(中略) 沈む。」にしない（「待て。」のような 1 文節だけの文は丸ごとなのでよい）
        if (b >= doc.finalStart[s] && doc.penultStart[s] !== doc.finalStart[s]) continue;
      }
      if (close && landing !== "close" && b < doc.penultStart[s]) continue;
      const e = buildSpan(b, landing, pieces, minChars, close);
      if (e <= b || caseConflict(b, e)) continue;
      if (prevShort && e < n && left[e] === "start") {
        // 短い文が続く: この語句で閉じると、また短い文になるなら選ばない
        const chars = sentenceChars + (state !== "start" ? MARK_CHARS : 0) + prefix[e] - prefix[b];
        if (chars < MIN_SENTENCE_CHARS) continue;
      }
      found = { b, e };
      break;
    }

    if (found) {
      emit(found.b, found.e);
    } else if (state === "start") {
      if (quoteEnd < 0) break;
      emit(quoteEnd, closeAt[quoteEnd + 1]); // 括弧の中で行き詰まった: 閉じ括弧から続ける
    } else {
      // つなげる先がない: 今の文を最後まで続ける
      emit(pos, closeAt[pos]);
    }
  }
  outputChars += tailMarkChars(doc, pos);
  return { spans, outputChars, bareJoins };
}

/** prefix[i] >= value となる最小の i（lo..hi の範囲） */
function lowerBound(prefix: number[], value: number, lo: number, hi: number) {
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (prefix[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * @param targetLength 出力の文字数の目安（空白を除き、(中略) は 4 文字と数える）。
 *   0 以下で (全略)、原文の文字数以上で原文そのまま。
 * @param natural 自然な文: 短い切れ端の語句、(中略) の多すぎる文、短い文の連続を避ける
 */
export function splice(doc: SpliceDoc, targetLength: number, seed: number, natural = true): SpliceResult {
  const total = doc.totalChars;
  if (doc.n === 0 || total === 0 || targetLength >= total) return { kind: "original", outputChars: total };
  if (targetLength <= 0) return { kind: "all", outputChars: MARK_CHARS };

  const rng = createRng(seed);
  // 継ぎ目が多い（長い出力）ときは試行回数を減らす
  const walks = targetLength > 20000 ? 2 : targetLength > 3000 ? 5 : 20;
  let best: Walk | null = null;
  let bestScore = Infinity;
  for (let i = 0; i < walks; i++) {
    const w = walk(doc, targetLength, rng, natural);
    if (w.spans.length === 0) continue;
    const score = Math.abs(w.outputChars - targetLength) / Math.max(targetLength, 30) + BARE_JOIN_PENALTY * w.bareJoins;
    if (score < bestScore) {
      best = w;
      bestScore = score;
    }
  }
  if (!best) {
    // どこにも着地できなかった: 最初の文だけ出す
    const end = doc.sentEnd[doc.sentence[0]];
    return { kind: "spans", spans: [{ start: 0, end }], outputChars: doc.prefix[end] + tailMarkChars(doc, end) };
  }
  return { kind: "spans", spans: best.spans, outputChars: best.outputChars };
}
