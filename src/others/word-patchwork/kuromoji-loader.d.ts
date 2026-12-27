// kuromoji 内部のブラウザ用辞書ローダー（型定義が提供されていないため）
declare module "kuromoji/src/loader/BrowserDictionaryLoader" {
  type Callback = (err: unknown, buffer: ArrayBuffer | null) => void;
  const BrowserDictionaryLoader: {
    prototype: { loadArrayBuffer(url: string, callback: Callback): void };
  };
  export default BrowserDictionaryLoader;
}
