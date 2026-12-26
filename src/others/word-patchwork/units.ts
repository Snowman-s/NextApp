/**
 * kuromoji のトークン列を「省略単位（ユニット）」の列に変換する。
 * React / DOM には依存しない。
 */
import type { IpadicFeatures } from "kuromoji";

/** kuromoji の IpadicFeatures のうち、ここで使うものだけ */
export type Token = Pick<
  IpadicFeatures,
  "surface_form" | "pos" | "pos_detail_1" | "conjugated_form" | "basic_form" | "word_type"
>;

export type Granularity = "bunsetsu" | "word";

export type UnitKind =
  | "word" // 省略対象になる語句（文節 or 単語）
  | "end" // 文末記号（。！？）: 文が丸ごと消えたときだけ消える
  | "open" // 開き括弧: 中身が全部消えたときだけ消える
  | "close" // 閉じ括弧
  | "space"; // 改行・空白: 前後が両方消えたときだけ消える

export type Unit = {
  text: string;
  kind: UnitKind;
  tokens: Token[];
  /** 所属する文の番号。括弧の中は外側とは別の文になる */
  sentence: number;
  /**
   * 文の主述語（文末のユニット。弱い述語ならその直前も）。
   * 文が丸ごと消えるとき以外は消さない。
   */
  head: boolean;
  /** 付属語・連体詞・接頭詞だけのユニット。前後が両方消えたら一緒に消す */
  dangling: boolean;
};

const END_CHARS = "。．！？!?";
const OPEN_CHARS = "「『（(【〔［[〈《“‘";
const CLOSE_CHARS = "」』）)】〕］]〉》”’";
const OTHER_PUNCT = "、，,・…‥―—：:；;※＊*〜~";

type CharClass = "end" | "open" | "close" | "space" | "punct";

function charClass(c: string): CharClass | null {
  if (/\s/.test(c)) return "space";
  if (END_CHARS.includes(c)) return "end";
  if (OPEN_CHARS.includes(c)) return "open";
  if (CLOSE_CHARS.includes(c)) return "close";
  if (OTHER_PUNCT.includes(c)) return "punct";
  return null;
}

const symbolToken = (surface: string, detail: string): Token => ({
  surface_form: surface,
  pos: "記号",
  pos_detail_1: detail,
  conjugated_form: "*",
  basic_form: surface,
  word_type: "KNOWN",
});

const DETAIL_OF: Record<CharClass, string> = {
  end: "句点",
  open: "括弧開",
  close: "括弧閉",
  space: "空白",
  punct: "一般",
};

/**
 * 解析結果の補正。
 * - 「!?」」「)」」「!!　」のような記号だけのトークン（未知語として名詞になる）を、記号の種類ごとに分割する
 * - 既知の誤解析（「当りまえ」の「まえ」が動詞、「此の」の「此」が未知語）を直す
 */
export function normalizeTokens(tokens: Token[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const chars = Array.from(t.surface_form);
    const classes = chars.map(charClass);
    if (chars.length > 1 && classes.every((c) => c !== null)) {
      // 括弧は 1 文字ずつ、それ以外は同じ種類の連続をまとめる
      let run = "";
      let runClass: CharClass | null = null;
      const flush = () => {
        if (run && runClass) out.push(symbolToken(run, DETAIL_OF[runClass]));
        run = "";
      };
      chars.forEach((c, k) => {
        const cls = classes[k] as CharClass;
        if (cls !== runClass || cls === "open" || cls === "close") flush();
        runClass = cls;
        run += c;
      });
      flush();
      continue;
    }
    if (t.pos === "動詞" && t.basic_form === "まえる") {
      // 「当りまえ」は「当り（動詞）＋まえ（動詞）」と解析されるので 1 つの名詞にする
      const prev = out[out.length - 1];
      if (prev && prev.pos === "動詞" && prev.conjugated_form.startsWith("連用")) {
        out.pop();
        const surface = prev.surface_form + t.surface_form;
        out.push({ ...t, surface_form: surface, basic_form: surface, pos: "名詞", pos_detail_1: "一般", conjugated_form: "*" });
      } else {
        out.push({ ...t, pos: "名詞", pos_detail_1: "一般", conjugated_form: "*" });
      }
      continue;
    }
    const next = tokens[i + 1];
    if ((t.surface_form === "此" || t.surface_form === "其") && next?.surface_form === "の") {
      out.push({
        ...t,
        surface_form: t.surface_form + "の",
        pos: "連体詞",
        pos_detail_1: "*",
        basic_form: t.surface_form + "の",
        word_type: "KNOWN",
      });
      i++;
      continue;
    }
    out.push(t);
  }
  return out;
}

