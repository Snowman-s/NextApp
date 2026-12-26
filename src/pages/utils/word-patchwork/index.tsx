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
import { Segment, segmentsToText } from "src/others/word-patchwork/omit";

const SAMPLE_TEXT =
  "ある日の暮方の事である。一人の下人が、羅生門の下で雨やみを待っていた。\n" +
  "広い門の下には、この男のほかに誰もいない。ただ、所々丹塗の剥げた、大きな円柱に、蟋蟀が一匹とまっている。" +
  "羅生門が、朱雀大路にある以上は、この男のほかにも、雨やみをする市女笠や揉烏帽子が、" +
  "もう二三人はありそうなものである。それが、この男のほかには誰もいない。";

const ASSET_PREFIX = process.env.NEXT_PUBLIC_ASSET_PREFIX ?? "";

const newSeed = () => Math.floor(Math.random() * 2 ** 31);

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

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
  const [ratio, setRatio] = useState(60);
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
        const id = await analyze(text);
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

  // 設定が変わるたびに Worker で省略し直す。応答は最新の要求のものだけ使う
  const latestRequest = useRef(0);
  useEffect(() => {
    if (docId === null) {
      setResult(null);
      return;
    }
    const requestId = ++latestRequest.current;
    setUpdating(true);
    patchwork(docId, { granularity, ratio: ratio / 100, seed })
      .then((r) => {
        if (requestId === latestRequest.current) setResult(r);
      })
      .catch((e) => {
        if (requestId === latestRequest.current) setError(`変換に失敗しました：${errorMessage(e)}`);
      })
      .finally(() => {
        if (requestId === latestRequest.current) setUpdating(false);
      });
  }, [docId, granularity, ratio, seed]);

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
      await navigator.clipboard.writeText(segmentsToText(result));
      setCopied(true);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      setError(`コピーできませんでした：${errorMessage(e)}`);
    }
  };

  const busy = loadState === "loading" || converting;

  return (
    <div>
      <Head>
        <title>単語パッチワーク</title>
        <meta
          name="description"
          content="文章を貼り付けると、文節単位で (中略) を挟んだ短縮版を作ります"
        />
        <link rel="icon" href={ASSET_PREFIX + "/favicon.ico"} />
      </Head>
      <CustomBar />
      <Box sx={{ maxWidth: 900, mx: "auto", p: 2 }}>
        <Typography variant="h4" component="h1" gutterBottom>
          単語パッチワーク
        </Typography>
        <Typography variant="body2" color="text.secondary" gutterBottom>
          小説などの文章を貼り付けると、形態素解析で文節ごとに切り刻み、(中略)
          を挟んだ短縮版を作ります。各文は「丸ごと消える」か「文末の述語が残る」かのどちらかです。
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
            <Typography variant="body2">省略率（文字数の目安）：{ratio}%</Typography>
            <Slider
              value={ratio}
              onChange={(_, v) => setRatio(v as number)}
              step={5}
              min={0}
              max={100}
              marks={[
                { value: 0, label: "原文" },
                { value: 100, label: "全略" },
              ]}
              valueLabelDisplay="auto"
              valueLabelFormat={(v) => `${v}%`}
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
              {result.originalChars} 文字 → {result.keptChars} 文字（
              {result.originalChars > 0
                ? Math.round((result.keptChars / result.originalChars) * 100)
                : 0}
              % 残存）{updating && " 更新中…"}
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
