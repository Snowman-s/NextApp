/**
 * 拾った語句の並びを、(中略) を挟んだ表示用の区切りにする。
 */
import type { SpliceResult } from "./splice";
import type { Token } from "./units";

export type Segment =
  | { type: "kept"; text: string }
  /** text = before + mark + after。before / after は前後に入れる空白 */
  | { type: "omitted"; text: string; mark: string; before: string; after: string };

export const OMIT_MARK = "(中略)";
/** 冒頭を飛ばしたとき */
export const HEAD_OMIT_MARK = "(前略)";
/** 末尾を飛ばしたとき */
export const TAIL_OMIT_MARK = "(後略)";
export const ALL_OMIT_MARK = "(全略)";

// 句読点・括弧の隣には空白を入れない（「おまえがか？」(中略)、(中略)「ただ、）
const NO_SPACE_BEFORE_MARK = /[\s、。，．,.！？!?「『（(【〔［[〈《“‘」』）)】〕］\]〉》”’]$/;
const NO_SPACE_AFTER_MARK = /^[\s、。，．,.！？!?」』）)】〕］\]〉》”’「『（(【〔［[〈《“‘]/;

export function renderSplice(tokens: Token[], result: SpliceResult): Segment[] {
  if (tokens.length === 0) return [];
  if (result.kind === "original") return [{ type: "kept", text: tokens.map((t) => t.surface_form).join("") }];
  if (result.kind === "all") {
    return [{ type: "omitted", text: ALL_OMIT_MARK, mark: ALL_OMIT_MARK, before: "", after: "" }];
  }

  const text = (a: number, b: number) => {
    let s = "";
    for (let i = a; i < b; i++) s += tokens[i].surface_form;
    return s;
  };
  const raw: ({ type: "kept"; text: string } | { type: "omitted" })[] = [];
  const pushKept = (s: string) => {
    const last = raw[raw.length - 1];
    if (last?.type === "kept") last.text += s;
    else raw.push({ type: "kept", text: s });
  };
  let cursor = 0;
  const isBlank = (a: number, b: number) => {
    for (let i = a; i < b; i++) if (/\S/.test(tokens[i].surface_form)) return false;
    return true;
  };
  const gap = (to: number) => {
    if (cursor >= to) return;
    if (isBlank(cursor, to)) pushKept(text(cursor, to));
    else if (raw[raw.length - 1]?.type !== "omitted") raw.push({ type: "omitted" });
  };
  for (const span of result.spans) {
    gap(span.start);
    pushKept(text(span.start, span.end));
    cursor = span.end;
  }
  gap(tokens.length);

  // 冒頭・末尾の空行は出さない
  const head = raw[0];
  if (head?.type === "kept") head.text = head.text.replace(/^\s*\n/, "");
  const tail = raw[raw.length - 1];
  if (tail?.type === "kept") tail.text = tail.text.replace(/\s+$/, "");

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
    const mark = !prev ? HEAD_OMIT_MARK : !next ? TAIL_OMIT_MARK : OMIT_MARK;
    segments.push({ type: "omitted", text: before + mark + after, mark, before, after });
  });
  return segments;
}

export function segmentsToText(segments: Segment[]): string {
  return segments.map((s) => s.text).join("");
}
