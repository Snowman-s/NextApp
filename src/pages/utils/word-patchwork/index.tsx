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
  Link,
  Paper,
  Slider,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import CustomBar from "src/components/CustomBar";
import {
  analyze,
  loadStateStore,
  loadTokenizer,
  patchwork,
  PatchworkResult,
} from "src/others/word-patchwork/tokenizer";
import type { Granularity } from "src/others/word-patchwork/units";
import { Segment, segmentsToText } from "src/others/word-patchwork/render";

const SAMPLE_TEXT =
  "ある日の暮方の事である。一人の下人が、羅生門の下で雨やみを待っていた。\n" +
  "広い門の下には、この男のほかに誰もいない。ただ、所々丹塗の剥げた、大きな円柱に、蟋蟀が一匹とまっている。" +
  "羅生門が、朱雀大路にある以上は、この男のほかにも、雨やみをする市女笠や揉烏帽子が、" +
  "もう二三人はありそうなものである。それが、この男のほかには誰もいない。";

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
            …残り {hiddenChars.toLocaleString()} 文字は省略して表示しています（コピーでは全文を取得できます）。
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
  const [input, setInput] = useState(SAMPLE_TEXT);
  /** Worker 内に保持している解析済みの文章の番号。入力を変えたら捨てる */
  const [docId, setDocId] = useState<number | null>(null);
  const [result, setResult] = useState<PatchworkResult | null>(null);
  const [updating, setUpdating] = useState(false);
  const [granularity, setGranularity] = useState<Granularity>("bunsetsu");
  /** 出力の文字数の目安。原文より長ければ原文そのまま */
  const [targetLength, setTargetLength] = useState(80);
  /** スライダーを動かしている間の値（長文では離すまで targetLength に反映しない） */
  const [dragLength, setDragLength] = useState<number | null>(null);
  const [seed, setSeed] = useState(newSeed);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 変換中に入力が書き換えられたかを知るための最新の入力 */
  const latestInput = useRef(input);

  useEffect(() => () => {
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
  }, []);

  const convert = () => {
    const text = input;
    setError(null);
    // 非同期のトランジション: 終わるまで converting が true になる
    startConverting(async () => {
      try {
        await loadTokenizer();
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
    patchwork(docId, { granularity, targetLength: effectiveLength, seed })
      .then((r) => {
        if (requestId === latestRequest.current) setResult(r);
      })
      .catch((e) => {
        if (requestId === latestRequest.current) setError(`変換に失敗しました：${errorMessage(e)}`);
      })
      .finally(() => {
        if (requestId === latestRequest.current) setUpdating(false);
      });
  }, [docId, granularity, effectiveLength, seed]);

  const onInputChange = useCallback((value: string) => {
    setInput(value);
    latestInput.current = value;
    latestRequest.current++;
    setDocId(null);
    setResult(null);
  }, []);

  const copy = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(segmentsToText(result.segments));
      setCopied(true);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      setError(`コピーできませんでした：${errorMessage(e)}`);
    }
  };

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
          content="文章を貼り付けると、あちこちから拾った語句を (中略) でつないだ短縮版を作ります"
        />
        <link rel="icon" href={ASSET_PREFIX + "/favicon.ico"} />
      </Head>
      <CustomBar />
      <Box sx={{ maxWidth: 900, mx: "auto", p: 2 }}>
        <Typography variant="h4" component="h1" gutterBottom>
          単語パッチワーク
        </Typography>
        <Typography variant="body2" color="text.secondary" gutterBottom>
          小説などの文章を貼り付けると、形態素解析で文節ごとに切り刻み、あちこちから拾った語句を
          (中略) でつないだ短縮版を作ります。語句は文法的につながる所でだけ継ぎ、文は原文の文末で終わります。
          処理はすべてブラウザ内で行います。
        </Typography>

        <InputField value={input} onChange={onInputChange} />
        <Typography variant="caption" color="text.secondary" component="p">
          初期値：芥川龍之介『羅生門』冒頭（青空文庫より。パブリックドメイン）
        </Typography>

        <Stack
          direction={{ xs: "column", sm: "row" }}
          spacing={3}
          alignItems={{ sm: "center" }}
          sx={{ my: 2 }}
        >
          <Box sx={{ flex: 1, px: 1 }}>
            <Typography variant="body2">
              残す文字数の目安：{lengthLabel(shownLength, totalChars)}
            </Typography>
            <Slider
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
              marks={[
                { value: 0, label: "全略" },
                { value: SLIDER_MAX, label: "原文" },
              ]}
              valueLabelDisplay="auto"
              valueLabelFormat={(v) => lengthLabel(lengthFromSlider(v, totalChars), totalChars)}
            />
          </Box>
          <ToggleButtonGroup
            exclusive
            size="small"
            value={granularity}
            onChange={(_, v: Granularity | null) => v && setGranularity(v)}
          >
            <ToggleButton value="bunsetsu">文節単位</ToggleButton>
            <ToggleButton value="word">単語単位</ToggleButton>
          </ToggleButtonGroup>
        </Stack>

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
          <Button variant="text" onClick={copy} disabled={!result}>
            {copied ? "コピーしました" : "コピー"}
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
          <>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
              {result.originalChars.toLocaleString()} 文字 → {result.outputChars.toLocaleString()} 文字
              （空白を除き、(中略) なども数えます）{updating && " 更新中…"}
            </Typography>
            <ResultView result={result} />
          </>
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
