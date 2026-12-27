/**
 * 単語パッチワークの Web Worker を呼び出すクライアント側。
 * 形態素解析・文節化・継ぎはぎはすべて Worker 内で行い、メインスレッド（画面）を止めない。
 * 辞書（約 17MB）は loadDictionary() を呼んだときに初めて読み込む。
 * 辞書は public/kuromoji/dict/ に置かれる（scripts/copy-kuromoji-dict.js）。
 */
import type { Segment } from "./render";

export type PatchworkResult = {
  segments: Segment[];
  /** 原文の文字数（空白を除く） */
  originalChars: number;
  /** 出力の文字数（空白を除き、(中略) は 4 文字） */
  outputChars: number;
};

/**
 * targetLength: 出力の文字数の目安。0 以下で (全略)、原文の文字数以上で原文そのまま
 * natural: 自然な文（短い切れ端の語句、(中略) の多すぎる文、短い文の連続を避ける）
 */
export type PatchworkParams = { targetLength: number; seed: number; natural: boolean };

export type WorkerRequest =
  | { type: "init"; dicPath: string }
  | { type: "analyze"; id: number; text: string }
  | ({ type: "patchwork"; id: number; docId: number } & PatchworkParams);

export type WorkerResponse =
  | { type: "ready" }
  | { type: "error"; message: string }
  | { type: "analyzed"; id: number; docId: number; totalChars: number }
  | { type: "patchworked"; id: number; result: PatchworkResult }
  | { type: "failed"; id: number; message: string };

/** 応答がないまま待ち続けないための上限（遅い回線でも 17MB を落とせる程度） */
const LOAD_TIMEOUT_MS = 3 * 60 * 1000;

let worker: Worker | null = null;
let ready: Promise<void> | null = null;
let nextId = 0;
const pending = new Map<number, { resolve: (msg: WorkerResponse) => void; reject: (e: Error) => void }>();

export type LoadState = "idle" | "loading" | "ready" | "error";

/**
 * 辞書の読み込み状態。Worker はモジュールに 1 つだけなので、状態もここで持つ
 * （ページを離れて戻っても、読み込み済みなら "ready" のまま）。useSyncExternalStore で購読する。
 */
let loadState: LoadState = "idle";
const listeners = new Set<() => void>();

function setLoadState(state: LoadState) {
  loadState = state;
  listeners.forEach((listener) => listener());
}

export const loadStateStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot: (): LoadState => loadState,
  getServerSnapshot: (): LoadState => "idle",
};

function reset(error: Error) {
  worker?.terminate();
  worker = null;
  ready = null;
  pending.forEach((p) => p.reject(error));
  pending.clear();
}

/** 辞書を読み込む（一度だけ）。失敗したら次の呼び出しでやり直す */
export function loadDictionary(): Promise<void> {
  if (!ready) {
    setLoadState("loading");
    ready = new Promise<void>((resolve, reject) => {
      const w = new Worker(new URL("./patchwork.worker.ts", import.meta.url));
      worker = w;
      const fail = (message: string) => {
        clearTimeout(timer);
        const error = new Error(message);
        reject(error);
        reset(error);
        setLoadState("error");
      };
      const timer = setTimeout(() => fail("辞書の読み込みがタイムアウトしました"), LOAD_TIMEOUT_MS);
      w.onmessage = (e: MessageEvent<WorkerResponse>) => {
        const msg = e.data;
        if (msg.type === "ready") {
          clearTimeout(timer);
          setLoadState("ready");
          resolve();
        } else if (msg.type === "error") {
          fail(msg.message);
        } else {
          const p = pending.get(msg.id);
          if (!p) return;
          pending.delete(msg.id);
          if (msg.type === "failed") p.reject(new Error(msg.message));
          else p.resolve(msg);
        }
      };
      w.onerror = (e) => fail(e.message || "Worker でエラーが発生しました");
      w.postMessage({
        type: "init",
        dicPath: (process.env.NEXT_PUBLIC_ASSET_PREFIX ?? "") + "/kuromoji/dict/",
      } satisfies WorkerRequest);
    });
  }
  return ready;
}

type Request = { type: "analyze"; text: string } | ({ type: "patchwork"; docId: number } & PatchworkParams);

async function request(req: Request): Promise<WorkerResponse> {
  await loadDictionary();
  const w = worker;
  if (!w) throw new Error("辞書が読み込まれていません");
  const id = nextId++;
  return new Promise<WorkerResponse>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ ...req, id } as WorkerRequest);
  });
}

/**
 * 文章を形態素解析して Worker 内に保持する。返り値の docId で patchwork() を呼ぶ。
 * totalChars は空白を除く文字数
 */
export async function analyze(text: string): Promise<{ docId: number; totalChars: number }> {
  const res = await request({ type: "analyze", text });
  if (res.type !== "analyzed") throw new Error("想定外の応答です");
  return { docId: res.docId, totalChars: res.totalChars };
}

/** analyze() 済みの文章を継ぎはぎする */
export async function patchwork(docId: number, params: PatchworkParams): Promise<PatchworkResult> {
  const res = await request({ type: "patchwork", docId, ...params });
  if (res.type !== "patchworked") throw new Error("想定外の応答です");
  return res.result;
}
