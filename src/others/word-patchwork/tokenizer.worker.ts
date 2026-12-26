/**
 * kuromoji を動かす Web Worker。辞書の解凍と形態素解析をメインスレッドから逃がす。
 */
import kuromoji, { IpadicFeatures, Tokenizer } from "kuromoji";
import BrowserDictionaryLoader from "kuromoji/src/loader/BrowserDictionaryLoader";
import kuromojiPackage from "kuromoji/package.json";
import { Granularity, normalizeTokens, Token } from "./units";
import { prepare, splice, SpliceDoc } from "./splice";
import { renderSplice } from "./render";
import type { WorkerRequest, WorkerResponse } from "./tokenizer";

const CACHE_PREFIX = "kuromoji-dict-";
const CACHE_NAME = CACHE_PREFIX + kuromojiPackage.version;

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse): void;
};

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function openCache(): Promise<Cache | null> {
  if (typeof caches === "undefined") return null; // http（非セキュアコンテキスト）など
  try {
    // 古いバージョンの辞書は消す
    for (const key of await caches.keys()) {
      if (key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME) await caches.delete(key);
    }
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

let cachePromise: Promise<Cache | null> | null = null;

/** 読み込みに失敗したら保存した辞書を消す（壊れたファイルを使い続けないように） */
async function clearCache() {
  cachePromise = null;
  if (typeof caches === "undefined") return;
  await caches.delete(CACHE_NAME).catch(() => false);
}

/** 辞書ファイルを取得する。一度取得したものは Cache Storage に保存し、次回からはネットワークを使わない */
async function fetchDictionary(url: string): Promise<ArrayBuffer> {
  cachePromise ??= openCache();
  const cache = await cachePromise;
  let res = cache ? await cache.match(url) : undefined;
  if (!res) {
    res = await fetch(url);
    if (!res.ok) throw new Error(`辞書を取得できません: ${url}（HTTP ${res.status}）`);
    if (cache) await cache.put(url, res.clone()).catch(() => undefined);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    // サーバーが Content-Encoding: gzip で送るとブラウザが解凍済みなので、そのまま使う
    if (/gzip/i.test(res.headers.get("content-encoding") ?? "")) return bytes.buffer as ArrayBuffer;
    // それ以外（プロキシのエラーページなど）は辞書ではない
    throw new Error(`辞書ファイルの形式が正しくありません: ${url}`);
  }
  if (typeof DecompressionStream === "undefined") {
    throw new Error("このブラウザは gzip の解凍（DecompressionStream）に対応していません");
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).arrayBuffer();
}

// kuromoji 標準のローダーは、HTTP エラーや解凍失敗を呼び出し元に伝えずに止まるため差し替える
BrowserDictionaryLoader.prototype.loadArrayBuffer = (url, callback) => {
  fetchDictionary(url).then(
    (buffer) => {
      try {
        callback(null, buffer);
      } catch (e) {
        // 中身が壊れていて辞書の構築に失敗した
        clearCache().then(() => ctx.postMessage({ type: "error", message: errorMessage(e) }));
      }
    },
    (e) => callback(e instanceof Error ? e : new Error(String(e)), null)
  );
};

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
    tokenizer ??= new Promise((resolve, reject) => {
      kuromoji.builder({ dicPath: msg.dicPath }).build((err, t) => (err ? reject(err) : resolve(t)));
    });
    tokenizer.then(
      () => ctx.postMessage({ type: "ready" }),
      (err) => {
        tokenizer = null;
        clearCache().then(() => ctx.postMessage({ type: "error", message: errorMessage(err) }));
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
