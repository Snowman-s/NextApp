import Head from "next/head";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  FormControlLabel,
  Link,
  Paper,
  Slider,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
import CustomBar from "src/components/CustomBar";
import {
  analyze,
  loadStateStore,
  loadDictionary,
  patchwork,
  PatchworkResult,
} from "src/others/word-patchwork/patchwork-client";
import type { Segment } from "src/others/word-patchwork/render";

/** 入力欄の初期値。画面を開くたびにこの中から 1 つ選ぶ */
const SAMPLE_TEXTS = [
  // 日記
  "今日は朝から雨が降っていた。駅まで歩くあいだに、傘の骨が一本折れてしまった。" +
    "会社に着くと、隣の席の人も同じように濡れていて、二人で笑った。" +
    "午前中は会議が続き、資料の数字が一つ違っていたせいで、最後にもう一度集まることになった。" +
    "昼休みには近くの定食屋で焼き魚を食べた。店のおばさんが、雨の日はお客さんが少ないからと言って、" +
    "小鉢を一つおまけしてくれた。\n" +
    "午後は窓の外ばかり見ていた気がする。雨はだんだん弱くなり、四時ごろにはほとんどやんでいた。" +
    "帰るころには、空がうっすらと赤く染まっていた。駅前の花屋には、もう春の花が並んでいた。" +
    "新しい傘を買おうと思ったが、店の前まで来て、結局やめた。折れた傘は、まだ玄関に立てかけてある。" +
    "明日は晴れるらしいので、週末にでもゆっくり選ぶことにしよう。",
  // 料理の手順
  "まず、鍋にたっぷりの水を入れて火にかけます。湯が沸くまでのあいだに、野菜の下ごしらえをしておきましょう。" +
    "玉ねぎは薄く切り、にんじんは皮をむいて小さめに刻みます。キャベツは手でちぎっておくと、味がよくしみます。" +
    "鶏肉は一口大に切り、塩を少しふって十分ほど置いておきます。\n" +
    "フライパンに油をひいて中火で温め、玉ねぎがしんなりするまで炒めます。" +
    "そこへ鶏肉を加え、表面の色が変わったら、にんじんとキャベツも入れてさらに炒めます。" +
    "全体に火が通ったら、しょうゆとみりんを回し入れ、こしょうで味をととのえます。\n" +
    "湯が沸いたら麺を入れ、袋に書かれた時間どおりにゆでます。ゆで上がった麺はざるにあげて、よく水気を切ります。" +
    "最後に、麺をフライパンに移して具と合わせ、全体をよく混ぜれば完成です。お好みで、ごまや青のりをかけてお召し上がりください。",
  // 町の案内
  "駅の東口を出ると、正面に小さな商店街があります。古い本屋や八百屋、昔ながらの喫茶店が並び、" +
    "週末には朝市も開かれます。朝市では、近くの農家で採れた野菜や、手作りのパンが売られています。\n" +
    "商店街を抜けて坂を上ると、町を見下ろす公園に着きます。公園の広場からは、天気のよい日には遠くの山まで見渡せます。" +
    "春には桜が咲き、夏の夜には川沿いで花火が上がります。秋になると、並木のいちょうが黄色く色づきます。\n" +
    "図書館は公園の隣にあり、どなたでも自由に利用できます。二階の窓ぎわには机が並んでいて、" +
    "勉強をする学生の姿をよく見かけます。図書館の裏手には、町の歴史を伝える小さな資料館もあります。\n" +
    "駅の西口からは、海岸へ向かうバスが出ています。終点の浜辺には、夏のあいだだけ開く海の家があり、" +
    "多くの家族連れでにぎわいます。",
  // 製品の説明書
  "このたびは本製品をお買い上げいただき、まことにありがとうございます。" +
    "お使いになる前に、この説明書をよくお読みのうえ、正しくお使いください。\n" +
    "電源ボタンを三秒ほど押し続けると、画面が明るくなります。初めて使うときは、言語と時刻を設定してください。" +
    "設定は、画面の右上にある歯車の印から、いつでも変えることができます。\n" +
    "充電するときは、付属のケーブルを本体の差し込み口につないでください。" +
    "充電中はランプが赤く光り、充電が終わると緑に変わります。\n" +
    "水にぬれた場合は、すぐに電源を切り、乾いた布でふいてください。" +
    "直射日光の当たる場所や、暖房器具の近くには置かないでください。\n" +
    "故障かなと思ったときは、まず充電が足りているかを確かめてください。" +
    "それでも直らないときは、お買い上げの販売店か、裏表紙に記載の窓口までご連絡ください。",
  // 天気予報
  "明日は、北から冷たい空気が流れ込むため、各地で気温が大きく下がる見込みです。" +
    "朝のうちは晴れますが、昼過ぎからは雲が広がり、夕方には雨が降り出すところもあるでしょう。" +
    "山沿いでは雪になるおそれがあります。お出かけの際は、傘と暖かい上着をお持ちください。\n" +
    "海の上では風が強まり、波が高くなります。船に乗る予定のある方は、最新の情報に注意してください。" +
    "また、空気が乾いているため、火の取り扱いにも気をつけましょう。\n" +
    "あさっては、朝の冷え込みが厳しくなります。道路が凍りやすくなりますので、" +
    "車を運転される方は、時間に余裕を持ってお出かけください。\n" +
    "週末にかけては、高気圧に覆われて、再び穏やかな天気が続く見通しです。" +
    "日中は日差しが届き、洗濯物もよく乾くでしょう。ただし、朝と晩の気温の差が大きいので、体調には気をつけてお過ごしください。",
];

