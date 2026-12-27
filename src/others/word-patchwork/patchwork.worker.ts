/**
 * 単語パッチワークの Web Worker。辞書の読み込み・形態素解析・継ぎはぎをメインスレッドから逃がす。
 * 解析したトークンはここに置いたままにし、メインスレッドには表示用の結果だけを返す。
 */
import type { IpadicFeatures, Tokenizer } from "kuromoji";
import { buildTokenizer } from "./kuromoji-dict";
import { Granularity, normalizeTokens, Token } from "./units";
import { prepare, splice, SpliceDoc } from "./splice";
import { renderSplice } from "./render";
import type { WorkerRequest, WorkerResponse } from "./patchwork-client";

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse): void;
};

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));


let tokenizer: Promise<Tokenizer<IpadicFeatures>> | null = null;

const pick = (t: IpadicFeatures): Token => ({
  surface_form: t.surface_form,
  pos: t.pos,
  pos_detail_1: t.pos_detail_1,
  conjugated_form: t.conjugated_form,
  basic_form: t.basic_form,
  word_type: t.word_type,
});

/** 最後に解析した文章（トークンはメインスレッドに送らず、ここに置いておく） */
let doc: { id: number; tokens: Token[]; totalChars: number; prepared: Map<Granularity, SpliceDoc> } | null = null;
let nextDocId = 0;

function handle(msg: WorkerRequest, t: Tokenizer<IpadicFeatures>): WorkerResponse | null {
  if (msg.type === "analyze") {
    const tokens = normalizeTokens(t.tokenize(msg.text).map(pick));
    const prepared = new Map<Granularity, SpliceDoc>();
    const bunsetsu = prepare(tokens, "bunsetsu");
    prepared.set("bunsetsu", bunsetsu);
    doc = { id: nextDocId++, tokens, totalChars: bunsetsu.totalChars, prepared };
    return { type: "analyzed", id: msg.id, docId: doc.id, totalChars: doc.totalChars };
  }
  if (msg.type === "patchwork") {
    if (!doc || doc.id !== msg.docId) {
      return { type: "failed", id: msg.id, message: "文章が古くなっています。もう一度変換してください" };
    }
    let prepared = doc.prepared.get(msg.granularity);
    if (!prepared) {
      prepared = prepare(doc.tokens, msg.granularity);
      doc.prepared.set(msg.granularity, prepared);
    }
    const result = splice(prepared, msg.targetLength, msg.seed);
    return {
      type: "patchworked",
      id: msg.id,
      result: {
        segments: renderSplice(doc.tokens, result),
        originalChars: doc.totalChars,
        outputChars: result.outputChars,
      },
    };
  }
  return null;
}

ctx.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === "init") {
    tokenizer ??= buildTokenizer(msg.dicPath);
    tokenizer.then(
      () => ctx.postMessage({ type: "ready" }),
      (err) => {
        tokenizer = null;
        ctx.postMessage({ type: "error", message: errorMessage(err) });
      }
    );
    return;
  }
  if (!tokenizer) {
    ctx.postMessage({ type: "failed", id: msg.id, message: "辞書が読み込まれていません" });
    return;
  }
  tokenizer
    .then((t) => {
      const res = handle(msg, t);
      if (res) ctx.postMessage(res);
    })
    .catch((err) => ctx.postMessage({ type: "failed", id: msg.id, message: errorMessage(err) }));
};
