/**
 * ユニット列から greedy drop で語句を間引き、(中略) を挿入する。
 *
 * 条件: 各文は「丸ごと消える」か「主述語（文末のユニット）が残る」のどちらか。
 */
import { Unit } from "./units";

export type Segment =
  | { type: "kept"; text: string }
  /** text = before + mark + after。before / after は前後に入れる空白 */
  | { type: "omitted"; text: string; mark: string; before: string; after: string };

export type OmitResult = {
  segments: Segment[];
  /** 省略対象になり得る元の文字数（空白を除く） */
  originalChars: number;
  /** 残った文字数（(中略) は数えない） */
  keptChars: number;
  /** units と同じ並びで、消したかどうか */
  dropped: boolean[];
};

export const OMIT_MARK = "(中略)";
export const ALL_OMIT_MARK = "(全略)";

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

const charLength = (s: string) => Array.from(s.replace(/\s/g, "")).length;

type Action =
  | { type: "unit"; index: number; priority: number }
  | { type: "head"; sentence: number; priority: number }
  | { type: "sentence"; sentence: number; priority: number };

/** 文が丸ごと消える候補を入れる割合 */
const SENTENCE_ACTION_RATE = 0.3;

type SentenceState = {
  words: number[];
  heads: number[];
  keptCount: number;
  keptChars: number;
};

/**
 * @param omitRatio 省略する文字数の割合の目安（0〜1）。0 で原文そのまま、1 で (全略)。
 */
export function omit(units: Unit[], omitRatio: number, seed: number): OmitResult {
  const dropped = units.map(() => false);
  const lengths = units.map((u) => charLength(u.text));
  const wordIdx = units.flatMap((u, i) => (u.kind === "word" ? [i] : []));
  const originalChars = wordIdx.reduce((s, i) => s + lengths[i], 0);

  if (omitRatio >= 1) {
    return {
      segments:
        units.length > 0
          ? [{ type: "omitted", text: ALL_OMIT_MARK, mark: ALL_OMIT_MARK, before: "", after: "" }]
          : [],
      originalChars,
      keptChars: 0,
      dropped: units.map(() => true),
    };
  }
  if (omitRatio <= 0 || originalChars === 0) {
    return {
      segments: units.length > 0 ? [{ type: "kept", text: units.map((u) => u.text).join("") }] : [],
      originalChars,
      keptChars: originalChars,
      dropped,
    };
  }

  const rng = createRng(seed);
  const target = omitRatio * originalChars;

  const sentences = new Map<number, SentenceState>();
  for (const i of wordIdx) {
    const u = units[i];
    let s = sentences.get(u.sentence);
    if (!s) {
      s = { words: [], heads: [], keptCount: 0, keptChars: 0 };
      sentences.set(u.sentence, s);
    }
    s.words.push(i);
    s.keptCount++;
    s.keptChars += lengths[i];
    if (u.head) s.heads.push(i);
  }

  let droppedChars = 0;
  let keptWords = wordIdx.length;

  /** 消したあと、目標との差が今より大きくならないか */
  const accept = (size: number) => droppedChars + size / 2 <= target;

  const dropIndices = (s: SentenceState, indices: number[]) => {
    for (const j of indices) {
      if (dropped[j]) continue;
      dropped[j] = true;
      droppedChars += lengths[j];
      s.keptCount--;
      s.keptChars -= lengths[j];
      keptWords--;
    }
  };

  const actions: Action[] = [];
  for (const i of wordIdx) {
    if (!units[i].head) actions.push({ type: "unit", index: i, priority: rng() });
  }
  sentences.forEach((_, id) => {
    // 主述語を消す（＝文が丸ごと消える）のは後回し
    actions.push({ type: "head", sentence: id, priority: 0.5 + rng() * 0.5 });
    if (rng() < SENTENCE_ACTION_RATE) actions.push({ type: "sentence", sentence: id, priority: rng() });
  });
  actions.sort((a, b) => a.priority - b.priority);

  let changed = true;
  while (changed && droppedChars < target) {
    changed = false;
    for (const a of actions) {
      if (droppedChars >= target) break;
      if (a.type === "unit") {
        if (dropped[a.index] || !accept(lengths[a.index])) continue;
        // 主述語が残っている間は、主述語以外はいつでも消せる
        dropIndices(sentences.get(units[a.index].sentence)!, [a.index]);
        changed = true;
      } else {
        const s = sentences.get(a.sentence)!;
        if (s.keptCount === 0) continue;
        // 主述語は、残りが主述語だけになってから文ごと消す
        if (a.type === "head" && s.keptCount > s.heads.length) continue;
        // 全体で何も残らなくなる消し方はしない（100% 未満で (全略) にしない）
        if (s.keptCount >= keptWords || !accept(s.keptChars)) continue;
        dropIndices(s, s.words);
        changed = true;
      }
    }
  }

  // 付属語・連体詞だけのユニット: 同じ文の前後の語が両方消えたら一緒に消す
  sentences.forEach((s) => {
    s.words.forEach((i, k) => {
      if (dropped[i] || !units[i].dangling) return;
      const prev = k > 0 ? s.words[k - 1] : -1;
      const next = k + 1 < s.words.length ? s.words[k + 1] : -1;
      if ((prev < 0 || dropped[prev]) && (next < 0 || dropped[next])) dropIndices(s, [i]);
    });
  });

  // 文末記号: 文の語が全部消えたら消す
  units.forEach((u, i) => {
    if (u.kind !== "end") return;
    const s = sentences.get(u.sentence);
    if (s && s.keptCount === 0) dropped[i] = true;
  });

  // 括弧: 中に語が 1 つ以上あり、それが全部消えたら括弧ごと消す
  const stack: number[] = [];
  units.forEach((u, i) => {
    if (u.kind === "open") stack.push(i);
    if (u.kind === "close" && stack.length > 0) {
      const open = stack.pop()!;
      let words = 0;
      let kept = 0;
      for (let j = open + 1; j < i; j++) {
        if (units[j].kind !== "word") continue;
        words++;
        if (!dropped[j]) kept++;
      }
      if (words > 0 && kept === 0) {
        for (let j = open; j <= i; j++) dropped[j] = true;
      }
    }
  });

  // 空白・改行: 前後（空白以外）が両方消えていれば消す。端は「消えている」扱い
  const isGone = (j: number) => j < 0 || j >= units.length || dropped[j];
  units.forEach((u, i) => {
    if (u.kind !== "space") return;
    let p = i - 1;
    while (p >= 0 && units[p].kind === "space") p--;
    let n = i + 1;
    while (n < units.length && units[n].kind === "space") n++;
    if (isGone(p) && isGone(n)) dropped[i] = true;
  });

  const keptChars = wordIdx.reduce((sum, i) => sum + (dropped[i] ? 0 : lengths[i]), 0);
  return { segments: buildSegments(units, dropped), originalChars, keptChars, dropped };
}