function classifyPinned(t: Token): UnitKind | null {
  const s = t.surface_form;
  if (/^\s+$/.test(s)) return "space";
  const classes = Array.from(s).map(charClass);
  if (classes.every((c) => c === "end")) return "end";
  if (s.length === 1 && classes[0] === "open") return "open";
  if (s.length === 1 && classes[0] === "close") return "close";
  return null;
}

/** 「て」「で」のあとに続くと補助動詞になる動詞 */
const AUX_VERBS = new Set([
  "いる", "居る", "おる", "ある", "くる", "来る", "いく", "行く", "ゆく",
  "おく", "置く", "しまう", "みる", "見る", "くれる", "やる", "もらう",
  "下さる", "くださる", "あげる", "いただく", "頂く",
]);

/** これだけが文末に残ると「(中略) した。」になりがちな述語 */
const WEAK_PREDICATES = new Set([
  "ある", "ない", "無い", "する", "なる", "いる", "居る", "おる", "できる",
  "出来る", "くる", "来る", "いう", "言う",
]);

const isFunctional = (t: Token) =>
  t.pos === "助詞" ||
  t.pos === "助動詞" ||
  t.pos === "記号" ||
  (t.pos === "フィラー" && (t.surface_form === "と" || t.surface_form === "え"));

/** 文節単位: 直前の語にくっつくか */
function attachesToPrevious(t: Token, prev: Token): boolean {
  const { pos, pos_detail_1: d1 } = t;
  if (isFunctional(t)) return true; // 助詞・助動詞・記号（、…）・解析ミスのフィラー「と」「え」
  if (prev.pos === "接頭詞") return true;
  // 数詞のあと（「一くち」「十里」「二年」）: 「くち」が動詞と誤解析されても切らない
  if (prev.pos === "名詞" && prev.pos_detail_1 === "数") return true;
  if (d1 === "非自立") return true; // 「〜ている」「〜のだ」「〜こと」
  if (d1 === "接尾") {
    // 「を拍った」のように助詞に接尾辞が付くのは誤解析なので切る
    return prev.pos === "名詞" || prev.pos === "動詞" || prev.pos === "形容詞";
  }
  if (pos === "名詞" && prev.pos === "名詞" && prev.pos_detail_1 !== "非自立") return true;
  if (pos === "動詞") {
    if (prev.pos === "名詞" && prev.pos_detail_1 === "サ変接続") return true; // 決意＋した
    if (prev.pos === "動詞" && prev.conjugated_form.startsWith("連用")) return true; // 起き＋上って
    if (
      prev.pos === "助詞" &&
      prev.pos_detail_1 === "接続助詞" &&
      (prev.surface_form === "て" || prev.surface_form === "で") &&
      AUX_VERBS.has(t.basic_form)
    ) {
      return true; // 言って＋居られぬ
    }
  }
  return false;
}

/**
 * 単語単位: 文節のルールをベースに、助詞（接続助詞・終助詞以外）と連続する名詞だけは切り離す。
 * 「王 (中略) を」のような切り方はできるが、「わからぬ」「遊んで」などの述語は壊さない。
 */
function attachesToPreviousWord(t: Token, prev: Token): boolean {
  if (t.pos === "助詞") {
    if (t.pos_detail_1 === "接続助詞" || t.pos_detail_1 === "終助詞") return true;
    return prev.pos === "助詞"; // 「には」「では」はひとまとまり
  }
  if (t.pos === "名詞" && t.pos_detail_1 === "非自立" && prev.pos === "助詞") {
    return false; // 「の|ため」「の|うち」
  }
  if (t.pos === "名詞" && prev.pos === "名詞" && t.pos_detail_1 !== "非自立" && t.pos_detail_1 !== "接尾") {
    // 数詞のあと（十六、一牧人）と未知語の連続（警吏）は切らない
    if (prev.pos_detail_1 === "数") return true;
    if (t.word_type === "UNKNOWN" && prev.word_type === "UNKNOWN") return true;
    return false;
  }
  return attachesToPrevious(t, prev);
}

