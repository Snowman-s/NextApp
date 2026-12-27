/**
 * kuromoji の辞書の読み込み（Web Worker 内で使う）。
 * 辞書ファイルは fetch で取得して Cache Storage に保存し、次回からはネットワークを使わない。
 */
import kuromoji, { IpadicFeatures, Tokenizer } from "kuromoji";
import BrowserDictionaryLoader from "kuromoji/src/loader/BrowserDictionaryLoader";
import kuromojiPackage from "kuromoji/package.json";

const CACHE_PREFIX = "kuromoji-dict-";
const CACHE_NAME = CACHE_PREFIX + kuromojiPackage.version;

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

/** 構築中の buildTokenizer() を失敗させる（ローダーの中で起きた例外を伝えるため） */
let failBuild: ((e: Error) => void) | null = null;

const toError = (e: unknown) => (e instanceof Error ? e : new Error(String(e)));

// kuromoji 標準のローダーは、HTTP エラーや解凍失敗を呼び出し元に伝えずに止まるため差し替える
BrowserDictionaryLoader.prototype.loadArrayBuffer = (url, callback) => {
  fetchDictionary(url).then(
    (buffer) => {
      try {
        callback(null, buffer);
      } catch (e) {
        // 中身が壊れていて辞書の構築に失敗した（kuromoji はこの例外を呼び出し元に伝えない）
        failBuild?.(toError(e));
      }
    },
    (e) => callback(toError(e), null)
  );
};

/** 辞書を読み込んで tokenizer を作る。失敗したら保存した辞書を消す */
export function buildTokenizer(dicPath: string): Promise<Tokenizer<IpadicFeatures>> {
  return new Promise<Tokenizer<IpadicFeatures>>((resolve, reject) => {
    failBuild = reject;
    kuromoji.builder({ dicPath }).build((err, t) => (err ? reject(err) : resolve(t)));
  })
    .catch(async (err) => {
      await clearCache();
      throw err;
    })
    .finally(() => {
      failBuild = null;
    });
}
