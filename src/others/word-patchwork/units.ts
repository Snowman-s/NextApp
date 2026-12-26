/**
 * kuromoji のトークン列の補正と、文節への分割。
 * React / DOM には依存しない。
 */
import type { IpadicFeatures } from "kuromoji";

/** kuromoji の IpadicFeatures のうち、ここで使うものだけ */
export type Token = Pick<
  IpadicFeatures,
  "surface_form" | "pos" | "pos_detail_1" | "conjugated_form" | "basic_form" | "word_type"
>;

/**
 * 継ぎ目の細かさ。
 * - bunsetsu: 文節の切れ目でだけ継ぐ
 * - word: 加えて「名詞｜助詞」の間でも継ぐ（「気 (中略) が沈む」）
 */
export type Granularity = "bunsetsu" | "word";

export type PieceKind =
  | "word" // 語句（文節）
  | "end" // 文末記号（。！？）
  | "open" // 開き括弧
  | "close" // 閉じ括弧
  | "space"; // 改行・空白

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

export function classifyPinned(t: Token): PieceKind | null {
  const s = t.surface_form;
  if (/^\s+$/.test(s)) return "space";
  const classes = Array.from(s).map(charClass);
  if (classes.every((c) => c === "end")) return "end";
  if (s.length === 1 && classes[0] === "open") return "open";
  if (s.length === 1 && classes[0] === "close") return "close";
  return null;
}

/** 「て」「で」のあとに続くと補助動詞になる動詞 */
export const AUX_VERBS = new Set([
  "いる", "居る", "おる", "ある", "くる", "来る", "いく", "行く", "ゆく",
  "おく", "置く", "しまう", "みる", "見る", "くれる", "やる", "もらう",
  "下さる", "くださる", "あげる", "いただく", "頂く",
]);

export const isFunctional = (t: Token) =>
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

export type Piece = { kind: PieceKind; start: number; end: number };

/**
 * 文節に区切る。括弧・句点・空白は単独のピースになる。
 * 返り値はトークンの位置 [start, end)。
 */
export function splitPieces(tokens: Token[]): Piece[] {
  const pieces: Piece[] = [];
  let current: Piece | null = null;
  /** 閉じ括弧の直後の付属語（「」と言った」の「と」）は、後ろの自立語と同じ文節にする */
  let needsContent = false;
  let afterClose = false;

  tokens.forEach((t, i) => {
    const pinned = classifyPinned(t);
    if (pinned) {
      current = null;
      needsContent = false;
      afterClose = pinned === "close";
      pieces.push({ kind: pinned, start: i, end: i + 1 });
      return;
    }
    const attach = current !== null && (needsContent || attachesToPrevious(t, tokens[i - 1]));
    if (attach && current) {
      current.end = i + 1;
      if (needsContent && !isFunctional(t)) needsContent = false;
    } else {
      current = { kind: "word", start: i, end: i + 1 };
      pieces.push(current);
      needsContent = afterClose && isFunctional(t);
    }
    afterClose = false;
  });
  return pieces;
}
