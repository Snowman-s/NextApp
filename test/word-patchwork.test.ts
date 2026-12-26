/**
 * 単語パッチワークの性質テスト。`yarn test` で実行する。
 */
import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import kuromoji, { IpadicFeatures, Tokenizer } from "kuromoji";
import { buildUnits, Granularity, Unit } from "../src/others/word-patchwork/units";
import { ALL_OMIT_MARK, OMIT_MARK, omit, segmentsToText } from "../src/others/word-patchwork/omit";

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

const MODES: Granularity[] = ["bunsetsu", "word"];
const RATIOS = Array.from({ length: 21 }, (_, i) => i / 20);
const SEEDS = Array.from({ length: 30 }, (_, i) => i + 1);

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
  "メロスは激怒した。必ず、かの邪智暴虐の王を除かなければならぬと決意した。メロスには政治がわからぬ。\n" +
    "「王様は、人を殺します。」\n「なぜ殺すのだ。」\n青い空。\n\n　静かな夜だった。",
];

const units = (text: string, mode: Granularity) => buildUnits(tokenizer.tokenize(text), mode);

const countOf = (s: string, ch: string) => s.split(ch).length - 1;

/** (中略) を除いた出力が、元の文の部分列になっているか */
function isSubsequence(out: string, text: string) {
  let pos = 0;
  for (const part of out.split(OMIT_MARK)) {
    for (const ch of part.trim()) {
      const k = text.indexOf(ch, pos);
      if (k < 0) return false;
      pos = k + 1;
    }
  }
  return true;
}

describe("omit", () => {
  test("0% は原文そのまま", () => {
    for (const text of INPUTS) {
      for (const mode of MODES) {
        assert.equal(segmentsToText(omit(units(text, mode), 0, 1)), text);
      }
    }
  });

  test("100% は (全略)", () => {
    for (const text of INPUTS) {
      for (const mode of MODES) {
        assert.equal(segmentsToText(omit(units(text, mode), 1, 1)), ALL_OMIT_MARK);
      }
    }
  });

  test("各文は丸ごと消えるか主述語が残る／100% 未満では全略にならない／部分列／括弧の数が釣り合う", () => {
    for (const text of INPUTS) {
      for (const mode of MODES) {
        const us: Unit[] = units(text, mode);
        for (const ratio of RATIOS.filter((r) => r < 1)) {
          for (const seed of SEEDS) {
            const res = omit(us, ratio, seed);
            const out = segmentsToText(res);
            const label = `${JSON.stringify(text)} ${mode} ${ratio} seed=${seed}: ${out}`;
            assert.notEqual(out, ALL_OMIT_MARK, label);
            assert.ok(isSubsequence(out, text), label);
            const sentences = new Map<number, { kept: number; headsKept: boolean }>();
            us.forEach((u, i) => {
              if (u.kind !== "word") return;
              const s = sentences.get(u.sentence) ?? { kept: 0, headsKept: true };
              if (!res.dropped[i]) s.kept++;
              if (u.head && res.dropped[i]) s.headsKept = false;
              sentences.set(u.sentence, s);
            });
            sentences.forEach((s) => assert.ok(s.kept === 0 || s.headsKept, label));
            // 入力で釣り合っている括弧は、出力でも釣り合う
            for (const [o, c] of [["「", "」"], ["(", ")"]]) {
              if (countOf(text, o) === countOf(text, c)) {
                assert.equal(countOf(out.split(OMIT_MARK).join(""), o), countOf(out.split(OMIT_MARK).join(""), c), label);
              }
            }
          }
        }
      }
    }
  });

  test("括弧の中の句点で外側の文が分かれない", () => {
    const us = units("彼は「行く。」と言った。", "bunsetsu");
    const outer = us.filter((u) => u.kind === "word" && u.text !== "行く");
    assert.equal(new Set(outer.map((u) => u.sentence)).size, 1);
    assert.ok(us.find((u) => u.text === "と言った")?.head);
  });

  test("複合動詞・補助動詞・数詞は分断しない", () => {
    const texts = units("よろよろ起き上って、言って居られぬ。一くち飲んだ。", "bunsetsu").map((u) => u.text);
    assert.ok(texts.includes("起き上って、"), texts.join("|"));
    assert.ok(texts.includes("言って居られぬ"), texts.join("|"));
    assert.ok(texts.includes("一くち飲んだ") || texts.includes("一くち"), texts.join("|"));
  });

  test("長い 1 文でも速い", () => {
    const text = "メロスは走った、".repeat(10000);
    const us = units(text, "bunsetsu");
    const start = Date.now();
    omit(us, 0.6, 1);
    assert.ok(Date.now() - start < 2000);
  });
});
