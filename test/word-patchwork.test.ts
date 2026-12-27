/**
 * 単語パッチワークの性質テスト。`yarn test` で実行する。
 * 原文にない文字を作らない、括弧が釣り合う、文字数の目安を守る、などの約束を確かめる。
 */
import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import kuromoji, { IpadicFeatures, Tokenizer } from "kuromoji";
import { normalizeTokens, Token } from "../src/others/word-patchwork/units";
import { MARK_CHARS, prepare, splice, SpliceDoc } from "../src/others/word-patchwork/splice";
import {
  ALL_OMIT_MARK,
  HEAD_OMIT_MARK,
  OMIT_MARK,
  renderSplice,
  segmentsToText,
  TAIL_OMIT_MARK,
} from "../src/others/word-patchwork/render";

let tokenizer: Tokenizer<IpadicFeatures>;

before(
  () =>
    new Promise<void>((resolve, reject) => {
      kuromoji.builder({ dicPath: "node_modules/kuromoji/dict/" }).build((err, t) => {
        if (err) return reject(err);
        tokenizer = t;
        resolve();
      });
    })
);

const SEEDS = Array.from({ length: 10 }, (_, i) => i + 1);
/** 「自然な文」のオン・オフ */
const NATURAL = [true, false];

/** 太宰治『走れメロス』より（青空文庫。パブリックドメイン） */
const MELOS =
  "　ふと耳に、潺々、水の流れる音が聞えた。そっと頭をもたげ、息を呑んで耳をすました。すぐ足もとで、水が流れているらしい。" +
  "よろよろ起き上って、見ると、岩の裂目から滾々と、何か小さく囁きながら清水が湧き出ているのである。" +
  "その泉に吸い込まれるようにメロスは身をかがめた。水を両手で掬って、一くち飲んだ。" +
  "ほうと長い溜息が出て、夢から覚めたような気がした。歩ける。行こう。\n" +
  "　ありがたい！　私は、正義の士として死ぬ事が出来るぞ。ああ、陽が沈む。ずんずん沈む。待ってくれ、ゼウスよ。\n" +
  "「王様は、人を殺します。」\n「なぜ殺すのだ。」と王は言った。彼は「行く。」と言った。";

const INPUTS = [
  "メロスは激怒した。",
  "なんだと！？",
  "「走れ！」と王は言った。",
  "「メロスは走った",
  "句点のない文章でも動くか試す",
  "「！」",
  "「？」と彼は聞いた。",
  "彼は「行く。」と言った。",
  "「なに!?」と彼は言う。次に行く。",
  "「そうだ(笑)」と言った。次だ。",
  "そうか!!　そうだ。",
  "激怒した。 次に行く。",
  "  字下げ\n  二行目です。",
  "原文に(中略)という文字がある。",
  "水を両手で掬って、一くち飲んだ。よろよろ起き上って、見ると、岩の裂目から清水が湧き出ている。",
  MELOS,
];

const tokensOf = (text: string): Token[] => normalizeTokens(tokenizer.tokenize(text));

const countOf = (s: string, ch: string) => s.split(ch).length - 1;

const MARKS = /\((前略|中略|後略)\)/g;
/** (前略)・(中略)・(後略) を除いた本文 */
const stripMarks = (out: string) => out.replace(MARKS, "");

/** 位置 at から始まるトークン列の表層形 */
const textAt = (doc: SpliceDoc, start: number, end: number) =>
  doc.tokens
    .slice(start, end)
    .map((t) => t.surface_form)
    .join("");

/** 文字列 needle が始まるトークン位置（トークンの切れ目に一致するもの） */
function positionOf(doc: SpliceDoc, needle: string, from = 0): number {
  let offset = 0;
  const text = textAt(doc, 0, doc.n);
  const k = text.indexOf(needle, from);
  assert.ok(k >= 0, needle);
  for (let i = 0; i <= doc.n; i++) {
    if (offset === k) return i;
    if (i < doc.n) offset += doc.tokens[i].surface_form.length;
  }
  assert.fail(`${needle} はトークンの切れ目から始まらない`);
}

/** 拾った語句の並びが満たすべき性質 */
function checkSpans(doc: SpliceDoc, text: string, length: number, seed: number, natural: boolean) {
  const res = splice(doc, length, seed, natural);
  const out = segmentsToText(renderSplice(doc.tokens, res));
  const label = `${JSON.stringify(text.slice(0, 30))} L=${length} seed=${seed} natural=${natural}: ${out}`;
  if (res.kind !== "spans") return { res, out, label };

  let prev = -1;
  for (const s of res.spans) {
    assert.ok(s.start < s.end && s.start >= prev && s.end <= doc.n, label); // 順番どおり・重ならない
    prev = s.end;
  }
  const first = res.spans[0];
  const last = res.spans[res.spans.length - 1];
  // 最後の語句は文末で終わる
  assert.ok(last.end === doc.n || doc.left[last.end] === "start", label);

  // 冒頭を飛ばしたら (前略) で始まり、末尾を飛ばしたら (後略) で終わる。それ以外は (中略)
  assert.equal(out.startsWith(HEAD_OMIT_MARK), doc.prefix[first.start] > 0, label);
  assert.equal(out.endsWith(TAIL_OMIT_MARK), doc.prefix[doc.n] > doc.prefix[last.end], label);
  assert.ok(countOf(out, HEAD_OMIT_MARK) <= 1 && countOf(out, TAIL_OMIT_MARK) <= 1, label);
  // 括弧の数: 入力で釣り合っていれば出力でも釣り合う
  const body = stripMarks(out);
  for (const [o, c] of [["「", "」"], ["(", ")"]]) {
    if (countOf(text, o) === countOf(text, c)) assert.equal(countOf(body, o), countOf(body, c), label);
  }
  return { res, out, label };
}