type Piece = { kind: UnitKind; tokens: Token[] };

/** 文節（または単語）に区切る。括弧・句点・空白は単独のピースになる */
function splitPieces(tokens: Token[], granularity: Granularity): Piece[] {
  const pieces: Piece[] = [];
  let current: Piece | null = null;
  /** 閉じ括弧の直後の付属語（「」と言った」の「と」）は、後ろの自立語と同じユニットにする */
  let needsContent = false;
  let afterClose = false;

  for (const t of tokens) {
    const pinned = classifyPinned(t);
    if (pinned) {
      current = null;
      needsContent = false;
      afterClose = pinned === "close";
      pieces.push({ kind: pinned, tokens: [t] });
      continue;
    }
    const last: Token | undefined = current?.tokens[current.tokens.length - 1];
    let attach = false;
    if (current && last) {
      attach =
        needsContent ||
        (granularity === "bunsetsu" ? attachesToPrevious(t, last) : attachesToPreviousWord(t, last));
    }
    if (attach && current) {
      current.tokens.push(t);
      if (needsContent && !isFunctional(t)) needsContent = false;
    } else {
      current = { kind: "word", tokens: [t] };
      pieces.push(current);
      needsContent = afterClose && isFunctional(t);
    }
    afterClose = false;
  }
  return pieces;
}

const isWeakPredicate = (tokens: Token[]) => {
  const head = tokens[0];
  return (
    (head.pos === "動詞" || head.pos === "形容詞") &&
    head.pos_detail_1 === "自立" &&
    WEAK_PREDICATES.has(head.basic_form)
  );
};

const isDangling = (tokens: Token[]) =>
  tokens.every(isFunctional) ||
  (tokens.length === 1 && (tokens[0].pos === "連体詞" || tokens[0].pos === "接頭詞"));

export function buildUnits(rawTokens: Token[], granularity: Granularity): Unit[] {
  const pieces = splitPieces(normalizeTokens(rawTokens), granularity);
  const units: Unit[] = [];

  // 文番号: 括弧に入ると新しい文、出ると外側の文に戻る
  let nextId = 0;
  let cur = nextId++;
  const stack: number[] = [];
  const hasWord = new Set<number>();
  /** 直前に句点で閉じた文（「！？」のように句点が続いたとき、後ろの句点もその文に属させる） */
  let lastEnded = -1;

  for (const p of pieces) {
    const text = p.tokens.map((t) => t.surface_form).join("");
    const unit: Unit = { text, kind: p.kind, tokens: p.tokens, sentence: cur, head: false, dangling: false };
    units.push(unit);
    switch (p.kind) {
      case "word":
        hasWord.add(cur);
        lastEnded = -1;
        unit.dangling = isDangling(p.tokens);
        break;
      case "end":
        if (!hasWord.has(cur) && lastEnded >= 0) unit.sentence = lastEnded;
        if (hasWord.has(cur)) {
          lastEnded = cur;
          cur = nextId++;
        }
        break;
      case "open":
        stack.push(cur);
        cur = nextId++;
        lastEnded = -1;
        break;
      case "close":
        if (stack.length > 0) cur = stack.pop()!;
        lastEnded = -1;
        break;
      case "space":
        if (/[\r\n]/.test(text)) {
          // 改行で文と括弧はリセット（閉じていない括弧が後ろを全部飲み込まないように）
          stack.length = 0;
          if (hasWord.has(cur)) cur = nextId++;
          lastEnded = -1;
        }
        break;
    }
  }

  // 文ごとに主述語を決める
  const bySentence = new Map<number, Unit[]>();
  for (const u of units) {
    if (u.kind !== "word") continue;
    const list = bySentence.get(u.sentence) ?? [];
    list.push(u);
    bySentence.set(u.sentence, list);
  }
  bySentence.forEach((words) => {
    let i = words.length - 1;
    words[i].head = true;
    // 末尾が付属語だけ（単語単位の「よ」「ぞ」など）なら自立語まで遡る
    while (i > 0 && words[i].dangling) {
      i--;
      words[i].head = true;
    }
    if (i > 0 && isWeakPredicate(words[i].tokens)) words[i - 1].head = true;
  });
  for (const u of units) if (u.head) u.dangling = false;

  return units;
}
