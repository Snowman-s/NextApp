// kuromoji の辞書をブラウザから読めるよう public/ にコピーする（predev / prebuild で実行）
const fs = require("fs");
const path = require("path");

const pkgDir = path.dirname(require.resolve("kuromoji/package.json"));
const srcDir = path.join(pkgDir, "dict");
const destDir = path.join(__dirname, "..", "public", "kuromoji", "dict");

fs.mkdirSync(destDir, { recursive: true });
for (const file of fs.readdirSync(srcDir)) {
  if (file.endsWith(".dat.gz")) {
    fs.copyFileSync(path.join(srcDir, file), path.join(destDir, file));
  }
}
// ライセンス表記も一緒に配布する
for (const file of ["LICENSE-2.0.txt", "NOTICE.md"]) {
  fs.copyFileSync(path.join(pkgDir, file), path.join(destDir, "..", file));
}
console.log(`kuromoji dict copied to ${path.relative(process.cwd(), destDir)}`);