const ASSET_PREFIX = process.env.NEXT_PUBLIC_ASSET_PREFIX ?? "";

const newSeed = () => Math.floor(Math.random() * 2 ** 31);

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 空白を除く文字数（サロゲートペアは 1 文字）。Worker 側の数え方と同じ */
function countChars(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xdc00 && c <= 0xdfff) continue;
    if (!/\s/.test(text[i])) n++;
  }
  return n;
}

/**
 * 文字数スライダー（0〜SLIDER_MAX）。左端は (全略)、右端は原文。
 * あいだは対数目盛り: 短い出力ほど細かく選べる
 */
const SLIDER_MAX = 1000;
const MIN_LENGTH = 20;

function lengthFromSlider(pos: number, total: number): number {
  if (pos <= 0) return 0;
  if (pos >= SLIDER_MAX || total <= 0) return total;
  if (total <= MIN_LENGTH) return Math.max(1, Math.round((total * pos) / SLIDER_MAX));
  return Math.round(MIN_LENGTH * Math.pow(total / MIN_LENGTH, (pos - 1) / (SLIDER_MAX - 1)));
}

function sliderFromLength(length: number, total: number): number {
  if (length <= 0) return 0;
  if (length >= total) return SLIDER_MAX;
  if (total <= MIN_LENGTH) return Math.round((length / total) * SLIDER_MAX);
  if (length <= MIN_LENGTH) return 1;
  const p = 1 + ((SLIDER_MAX - 1) * Math.log(length / MIN_LENGTH)) / Math.log(total / MIN_LENGTH);
  return Math.min(SLIDER_MAX - 1, Math.max(1, Math.round(p)));
}

/** これより長い入力では、スライダーを離したときだけ変換し直す（動かしている間は変換しない） */
const LIVE_SLIDER_CHARS = 50000;

const lengthLabel = (length: number, total: number) =>
  length <= 0 ? "全略" : length >= total ? "原文" : `${length.toLocaleString()} 文字`;

/** これより長い結果は、最初はこの文字数だけ表示する（数十万字を DOM に置くと描画で画面が止まるため） */
const PREVIEW_CHARS = 30000;

/**
 * 変換結果。(中略) が数万個になっても軽いよう、React の要素にせず DOM を直接組み立てる。
 * 文字列はテキストノードとして入れるので、HTML として解釈されることはない（エスケープ不要）。
 */
const ResultView = memo(function ResultView({ result }: { result: PatchworkResult }) {
  const [showAll, setShowAll] = useState(false);
  const container = useRef<HTMLDivElement>(null);

  const { visible, hiddenChars } = useMemo(() => {
    const visible: Segment[] = [];
    let shown = 0;
    let total = 0;
    for (const s of result.segments) {
      total += s.text.length;
      if (!showAll && shown >= PREVIEW_CHARS) continue;
      shown += s.text.length;
      visible.push(s);
    }
    return { visible, hiddenChars: total - shown };
  }, [result, showAll]);

  useLayoutEffect(() => {
    const fragment = document.createDocumentFragment();
    for (const s of visible) {
      if (s.type === "kept") {
        fragment.append(s.text);
      } else {
        const mark = document.createElement("span");
        // 本文より控えめに: 灰色・少し小さめ
        mark.style.color = "#9e9e9e";
        mark.style.fontSize = "0.85em";
        mark.textContent = s.mark;
        fragment.append(s.before, mark, s.after);
      }
    }
    container.current?.replaceChildren(fragment);
  }, [visible]);

  return (
    <>
      <Paper
        ref={container}
        variant="outlined"
        // 長文でも、周りの表示が変わるたびに中身まで再レイアウトしないようにする
        sx={{ p: 2, mt: 1, whiteSpace: "pre-wrap", lineHeight: 1.9, fontSize: "1.05rem", contain: "content" }}
      />
      {hiddenChars > 0 && (
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 1 }}>
          <Typography variant="body2" color="text.secondary">
            …残り {hiddenChars.toLocaleString()} 文字は省略して表示しています。
          </Typography>
          <Button size="small" onClick={() => setShowAll(true)}>
            全文を表示
          </Button>
        </Stack>
      )}
    </>
  );
});