describe("splice", () => {
  test("原文以上の文字数は原文そのまま、0 は (全略)", () => {
    for (const text of INPUTS) {
      const doc = prepare(tokensOf(text));
      assert.equal(segmentsToText(renderSplice(doc.tokens, splice(doc, doc.totalChars, 1))), text);
      assert.equal(segmentsToText(renderSplice(doc.tokens, splice(doc, 1e9, 1))), text);
      assert.equal(segmentsToText(renderSplice(doc.tokens, splice(doc, 0, 1))), ALL_OMIT_MARK);
    }
  });

  test("文末で終わる／括弧が釣り合う／(前略)・(後略) の位置／原文の部分列", () => {
    for (const text of INPUTS) {
      const doc = prepare(tokensOf(text));
      for (const natural of NATURAL) {
        for (const length of [1, 10, 20, 40, 80, 150, 300]) {
          for (const seed of SEEDS) {
            const { out, label } = checkSpans(doc, text, length, seed, natural);
            // (中略) を除けば原文の部分列
            let pos = 0;
            for (const ch of stripMarks(out).replace(/\s/g, "")) {
              pos = text.indexOf(ch, pos) + 1;
              assert.ok(pos > 0, label);
            }
          }
        }
      }
    }
  });

  test("長い文章では目標の文字数に近い", () => {
    const text = (MELOS + "\n").repeat(40);
    const doc = prepare(tokensOf(text));
    for (const natural of NATURAL) {
      for (const length of [60, 150, 400, 1500, 6000]) {
        for (const seed of [1, 2, 3]) {
          const { res, label } = checkSpans(doc, text, length, seed, natural);
          assert.equal(res.kind, "spans", label);
          assert.ok(Math.abs(res.outputChars - length) <= Math.max(10, length * 0.1), `${res.outputChars} ${label}`);
        }
      }
    }
  });

  test("自然な文: 文を閉じない語句は 4 文字以上、1 つの文の (中略) は 4 つまで", () => {
    const text = (MELOS + "\n").repeat(40);
    const doc = prepare(tokensOf(text));
    for (const length of [60, 150, 400, 1500]) {
      for (const seed of SEEDS) {
        const { res, label } = checkSpans(doc, text, length, seed, true);
        if (res.kind !== "spans") continue;
        let joins = 0;
        res.spans.forEach((s, k) => {
          const closes = s.end === doc.n || doc.left[s.end] === "start";
          if (!closes) assert.ok(doc.prefix[s.end] - doc.prefix[s.start] >= 4, label);
          if (k > 0 && doc.left[res.spans[k - 1].end] !== "start") joins++;
          if (closes) {
            assert.ok(joins <= 4, label);
            joins = 0;
          }
        });
      }
    }
  });

  test("出力の文字数は (前略)・(中略)・(後略) を 4 文字として数える", () => {
    const doc = prepare(tokensOf(MELOS));
    const res = splice(doc, 80, 1);
    const out = segmentsToText(renderSplice(doc.tokens, res));
    const marks = (out.match(MARKS) ?? []).length;
    assert.ok(countOf(out, OMIT_MARK) > 0);
    assert.equal(res.outputChars, Array.from(stripMarks(out).replace(/\s/g, "")).length + marks * MARK_CHARS);
  });

  test("括弧の中の句点で外側の文が分かれない", () => {
    const doc = prepare(tokensOf("彼は「行く。」と言った。"));
    const he = positionOf(doc, "彼");
    const said = positionOf(doc, "と言った");
    assert.equal(doc.sentence[he], doc.sentence[said]);
    assert.notEqual(doc.sentence[he], doc.sentence[positionOf(doc, "行く")]);
    assert.equal(doc.finalStart[doc.sentence[he]], said);
  });

  test("長い文章でも速い", () => {
    for (const text of ["メロスは走った、".repeat(10000), (MELOS + "\n").repeat(300)]) {
      const doc = prepare(tokensOf(text));
      const start = Date.now();
      for (const length of [100, 3000, 50000]) splice(doc, length, 1);
      assert.ok(Date.now() - start < 2000);
    }
  });
});