// 句読点・括弧の隣には空白を入れない（「おまえがか？」(中略)、(中略)「ただ、）
const NO_SPACE_BEFORE_MARK = /[\s、。，．,.！？!?「『（(【〔［[〈《“‘」』）)】〕］\]〉》”’]$/;
const NO_SPACE_AFTER_MARK = /^[\s、。，．,.！？!?」』）)】〕］\]〉》”’「『（(【〔［[〈《“‘]/;

/** 連続して消えた部分を 1 つの (中略) にまとめ、(中略) の両隣にだけ空白を入れる */
function buildSegments(units: Unit[], dropped: boolean[]): Segment[] {
  const raw: ({ type: "kept"; text: string } | { type: "omitted" })[] = [];
  units.forEach((u, i) => {
    const last = raw[raw.length - 1];
    if (dropped[i]) {
      if (last?.type !== "omitted") raw.push({ type: "omitted" });
    } else if (last?.type === "kept") {
      last.text += u.text;
    } else {
      raw.push({ type: "kept", text: u.text });
    }
  });

  const segments: Segment[] = [];
  raw.forEach((seg, k) => {
    if (seg.type === "kept") {
      if (seg.text !== "") segments.push(seg);
      return;
    }
    const prev = raw[k - 1];
    const next = raw[k + 1];
    if (next?.type === "kept") {
      // (中略) の直後の字下げ（全角スペース）は意味がないので消す
      next.text = next.text.replace(/^\u3000+(?=[^\r\n])/, "");
    }
    const before = prev?.type === "kept" && !NO_SPACE_BEFORE_MARK.test(prev.text) ? " " : "";
    const after =
      next?.type === "kept" && next.text !== "" && !NO_SPACE_AFTER_MARK.test(next.text) ? " " : "";
    segments.push({ type: "omitted", text: before + OMIT_MARK + after, mark: OMIT_MARK, before, after });
  });
  return segments;
}

export function segmentsToText(result: Pick<OmitResult, "segments">): string {
  return result.segments.map((s) => s.text).join("");
}