/**
 * 入力欄。長文でも重くならないよう、行数を固定し（自動伸縮は描画のたびに高さを測り直すため）、
 * 文章が変わったときだけ描き直す。
 */
const InputField = memo(function InputField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <TextField
      label="元の文章"
      multiline
      rows={10}
      fullWidth
      value={value}
      onChange={(e) => onChange(e.target.value)}
      sx={{ my: 2 }}
    />
  );
});

export default function WordPatchwork() {
  const loadState = useSyncExternalStore(
    loadStateStore.subscribe,
    loadStateStore.getSnapshot,
    loadStateStore.getServerSnapshot
  );
  const [converting, startConverting] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState(SAMPLE_TEXTS[0]);
  /** Worker 内に保持している解析済みの文章の番号。入力を変えたら捨てる */
  const [docId, setDocId] = useState<number | null>(null);
  const [result, setResult] = useState<PatchworkResult | null>(null);
  const [updating, setUpdating] = useState(false);
  /** 出力の文字数の目安。原文より長ければ原文そのまま */
  const [targetLength, setTargetLength] = useState(80);
  /** スライダーを動かしている間の値（長文では離すまで targetLength に反映しない） */
  const [dragLength, setDragLength] = useState<number | null>(null);
  const [seed, setSeed] = useState(newSeed);
  /** 自然な文（短い切れ端の語句、(中略) の多すぎる文、短い文の連続を避ける） */
  const [natural, setNatural] = useState(true);
  /** 変換中に入力が書き換えられたかを知るための最新の入力 */
  const latestInput = useRef(input);

  const convert = () => {
    const text = input;
    setError(null);
    // 非同期のトランジション: 終わるまで converting が true になる
    startConverting(async () => {
      try {
        await loadDictionary();
      } catch (e) {
        console.error(e);
        setError(`辞書の読み込みに失敗しました：${errorMessage(e)}`);
        return;
      }
      try {
        const { docId: id } = await analyze(text);
        // 解析中に入力が書き換えられたら、古い文章の結果は捨てる
        if (latestInput.current !== text) return;
        // await のあとの更新もトランジションに含めるため、もう一度包む（React 19.1 の仕様）
        startConverting(() => {
          setDocId(id);
          setSeed(newSeed());
        });
      } catch (e) {
        console.error(e);
        setError(`形態素解析に失敗しました：${errorMessage(e)}`);
      }
    });
  };

  const totalChars = useMemo(() => countChars(input), [input]);
  const effectiveLength = Math.min(targetLength, totalChars);

  // 設定が変わるたびに Worker で継ぎはぎし直す。応答は最新の要求のものだけ使う
  const latestRequest = useRef(0);
  useEffect(() => {
    if (docId === null) {
      setResult(null);
      return;
    }
    const requestId = ++latestRequest.current;
    setUpdating(true);
    patchwork(docId, { targetLength: effectiveLength, seed, natural })
      .then((r) => {
        if (requestId === latestRequest.current) setResult(r);
      })
      .catch((e) => {
        if (requestId === latestRequest.current) setError(`変換に失敗しました：${errorMessage(e)}`);
      })
      .finally(() => {
        if (requestId === latestRequest.current) setUpdating(false);
      });
  }, [docId, effectiveLength, seed, natural]);

  const onInputChange = useCallback((value: string) => {
    setInput(value);
    latestInput.current = value;
    latestRequest.current++;
    setDocId(null);
    setResult(null);
  }, []);

  // 事前に生成した HTML と食い違わないよう、ランダムに選ぶのは画面が出てから
  useEffect(() => {
    onInputChange(SAMPLE_TEXTS[Math.floor(Math.random() * SAMPLE_TEXTS.length)]);
  }, [onInputChange]);

  const busy = loadState === "loading" || converting;
  const shownLength = Math.min(dragLength ?? targetLength, totalChars);
  const liveSlider = totalChars <= LIVE_SLIDER_CHARS;
  /**
   * スライダーの位置 → 文字数。目盛り 1 つが 1 文字に満たない所では丸めると元の文字数に戻ってしまい
   * 矢印キーで動かなくなるので、そのときは 1 文字ずらす
   */
  const lengthAt = (pos: number) => {
    const current = sliderFromLength(shownLength, totalChars);
    const length = lengthFromSlider(pos, totalChars);
    if (pos === current || length !== shownLength) return length;
    return Math.min(totalChars, Math.max(0, shownLength + (pos > current ? 1 : -1)));
  };

  return (
    <div>
      <Head>
        <title>単語パッチワーク</title>
        <meta
          name="description"
          content="文章を適当につぎはぎして新しい文章を作ります"
        />
        <link rel="icon" href={ASSET_PREFIX + "/favicon.ico"} />
      </Head>
      <CustomBar />
      <Box sx={{ maxWidth: 900, mx: "auto", p: 2 }}>
        <Typography variant="h4" component="h1" gutterBottom>
          単語パッチワーク
        </Typography>
        <Typography variant="body2" color="text.secondary" gutterBottom>
          文章を適当につぎはぎして新しい文章を作ります。処理はすべてブラウザ内で行います。
          <br />
          インスパイア元：
          <Link href="https://x.com/2r96/status/1123888300710928384" target="_blank" rel="noopener noreferrer">
            @2r96 さんのポスト
          </Link>
        </Typography>

        <InputField value={input} onChange={onInputChange} />

        <Box sx={{ my: 2 }}>
          <Typography variant="body2" id="length-slider-label">
            残す文字数の目安：<b>{lengthLabel(shownLength, totalChars)}</b>
          </Typography>
          <Stack direction="row" spacing={2} alignItems="center">
            <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
              全略
            </Typography>
            <Slider
              aria-labelledby="length-slider-label"
              value={sliderFromLength(shownLength, totalChars)}
              onChange={(_, v) => {
                const length = lengthAt(v as number);
                if (liveSlider) setTargetLength(length);
                else setDragLength(length);
              }}
              onChangeCommitted={(_, v) => {
                // ドラッグなら最後に表示した値、キー操作なら（同じイベント内なので）onChange と同じ計算
                if (!liveSlider) setTargetLength(dragLength ?? lengthAt(v as number));
                setDragLength(null);
              }}
              min={0}
              max={SLIDER_MAX}
              disabled={totalChars === 0}
              valueLabelDisplay="auto"
              valueLabelFormat={(v) => lengthLabel(lengthFromSlider(v, totalChars), totalChars)}
            />
            <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
              原文
            </Typography>
          </Stack>
          <FormControlLabel
            control={<Switch checked={natural} onChange={(_, v) => setNatural(v)} />}
            label="自然な文 (試験的機能)"
          />
        </Box>

        <Stack direction="row" spacing={1} alignItems="center" sx={{ my: 2 }}>
          <Button
            variant="contained"
            onClick={convert}
            disabled={busy || input.trim() === ""}
            startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
          >
            {loadState === "loading" ? "辞書を読み込み中…" : converting ? "解析中…" : "パッチワークする"}
          </Button>
          <Button variant="outlined" onClick={() => setSeed(newSeed())} disabled={!result || busy}>
            もう一回
          </Button>
        </Stack>
        {loadState !== "ready" && (
          <Typography variant="caption" color="text.secondary" component="p">
            初回は辞書（約 17MB）をダウンロードします。2 回目以降はブラウザに保存した辞書を使います。
          </Typography>
        )}

        {error && (
          <Alert severity="error" sx={{ my: 2 }} onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        {result && (
          // 変換し直している間は薄く表示する
          <Box sx={{ mt: 2, opacity: updating ? 0.5 : 1, transition: "opacity 0.2s" }}>
            <ResultView result={result} />
          </Box>
        )}

        <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 4 }}>
          形態素解析：kuromoji.js（
          <Link href={ASSET_PREFIX + "/kuromoji/LICENSE-2.0.txt"}>Apache License 2.0</Link>
          ）・辞書：IPADIC（<Link href={ASSET_PREFIX + "/kuromoji/NOTICE.md"}>NOTICE</Link>）
        </Typography>
      </Box>
    </div>
  );
}
