/**
 * kuromoji のトークン列の補正と、文節への分割。
 * React / DOM には依存しない。
 */
import type { IpadicFeatures } from "kuromoji";

/** kuromoji の IpadicFeatures のうち、ここで使うものだけ */
export type Token = Pick<
  IpadicFeatures,
  "surface_form" | "pos" | "pos_detail_1" | "conjugated_form" | "basic_form"
>;

/** 空白を除く文字数（サロゲートペアは 1 文字） */
export function countChars(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xdc00 && c <= 0xdfff) continue;
    if (!/\s/.test(text[i])) n++;
  }
  return n;
}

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
});

const DETAIL_OF: Record<CharClass, string> = {
  end: "句点",
  open: "括弧開",
  close: "括弧閉",
  space: "空白",
  punct: "一般",
};

/**
 * 解析結果の補正: 「!?」」「)」」「!!　」のような記号だけのトークン（未知語として名詞になる）を、
 * 記号の種類ごとに分割する。括弧や文末を正しく扱うために必要。
 */
export function normalizeTokens(tokens: Token[]): Token[] {
  const out: Token[] = [];
  for (const t of tokens) {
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

export const isFunctional = (t: Token) =>
  t.pos === "助詞" ||
  t.pos === "助動詞" ||
  t.pos === "記号" ||
  (t.pos === "フィラー" && (t.surface_form === "と" || t.surface_form === "え"));

/** 直前の語と同じ文節になるか */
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
  }
  return false;
}

export type Piece = { kind: PieceKind; start: number; end: number };

/**
 * 文節に区切る。括弧・句点・空白は単独のピースになる。
 * 返り値はトークンの位置 [start, end)。
 */
export function splitPieces(tokens: Token[], pinnedKinds = tokens.map(classifyPinned)): Piece[] {
  const pieces: Piece[] = [];
  let current: Piece | null = null;
  /** 閉じ括弧の直後の付属語（「」と言った」の「と」）は、後ろの自立語と同じ文節にする */
  let needsContent = false;
  let afterClose = false;

  tokens.forEach((t, i) => {
    const pinned = pinnedKinds[i];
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
