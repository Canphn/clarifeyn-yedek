import { useEffect, useRef, useState } from "react";
import "./App.css";
import MindMapWall from "./MindMapWall";
import FeynmanMode from "./FeynmanMode";

const API_BASE = import.meta.env.DEV ? "http://localhost:3001" : "";
const PREFETCH_COUNT = 6;
const EARLY_SWITCH_SEC = 0.48;

const VOICES = [
  { id: "tr-TR-AhmetNeural", label: "Ahmet Hoca" },
  { id: "tr-TR-EmelNeural", label: "Emel Hoca" },
];

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];

const QUICK_QUESTIONS = [
  "Başka bir örnekle anlatır mısın?",
  "Sınavda buradan nasıl soru gelir?",
  "En basit haliyle özetle",
];

const QUIZ_DIFFICULTIES = [
  { id: "kolay", label: "Isınma" },
  { id: "vize", label: "Vize" },
  { id: "final", label: "Final" },
];

const OPTION_LETTERS = ["A", "B", "C", "D"];

function parseListSentence(text = "", prevStep = 0) {
  const trimmed = text.trim();
  if (!trimmed) return null;

  // "1. ..." veya "2) ..." biçimindeki numaralı cümleler
  const numMatch = trimmed.match(/^(\d+)[.)]\s+(.+)$/);
  if (numMatch) {
    return {
      step: Number(numMatch[1]),
      lead: "",
      rest: numMatch[2].trim(),
    };
  }

  const lower = trimmed.toLocaleLowerCase("tr-TR");
  const ordinalRules = [
    { pattern: /^(birincisi|ilk olarak|birinci olarak|birinci yol|birinci adım|birinci aşama)(?=$|[\s,;:])/, step: 1 },
    { pattern: /^(ikincisi|ikinci olarak|ikinci yol|ikinci adım|ikinci aşama)(?=$|[\s,;:])/, step: 2 },
    { pattern: /^(üçüncüsü|üçüncü olarak|üçüncü yol|üçüncü adım|üçüncü aşama)(?=$|[\s,;:])/, step: 3 },
    { pattern: /^(dördüncüsü|dördüncü olarak|dördüncü yol|dördüncü adım|dördüncü aşama)(?=$|[\s,;:])/, step: 4 },
    { pattern: /^(beşincisi|beşinci olarak|beşinci yol|beşinci adım|beşinci aşama)(?=$|[\s,;:])/, step: 5 },
    { pattern: /^(altıncısı|altıncı olarak)(?=$|[\s,;:])/, step: 6 },
    { pattern: /^(son olarak)(?=$|[\s,;:])/, step: prevStep > 0 ? prevStep + 1 : "✓" },
  ];

  for (const rule of ordinalRules) {
    const match = lower.match(rule.pattern);
    if (match) {
      const leadLen = match[1].length;
      return {
        step: rule.step,
        lead: trimmed.slice(0, leadLen),
        rest: trimmed.slice(leadLen),
      };
    }
  }

  return null;
}

function isListSentence(text = "") {
  return Boolean(parseListSentence(text));
}

function extractCompletedBlocks(rawBuffer, isFinal = false) {
  const blocks = [];
  let buffer = rawBuffer;

  while (buffer.length > 0) {
    buffer = buffer.replace(/^[ \t\r\n]+/, "");
    if (!buffer) break;

    if (buffer.startsWith("[[")) {
      const closeIdx = buffer.indexOf("]]");
      if (closeIdx !== -1) {
        const inner = buffer.slice(2, closeIdx).replace(/^NOT\s*:\s*/i, "").trim();
        const sepIdx = inner.indexOf("|");
        const title = sepIdx !== -1 ? inner.slice(0, sepIdx).trim() : "Önemli Not";
        const body = sepIdx !== -1 ? inner.slice(sepIdx + 1).trim() : inner;
        if (body) blocks.push({ type: "note", title, body });
        buffer = buffer.slice(closeIdx + 2);
        continue;
      } else if (isFinal) {
        buffer = "";
        break;
      } else {
        break;
      }
    }

    if (buffer.startsWith("##")) {
      const newlineIdx = buffer.indexOf("\n");
      if (newlineIdx !== -1) {
        const title = buffer.slice(0, newlineIdx).replace(/^#+\s*/, "").trim();
        if (title) blocks.push({ type: "heading", text: title });
        buffer = buffer.slice(newlineIdx + 1);
        continue;
      } else if (isFinal) {
        const title = buffer.replace(/^#+\s*/, "").trim();
        if (title) blocks.push({ type: "heading", text: title });
        buffer = "";
        break;
      } else {
        break;
      }
    }

    const noteStartIdx = buffer.indexOf("[[");
    let splitIdx = -1;
    const regex = /([.!?]+)(\s+)|(\n+)/g;
    let match;

    while ((match = regex.exec(buffer)) !== null) {
      if (noteStartIdx !== -1 && match.index > noteStartIdx) break;
      if (match[3]) {
        splitIdx = match.index + match[0].length;
        break;
      }
      const beforeText = buffer.slice(0, match.index).trim();
      if (match[1] === "." && /\d$/.test(beforeText) && beforeText.length < 6) {
        continue;
      }
      splitIdx = match.index + match[1].length;
      break;
    }

    if (splitIdx === -1 && noteStartIdx > 0) {
      splitIdx = noteStartIdx;
    }

    if (splitIdx !== -1) {
      const rawSentence = buffer.slice(0, splitIdx).replace(/[*_`]/g, "").trim();
      if (rawSentence) blocks.push({ type: "sentence", text: rawSentence });
      buffer = buffer.slice(splitIdx);
    } else if (isFinal) {
      const remaining = buffer.replace(/[*_`]/g, "").trim();
      if (remaining) blocks.push({ type: "sentence", text: remaining });
      buffer = "";
      break;
    } else {
      break;
    }
  }

  return { blocks, remaining: buffer };
}

function splitQaSentences(rawBuffer, isFinal = false) {
  const ready = [];
  let buffer = rawBuffer;

  while (buffer.length > 0) {
    buffer = buffer.replace(/^[ \t\r\n]+/, "");
    if (!buffer) break;

    let splitIdx = -1;
    const regex = /([.!?]+)(\s+)|(\n+)/g;
    let match;

    while ((match = regex.exec(buffer)) !== null) {
      if (match[3]) {
        splitIdx = match.index + match[0].length;
        break;
      }
      const before = buffer.slice(0, match.index).trim();
      if (match[1] === "." && /\d$/.test(before) && before.length < 6) {
        continue;
      }
      splitIdx = match.index + match[1].length;
      break;
    }

    if (splitIdx !== -1) {
      const sentence = buffer.slice(0, splitIdx).trim();
      if (sentence) ready.push(sentence);
      buffer = buffer.slice(splitIdx);
    } else if (isFinal) {
      const rest = buffer.trim();
      if (rest) ready.push(rest);
      buffer = "";
      break;
    } else {
      break;
    }
  }

  return { ready, remaining: buffer };
}

export default function App() {
  const [theme, setTheme] = useState("light");
  const [isDragging, setIsDragging] = useState(false);
  // null | "chapters" | "notes" | "qa" | "quiz"
  const [openTab, setOpenTab] = useState(null);
  // Ana ekran sekmesi: "lesson" | "mindmap"
  const [mainView, setMainView] = useState("lesson");
  const [mindMapData, setMindMapData] = useState(null);
  const [isGeneratingMindMap, setIsGeneratingMindMap] = useState(false);
  const [mindMapError, setMindMapError] = useState("");
  const [isExportingAudio, setIsExportingAudio] = useState(false);

  const [fileName, setFileName] = useState("");
  const [statusText, setStatusText] = useState("Hazır");
  const [isBusy, setIsBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const [blocks, setBlocks] = useState([]);
  const [notes, setNotes] = useState([]);
  const [showNoteForm, setShowNoteForm] = useState(false);
  const [newNoteTitle, setNewNoteTitle] = useState("");
  const [newNoteBody, setNewNoteBody] = useState("");

  const [activeSentenceId, setActiveSentenceId] = useState(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [voice, setVoice] = useState("tr-TR-AhmetNeural");

  // El Kaldır & Mikrofon
  const [isAskBarOpen, setIsAskBarOpen] = useState(false);
  const [qaMessages, setQaMessages] = useState([]);
  const [askInput, setAskInput] = useState("");
  const [isAsking, setIsAsking] = useState(false);
  const [autoSpeakAnswer, setAutoSpeakAnswer] = useState(true);
  const [speakingMsgId, setSpeakingMsgId] = useState(null);
  const [speakingQaSentenceIdx, setSpeakingQaSentenceIdx] = useState(-1);
  const [isListeningMic, setIsListeningMic] = useState(false);
  const [isTranscribingMic, setIsTranscribingMic] = useState(false);
  const [micError, setMicError] = useState("");
  const [pinnedMsgIds, setPinnedMsgIds] = useState({});

  // Mini Sınav (Quiz)
  const [quizDifficulty, setQuizDifficulty] = useState("vize");
  const [quizCount, setQuizCount] = useState(5);
  const [quizQuestions, setQuizQuestions] = useState([]);
  const [quizIndex, setQuizIndex] = useState(0);
  const [quizAnswers, setQuizAnswers] = useState({});
  const [quizFinished, setQuizFinished] = useState(false);
  const [isGeneratingQuiz, setIsGeneratingQuiz] = useState(false);
  const [quizError, setQuizError] = useState("");
  const [pinnedQuizIds, setPinnedQuizIds] = useState({});
  const [isFeynmanOpen, setIsFeynmanOpen] = useState(false);

  const fileInputRef = useRef(null);
  const askInputRef = useRef(null);
  const currentAudioRef = useRef(null);
  const watcherRef = useRef(null);
  const activeMetaRef = useRef(null);

  const sentencesRef = useRef([]);
  const rawLessonTextRef = useRef("");
  const activeIndexRef = useRef(-1);
  const voiceRef = useRef(voice);
  const playbackRateRef = useRef(playbackRate);
  const isStreamingRef = useRef(false);
  const waitingForNextRef = useRef(false);
  const playRequestIdRef = useRef(0);

  const wasPlayingBeforeAskRef = useRef(false);
  const qaAudioRef = useRef(null);
  const qaReqIdRef = useRef(0);
  const qaEndRef = useRef(null);
  const recognitionRef = useRef(null);
  const qaQueueRef = useRef({
    sentences: [],
    index: 0,
    baseIndex: 0,
    urls: [],
    promises: new Map(),
    playing: false,
    streamDone: true,
    msgId: null,
  });

  const audioCacheRef = useRef(new Map());
  const inFlightRef = useRef(new Map());

  const supportsSpeechRec =
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== "undefined";

  const toggleLeftTab = (tabName) => {
    setOpenTab((prev) => (prev === tabName ? null : tabName));
  };

  const clearWatcher = () => {
    if (watcherRef.current) {
      clearInterval(watcherRef.current);
      watcherRef.current = null;
    }
  };

  const stopCurrentAudio = () => {
    clearWatcher();
    if (currentAudioRef.current) {
      currentAudioRef.current.onended = null;
      currentAudioRef.current.pause();
      currentAudioRef.current.currentTime = 0;
      currentAudioRef.current = null;
    }
    activeMetaRef.current = null;
  };

  const stopQaAudio = () => {
    qaReqIdRef.current++;
    if (qaAudioRef.current) {
      qaAudioRef.current.onended = null;
      qaAudioRef.current.pause();
      qaAudioRef.current = null;
    }
    qaQueueRef.current.urls.forEach((u) => URL.revokeObjectURL(u));
    qaQueueRef.current = {
      sentences: [],
      index: 0,
      baseIndex: 0,
      urls: [],
      promises: new Map(),
      playing: false,
      streamDone: true,
      msgId: null,
    };
    setSpeakingMsgId(null);
    setSpeakingQaSentenceIdx(-1);
  };
const handleOpenFeynman = () => {
  const activeText =
    rawLessonTextRef.current ||
    sentencesRef.current.map((s) => s.text).join(" ");
  if (!activeText.trim()) {
    alert("Feynman Modu'nu başlatmak için önce bir ders notu yüklemelisin.");
    return;
  }
  stopCurrentAudio();
  stopQaAudio();
  setIsFeynmanOpen(true);
};

  useEffect(() => {
    return () => {
      stopCurrentAudio();
      stopQaAudio();
      recognitionRef.current?.stop?.();
    };
  }, []);

  useEffect(() => {
    voiceRef.current = voice;
  }, [voice]);

  useEffect(() => {
    playbackRateRef.current = playbackRate;
    if (currentAudioRef.current) {
      currentAudioRef.current.playbackRate = playbackRate;
    }
    if (qaAudioRef.current) {
      qaAudioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  useEffect(() => {
    if (!activeSentenceId) return;
    const el = document.getElementById(activeSentenceId);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [activeSentenceId]);

  useEffect(() => {
    if (openTab === "qa" && qaEndRef.current) {
      qaEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [qaMessages, openTab, isAsking]);

  useEffect(() => {
    if (isAskBarOpen && askInputRef.current) {
      askInputRef.current.focus();
    }
  }, [isAskBarOpen]);

  const fetchSentenceAudio = async (sentence, selectedVoice) => {
    const cacheKey = `${selectedVoice}::${sentence.id}`;
    if (audioCacheRef.current.has(cacheKey)) {
      return audioCacheRef.current.get(cacheKey);
    }
    if (inFlightRef.current.has(cacheKey)) {
      return inFlightRef.current.get(cacheKey);
    }

    const promise = fetch(`${API_BASE}/api/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: sentence.text, voice: selectedVoice }),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("Ses üretilemedi");
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const el = new Audio(url);
        el.preload = "auto";
        el.load();
        const entry = { url, el };
        audioCacheRef.current.set(cacheKey, entry);
        inFlightRef.current.delete(cacheKey);
        return entry;
      })
      .catch((err) => {
        inFlightRef.current.delete(cacheKey);
        throw err;
      });

    inFlightRef.current.set(cacheKey, promise);
    return promise;
  };

  const prefetchAhead = (fromIndex, selectedVoice) => {
    const list = sentencesRef.current;
    for (let offset = 1; offset <= PREFETCH_COUNT; offset++) {
      const nextSentence = list[fromIndex + offset];
      if (nextSentence) {
        fetchSentenceAudio(nextSentence, selectedVoice).catch(() => {});
      }
    }
  };

  const startWatcher = () => {
    clearWatcher();
    watcherRef.current = setInterval(() => {
      const meta = activeMetaRef.current;
      if (!meta) return;
      const { el, idx, selectedVoice, triggerNext } = meta;

      if (!Number.isFinite(el.duration) || el.duration <= 0.7) return;

      const currentText = sentencesRef.current[idx]?.text || "";
      const nextSentence = sentencesRef.current[idx + 1];
      const nextText = nextSentence?.text || "";

      // Madde sıralarken veya listeye girerken erken kesme yapma, doğal nefes kalsın
      if (
        isListSentence(currentText) ||
        isListSentence(nextText) ||
        currentText.trim().endsWith(":")
      ) {
        return;
      }

      const remaining = el.duration - el.currentTime;
      const switchThreshold = el.duration > 1.4 ? EARLY_SWITCH_SEC : 0.25;

      if (remaining <= switchThreshold && nextSentence) {
        const nextKey = `${selectedVoice}::${nextSentence.id}`;
        const nextCached = audioCacheRef.current.get(nextKey);
        if (nextCached && nextCached.el.readyState >= 2) {
          triggerNext();
        }
      }
    }, 30);
  };

  const playSentenceByIndex = async (idx, customVoice) => {
    const list = sentencesRef.current;
    if (idx < 0 || idx >= list.length) return;

    stopQaAudio();
    if (isAskBarOpen) setIsAskBarOpen(false);

    const selectedVoice = customVoice || voiceRef.current;
    const sentence = list[idx];
    const reqId = ++playRequestIdRef.current;

    stopCurrentAudio();
    waitingForNextRef.current = false;
    activeIndexRef.current = idx;
    setActiveIndex(idx);
    setActiveSentenceId(sentence.id);
    setIsBuffering(true);
    setErrorMsg("");

    prefetchAhead(idx, selectedVoice);

    try {
      const { el } = await fetchSentenceAudio(sentence, selectedVoice);
      if (reqId !== playRequestIdRef.current) return;

      let advanced = false;
      const triggerNext = () => {
        if (advanced || reqId !== playRequestIdRef.current) return;
        advanced = true;
        clearWatcher();

        const nextIdx = idx + 1;
        if (nextIdx < sentencesRef.current.length) {
          playSentenceByIndex(nextIdx);
        } else if (isStreamingRef.current) {
          waitingForNextRef.current = true;
          setIsBuffering(true);
        } else {
          stopCurrentAudio();
          setIsPlaying(false);
          setIsBuffering(false);
        }
      };

      el.currentTime = 0;
      el.playbackRate = isListSentence(sentence.text)
        ? Number((playbackRateRef.current * 0.93).toFixed(2))
        : playbackRateRef.current;
      el.onended = triggerNext;

      currentAudioRef.current = el;
      activeMetaRef.current = { el, idx, selectedVoice, reqId, triggerNext };

      await el.play();
      if (reqId !== playRequestIdRef.current) return;

      startWatcher();
      setIsBuffering(false);
      setIsPlaying(true);
    } catch (err) {
      if (reqId !== playRequestIdRef.current) return;
      setIsBuffering(false);
      setIsPlaying(false);
      if (err.name === "NotAllowedError") {
        setStatusText("Dinlemek için sol alttaki Oynat'a tıkla");
      } else {
        setErrorMsg("Ses oynatılırken bir sorun oluştu. Tekrar deneyebilirsin.");
      }
    }
  };

  const togglePlayPause = () => {
    if (sentencesRef.current.length === 0) return;

    if (isPlaying && currentAudioRef.current) {
      currentAudioRef.current.pause();
      clearWatcher();
      setIsPlaying(false);
    } else if (currentAudioRef.current && activeIndexRef.current >= 0) {
      stopQaAudio();
      currentAudioRef.current.playbackRate = playbackRateRef.current;
      currentAudioRef.current
        .play()
        .then(() => {
          startWatcher();
          setIsPlaying(true);
        })
        .catch(() => {});
    } else {
      playSentenceByIndex(0);
    }
  };

  // === EL KALDIR ===
  const resumeLessonFromPause = (fallbackIndex = -1) => {
    stopQaAudio();
    if (isAskBarOpen) setIsAskBarOpen(false);

    const targetIdx =
      activeIndexRef.current >= 0
        ? activeIndexRef.current
        : fallbackIndex >= 0
        ? fallbackIndex
        : sentencesRef.current.length > 0
        ? 0
        : -1;

    if (targetIdx === -1) return;

    const sentence = sentencesRef.current[targetIdx];
    if (sentence) {
      const elDom = document.getElementById(sentence.id);
      if (elDom) elDom.scrollIntoView({ behavior: "smooth", block: "center" });
    }

    playSentenceByIndex(targetIdx);
  };

  const openRaiseHand = () => {
    setMicError("");
    wasPlayingBeforeAskRef.current = isPlaying;
    if (isPlaying && currentAudioRef.current) {
      currentAudioRef.current.pause();
      clearWatcher();
      setIsPlaying(false);
    }
    setIsAskBarOpen(true);
  };

  const closeRaiseHand = () => {
    stopQaAudio();
    if (isListeningMic) {
      recognitionRef.current?.stop?.();
      setIsListeningMic(false);
    }
    setMicError("");
    setIsAskBarOpen(false);

    if (wasPlayingBeforeAskRef.current && currentAudioRef.current) {
      currentAudioRef.current.playbackRate = playbackRateRef.current;
      currentAudioRef.current
        .play()
        .then(() => {
          startWatcher();
          setIsPlaying(true);
        })
        .catch(() => {});
    }
    wasPlayingBeforeAskRef.current = false;
  };

  const playNextQaSentence = async (myReqId) => {
    if (myReqId !== qaReqIdRef.current) return;
    const qState = qaQueueRef.current;

    if (qState.index >= qState.sentences.length) {
      qState.playing = false;
      if (qState.streamDone) {
        setSpeakingMsgId(null);
        setSpeakingQaSentenceIdx(-1);
      }
      return;
    }

    qState.playing = true;
    setSpeakingMsgId(qState.msgId);

    const currentIdx = qState.index;
    setSpeakingQaSentenceIdx((qState.baseIndex || 0) + currentIdx);

    try {
      const url = await qState.promises.get(currentIdx);
      if (myReqId !== qaReqIdRef.current) return;

      const audio = new Audio(url);
      audio.playbackRate = playbackRateRef.current;
      qaAudioRef.current = audio;

      audio.onended = () => {
        if (myReqId !== qaReqIdRef.current) return;
        qState.index = currentIdx + 1;
        playNextQaSentence(myReqId);
      };

      await audio.play();
    } catch {
      if (myReqId !== qaReqIdRef.current) return;
      qState.index = currentIdx + 1;
      playNextQaSentence(myReqId);
    }
  };

  const enqueueQaSentence = (msgId, sentenceText, myReqId) => {
    if (myReqId !== qaReqIdRef.current) return;
    const clean = (sentenceText || "").trim();
    if (!clean) return;

    const qState = qaQueueRef.current;
    qState.msgId = msgId;
    const idx = qState.sentences.length;
    qState.sentences.push(clean);

    const ttsPromise = fetch(`${API_BASE}/api/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: clean, voice: voiceRef.current }),
    }).then(async (res) => {
      if (!res.ok) throw new Error("Ses üretilemedi");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      qState.urls.push(url);
      return url;
    });

    qState.promises.set(idx, ttsPromise);

    if (!qState.playing) {
      playNextQaSentence(myReqId);
    }
  };

  const speakQaText = (msgId, text, startIndex = 0, forcePlay = false) => {
    if (!forcePlay && speakingMsgId === msgId) {
      stopQaAudio();
      return;
    }

    stopQaAudio();
    if (isPlaying && currentAudioRef.current) {
      currentAudioRef.current.pause();
      clearWatcher();
      setIsPlaying(false);
    }

    const myReqId = ++qaReqIdRef.current;
    const { ready } = splitQaSentences(text, true);
    if (!ready.length) return;

    const safeStart = Math.max(0, Math.min(startIndex, ready.length - 1));
    qaQueueRef.current.msgId = msgId;
    qaQueueRef.current.baseIndex = safeStart;
    qaQueueRef.current.streamDone = true;

    for (const s of ready.slice(safeStart)) {
      enqueueQaSentence(msgId, s, myReqId);
    }
  };

  const submitQuestion = async (customText) => {
    const q = (customText ?? askInput).trim();
    if (!q || isAsking) return;

    stopQaAudio();
    if (isPlaying && currentAudioRef.current) {
      currentAudioRef.current.pause();
      clearWatcher();
      setIsPlaying(false);
    }

    setMicError("");
    setAskInput("");
    setIsAsking(true);
    setOpenTab("qa");

    const idx = Math.max(0, activeIndexRef.current);
    const list = sentencesRef.current;
    const currentSentence = list[idx]?.text || "";
    const contextSentenceIndex = list[idx] ? idx : -1;
    const surroundingText = list
      .slice(Math.max(0, idx - 2), Math.min(list.length, idx + 3))
      .map((s) => s.text)
      .join(" ");

    const userMsg = {
      id: `u-${Date.now()}`,
      role: "user",
      text: q,
      contextSentenceIndex,
      contextSnippet: currentSentence
        ? currentSentence.length > 68
          ? `${currentSentence.slice(0, 68)}...`
          : currentSentence
        : "",
    };
    const historyToSend = qaMessages.slice(-4);
    setQaMessages((prev) => [...prev, userMsg]);

    const botId = `a-${Date.now()}`;
    const shouldSpeak = autoSpeakAnswer;
    const myReqId = ++qaReqIdRef.current;

    if (shouldSpeak) {
      qaQueueRef.current.msgId = botId;
      qaQueueRef.current.streamDone = false;
    }

    const controller = new AbortController();
    const fetchTimeout = setTimeout(() => controller.abort(), 20000);

    try {
      const res = await fetch(`${API_BASE}/api/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          question: q,
          currentSentence,
          surroundingText,
          lessonText: rawLessonTextRef.current,
          history: historyToSend,
        }),
      });

      const contentType = res.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Hoca yanıt veremedi.");
        const botMsg = { id: botId, role: "assistant", text: data.answer, question: q, contextSentenceIndex };
        setQaMessages((prev) => [...prev, botMsg]);
        if (shouldSpeak && data.answer) speakQaText(botId, data.answer);
        return;
      }

      if (!res.ok || !res.body) {
        throw new Error("Sunucudan yanıt alınamadı.");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let sseBuffer = "";
      let sentenceBuffer = "";
      let fullAnswer = "";
      let botCreated = false;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        sseBuffer += decoder.decode(value, { stream: true });
        const events = sseBuffer.split("\n\n");
        sseBuffer = events.pop() || "";

        for (const ev of events) {
          const line = ev.trim();
          if (!line.startsWith("data:")) continue;
          const payload = JSON.parse(line.slice(5).trim());

          if (payload.error) throw new Error(payload.error);

          if (payload.text) {
            fullAnswer += payload.text;
            sentenceBuffer += payload.text;

            if (!botCreated) {
              botCreated = true;
              setQaMessages((prev) => [
                ...prev,
                { id: botId, role: "assistant", text: fullAnswer, question: q, contextSentenceIndex },
              ]);
            } else {
              setQaMessages((prev) =>
                prev.map((m) => (m.id === botId ? { ...m, text: fullAnswer } : m))
              );
            }

            if (shouldSpeak) {
              const { ready, remaining } = splitQaSentences(sentenceBuffer, false);
              sentenceBuffer = remaining;
              for (const s of ready) {
                enqueueQaSentence(botId, s, myReqId);
              }
            }
          }

          if (payload.done && shouldSpeak) {
            const { ready } = splitQaSentences(sentenceBuffer, true);
            sentenceBuffer = "";
            for (const s of ready) {
              enqueueQaSentence(botId, s, myReqId);
            }
            qaQueueRef.current.streamDone = true;
            if (
              !qaQueueRef.current.playing &&
              qaQueueRef.current.index >= qaQueueRef.current.sentences.length
            ) {
              setSpeakingMsgId(null);
            }
          }
        }
      }

      if (!botCreated) {
        throw new Error("Hoca yanıt üretemedi, tekrar sorabilirsin.");
      }
    } catch (err) {
      qaQueueRef.current.streamDone = true;
      const errText =
        err.name === "AbortError"
          ? "Yanıt zaman aşımına uğradı. Tekrar sorabilirsin."
          : err.message || "Bağlantı sorunu oldu, tekrar sorabilirsin.";

      setQaMessages((prev) => [
        ...prev,
        { id: `e-${Date.now()}`, role: "assistant", text: errText },
      ]);
    } finally {
      clearTimeout(fetchTimeout);
      setIsAsking(false);
    }
  };

  // === MİKROFON KAYDI ===
  const toggleVoiceInput = async () => {
    setMicError("");

    if (isListeningMic) {
      recognitionRef.current?.finish?.();
      return;
    }

    if (!supportsSpeechRec) {
      setMicError("Bu tarayıcı mikrofon kaydını desteklemiyor.");
      return;
    }

    stopQaAudio();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredMime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : "";

      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      const chunks = [];
      let cancelled = false;

      const releaseTracks = () => {
        stream.getTracks().forEach((track) => track.stop());
      };

      recognitionRef.current = {
        stop: () => {
          cancelled = true;
          if (recorder.state !== "inactive") recorder.stop();
          releaseTracks();
        },
        finish: () => {
          cancelled = false;
          if (recorder.state !== "inactive") recorder.stop();
        },
      };

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      recorder.onstop = async () => {
        releaseTracks();
        setIsListeningMic(false);
        if (cancelled) return;

        const mimeType = recorder.mimeType || "audio/webm";
        const audioBlob = new Blob(chunks, { type: mimeType });

        if (audioBlob.size < 400) {
          setMicError("Ses çok kısa kaldı. Mikrofona bas, konuş ve bitince tekrar bas.");
          return;
        }

        setIsTranscribingMic(true);
        try {
          const formData = new FormData();
          const ext = mimeType.includes("mp4") ? "mp4" : "webm";
          formData.append("audio", audioBlob, `soru.${ext}`);

          const res = await fetch(`${API_BASE}/api/transcribe`, {
            method: "POST",
            body: formData,
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || "Ses yazıya çevrilemedi.");

          if (data.text) {
            setAskInput((prev) => (prev ? `${prev} ${data.text}` : data.text));
            askInputRef.current?.focus();
          }
        } catch (err) {
          setMicError(err.message || "Ses işlenirken hata oluştu.");
        } finally {
          setIsTranscribingMic(false);
        }
      };

      recorder.start();
      setIsListeningMic(true);
    } catch (err) {
      if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") {
        setMicError("Mikrofon izni kapalı. Adres çubuğunun solundaki simgeden mikrofona izin ver.");
      } else if (err.name === "NotFoundError") {
        setMicError("Bilgisayarda bağlı bir mikrofon bulunamadı.");
      } else {
        setMicError("Mikrofon başlatılamadı. Windows mikrofon izinlerini kontrol et.");
      }
    }
  };

  // === MİNİ SINAV (QUIZ) FONKSİYONLARI ===
  const generateQuiz = async () => {
    const sourceText =
      rawLessonTextRef.current || sentencesRef.current.map((s) => s.text).join(" ");
    if (!sourceText.trim() || isGeneratingQuiz) return;

    setQuizError("");
    setIsGeneratingQuiz(true);
    setQuizFinished(false);
    setQuizAnswers({});
    setQuizIndex(0);
    setPinnedQuizIds({});
    setMainView("lesson");
    setMindMapData(null);
    setMindMapError("");
    setIsGeneratingMindMap(false);

    try {
      const res = await fetch(`${API_BASE}/api/quiz`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lessonText: sourceText,
          count: quizCount,
          difficulty: quizDifficulty,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Sorular üretilemedi.");
      if (!Array.isArray(data.questions) || data.questions.length === 0) {
        throw new Error("Uygun soru üretilemedi, tekrar dene.");
      }

      setQuizQuestions(data.questions);
    } catch (err) {
      setQuizError(err.message || "Sınav hazırlanırken bir hata oluştu.");
    } finally {
      setIsGeneratingQuiz(false);
    }
  };

  const handleSelectQuizOption = (optionIdx) => {
    if (quizAnswers[quizIndex] !== undefined) return;
    setQuizAnswers((prev) => ({ ...prev, [quizIndex]: optionIdx }));
  };

  const jumpToQuizSource = (qItem) => {
    const list = sentencesRef.current;
    if (!list.length) return;

    const searchTerms = `${qItem.keyword || ""} ${qItem.question || ""}`
      .toLowerCase()
      .replace(/[^a-zçğıöşü0-9\s]/gi, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4);

    let bestIdx = 0;
    let bestScore = -1;

    list.forEach((s, idx) => {
      const lower = s.text.toLowerCase();
      let score = 0;
      if (qItem.keyword && lower.includes(qItem.keyword.toLowerCase())) {
        score += 5;
      }
      for (const term of searchTerms) {
        if (lower.includes(term)) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    });

    playSentenceByIndex(bestIdx);
  };

  const pinQuizToPostIt = (qItem, qIdx) => {
    if (pinnedQuizIds[qIdx]) return;
    const title = qItem.keyword || "Sınav Notu";
    const correctText = qItem.options[qItem.correctIndex] || "";
    setNotes((prev) => [
      {
        id: `quiz-pin-${Date.now()}`,
        title,
        body: `${correctText} — ${qItem.explanation}`,
      },
      ...prev,
    ]);
    setPinnedQuizIds((prev) => ({ ...prev, [qIdx]: true }));
  };

  const retryWrongQuestions = () => {
    const wrongOnes = quizQuestions.filter(
      (q, i) => quizAnswers[i] !== undefined && quizAnswers[i] !== q.correctIndex
    );
    if (!wrongOnes.length) return;
    setQuizQuestions(wrongOnes);
    setQuizAnswers({});
    setQuizIndex(0);
    setQuizFinished(false);
    setPinnedQuizIds({});
  };
  

  const pinAnswerToPostIt = (msg) => {
    if (pinnedMsgIds[msg.id]) return;
    const rawTitle = (msg.question || "Hoca Cevabı").replace(/[?]+$/, "").trim();
    const shortTitle = rawTitle.length > 34 ? `${rawTitle.slice(0, 34)}...` : rawTitle;

    setNotes((prev) => [
      {
        id: `qa-pin-${Date.now()}`,
        title: shortTitle,
        body: msg.text,
      },
      ...prev,
    ]);
    setPinnedMsgIds((prev) => ({ ...prev, [msg.id]: true }));
  };

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === "Escape" && isAskBarOpen) {
        closeRaiseHand();
        return;
      }
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (sentencesRef.current.length === 0) return;

      if (e.code === "Space") {
        e.preventDefault();
        togglePlayPause();
      } else if (e.code === "ArrowRight") {
        const next = activeIndexRef.current + 1;
        if (next < sentencesRef.current.length) playSentenceByIndex(next);
      } else if (e.code === "ArrowLeft") {
        const prev = activeIndexRef.current - 1;
        if (prev >= 0) playSentenceByIndex(prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const resetSession = () => {
    playRequestIdRef.current++;
    stopCurrentAudio();
    stopQaAudio();
    recognitionRef.current?.stop?.();
    audioCacheRef.current.forEach((entry) => URL.revokeObjectURL(entry.url));
    audioCacheRef.current.clear();
    inFlightRef.current.clear();

    sentencesRef.current = [];
    rawLessonTextRef.current = "";
    activeIndexRef.current = -1;
    waitingForNextRef.current = false;
    setBlocks([]);
    setNotes([]);
    setQaMessages([]);
    setPinnedMsgIds({});
    setQuizQuestions([]);
    setQuizAnswers({});
    setQuizIndex(0);
    setQuizFinished(false);
    setQuizError("");
    setPinnedQuizIds({});
    setIsAskBarOpen(false);
    setIsListeningMic(false);
    setIsTranscribingMic(false);
    setMicError("");
    setActiveSentenceId(null);
    setActiveIndex(-1);
    setIsPlaying(false);
    setIsBuffering(false);
    setErrorMsg("");
  };

  const processFile = async (file) => {
    if (!file) return;
    const allowed = [".pdf", ".docx", ".txt"];
    const lowerName = file.name.toLowerCase();
    if (!allowed.some((ext) => lowerName.endsWith(ext))) {
      setErrorMsg("Sadece .pdf, .docx ve .txt dosyaları yükleyebilirsin.");
      return;
    }

    resetSession();
    setFileName(file.name);
    setIsBusy(true);
    setStatusText("Not okunuyor...");

    try {
      const formData = new FormData();
      formData.append("file", file);

      const extractRes = await fetch(`${API_BASE}/api/extract`, {
        method: "POST",
        body: formData,
      });

      const extractData = await extractRes.json();
      if (!extractRes.ok) {
        throw new Error(extractData.error || "Dosya okunamadı.");
      }

      rawLessonTextRef.current = extractData.text || "";
      setStatusText("Hoca hazırlanıyor...");
      isStreamingRef.current = true;

      const sumRes = await fetch(`${API_BASE}/api/summarize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: extractData.text }),
      });

      if (!sumRes.ok || !sumRes.body) {
        throw new Error("Özet servisine bağlanılamadı.");
      }

      const reader = sumRes.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let sseBuffer = "";
      let textBuffer = "";
      let blockCounter = 0;
      let noteCounter = 0;
      let autoPlayTriggered = false;

      const pushParsedBlocks = (newItems) => {
        if (!newItems.length) return;
        const enriched = [];
        const newNotes = [];

        for (const item of newItems) {
          if (item.type === "note") {
            newNotes.push({
              id: `n-${Date.now()}-${noteCounter++}`,
              title: item.title,
              body: item.body,
            });
          } else if (item.type === "heading") {
            enriched.push({
              id: `h-${blockCounter++}`,
              type: "heading",
              text: item.text,
              firstSentenceIndex: sentencesRef.current.length,
            });
          } else {
            const sentenceObj = {
              id: `s-${sentencesRef.current.length}`,
              type: "sentence",
              sentenceIndex: sentencesRef.current.length,
              text: item.text,
            };
            sentencesRef.current.push(sentenceObj);
            enriched.push(sentenceObj);
          }
        }

        if (newNotes.length) setNotes((prev) => [...prev, ...newNotes]);
        if (enriched.length) setBlocks((prev) => [...prev, ...enriched]);

        if (!autoPlayTriggered && sentencesRef.current.length > 0) {
          autoPlayTriggered = true;
          playSentenceByIndex(0);
        } else if (
          waitingForNextRef.current &&
          activeIndexRef.current + 1 < sentencesRef.current.length
        ) {
          playSentenceByIndex(activeIndexRef.current + 1);
        } else if (activeIndexRef.current >= 0) {
          prefetchAhead(activeIndexRef.current, voiceRef.current);
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        sseBuffer += decoder.decode(value, { stream: true });
        const events = sseBuffer.split("\n\n");
        sseBuffer = events.pop() || "";

        for (const ev of events) {
          const line = ev.trim();
          if (!line.startsWith("data:")) continue;
          const payload = JSON.parse(line.slice(5).trim());

          if (payload.error) throw new Error(payload.error);
          if (payload.text) {
            textBuffer += payload.text;
            const { blocks: readyBlocks, remaining } = extractCompletedBlocks(textBuffer, false);
            textBuffer = remaining;
            pushParsedBlocks(readyBlocks);
          }
          if (payload.done) {
            const { blocks: finalBlocks } = extractCompletedBlocks(textBuffer, true);
            textBuffer = "";
            pushParsedBlocks(finalBlocks);
          }
        }
      }

      isStreamingRef.current = false;
      setStatusText("Ders hazır");
    } catch (err) {
      isStreamingRef.current = false;
      setErrorMsg(err.message || "Beklenmeyen bir hata oluştu.");
      setStatusText("Hata oluştu");
    } finally {
      setIsBusy(false);
    }
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    processFile(file);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (isBusy) return;
    const file = e.dataTransfer.files?.[0];
    processFile(file);
  };

  const handleVoiceChange = (newVoice) => {
    setVoice(newVoice);
    voiceRef.current = newVoice;
    if (activeIndexRef.current >= 0 && isPlaying) {
      playSentenceByIndex(activeIndexRef.current, newVoice);
    }
  };

  const handleAddManualNote = (e) => {
    e.preventDefault();
    if (!newNoteBody.trim()) return;
    setNotes((prev) => [
      {
        id: `manual-${Date.now()}`,
        title: newNoteTitle.trim() || "Benim Notum",
        body: newNoteBody.trim(),
      },
      ...prev,
    ]);
    setNewNoteTitle("");
    setNewNoteBody("");
    setShowNoteForm(false);
  };

  const handleDeleteNote = (id) => {
    setNotes((prev) => prev.filter((n) => n.id !== id));
  };

  const chapters = blocks.filter((b) => b.type === "heading");
  let runningListStep = 0;
  const decoratedBlocks = blocks.map((block) => {
    if (block.type !== "sentence") {
      runningListStep = 0;
      return block;
    }
    const listMeta = parseListSentence(block.text, runningListStep);
    if (listMeta) {
      runningListStep = typeof listMeta.step === "number" ? listMeta.step : 0;
      return { ...block, listMeta };
    }
    runningListStep = 0;
    return block;
  });
  const totalSentences = sentencesRef.current.length;
  const progressPercent =
    totalSentences > 0 && activeIndex >= 0
      ? Math.round(((activeIndex + 1) / totalSentences) * 100)
      : 0;

  const estMinutes = Math.max(1, Math.round((totalSentences * 4.2) / 60 / playbackRate));
  const currentSentenceText =
    activeIndex >= 0 ? sentencesRef.current[activeIndex]?.text || "" : "";
  const qaAnswerCount = qaMessages.filter((m) => m.role === "assistant").length;

  // Quiz hesaplamaları
  const quizCorrectCount = quizQuestions.reduce(
    (acc, q, idx) => (quizAnswers[idx] === q.correctIndex ? acc + 1 : acc),
    0
  );
  const quizWrongCount = Object.keys(quizAnswers).length - quizCorrectCount;
  const currentQuizItem = quizQuestions[quizIndex];
  const currentQuizSelected = quizAnswers[quizIndex];
  const quizScorePercent =
    quizQuestions.length > 0 ? Math.round((quizCorrectCount / quizQuestions.length) * 100) : 0;

  const quizFeedbackText =
    quizScorePercent === 100
      ? "Tam isabet! Bu konudan vizede AA cepte görünüyor."
      : quizScorePercent >= 70
      ? "Gayet sağlam gidiyorsun, birkaç ufak detaya göz atman yeter."
      : quizScorePercent >= 40
      ? "Fena değil ama yanlış yaptığın soruların ders kısımlarını bir kez daha dinle."
      : "Burası biraz karışmış; yanlışları tekrar çözüp Post-it'e atalım.";
// === ZİHİN HARİTASI (POST-İT AİLE AĞACI) ===
  const generateMindMap = async () => {
    const sourceText =
      rawLessonTextRef.current || sentencesRef.current.map((s) => s.text).join(" ");
    if (!sourceText.trim() || isGeneratingMindMap) return;

    setMindMapError("");
    setIsGeneratingMindMap(true);

    try {
      const res = await fetch(`${API_BASE}/api/mindmap`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lessonText: sourceText }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Zihin haritası üretilemedi.");
      if (!data.mindMap) throw new Error("Uygun kavram ağacı oluşturulamadı.");

      setMindMapData(data.mindMap);
    } catch (err) {
      setMindMapError(err.message || "Zihin haritası hazırlanırken hata oluştu.");
    } finally {
      setIsGeneratingMindMap(false);
    }
  };

  const openMindMapTab = () => {
    setMainView("mindmap");
    if (
      !mindMapData &&
      !isGeneratingMindMap &&
      (rawLessonTextRef.current || sentencesRef.current.length > 0)
    ) {
      generateMindMap();
    }
  };

  const listenMindMapNode = (node) => {
    const list = sentencesRef.current;
    setMainView("lesson");
    if (!list.length) return;

    const terms = `${node.keyword || ""} ${node.title || ""}`
      .toLowerCase()
      .replace(/[^a-zçğıöşü0-9\s]/gi, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4);

    let bestIdx = 0;
    let bestScore = -1;

    list.forEach((s, idx) => {
      const lower = s.text.toLowerCase();
      let score = 0;
      if (node.keyword && lower.includes(node.keyword.toLowerCase())) score += 6;
      if (node.title && lower.includes(node.title.toLowerCase())) score += 5;
      for (const t of terms) {
        if (lower.includes(t)) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    });

    setTimeout(() => playSentenceByIndex(bestIdx), 80);
  };

  const askMindMapNode = (node) => {
    submitQuestion(
      `"${node.title}" kavramını ve bu dersteki yerini günlük hayattan kısa bir örnekle açıklar mısın?`
    );
  };
  // === TÜM DERSİ TEK MP3 OLARAK İNDİRME ===
  const downloadLessonMp3 = async () => {
    const list = sentencesRef.current;
    if (!list.length || isExportingAudio) return;

    setIsExportingAudio(true);
    setErrorMsg("");

    try {
      const lessonTitle =
        mindMapData?.title ||
        blocks.find((b) => b.type === "heading")?.text ||
        "akilli-hoca-ders";

      const res = await fetch(`${API_BASE}/api/tts/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sentences: list.map((s) => s.text),
          voice,
          title: lessonTitle,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || "MP3 oluşturulamadı.");
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const safeName = String(lessonTitle)
        .toLowerCase()
        .replace(/[^a-z0-9çğıöşü]+/gi, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 50);

      const link = document.createElement("a");
      link.href = url;
      link.download = `${safeName || "akilli-hoca-ders"}.mp3`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      setErrorMsg(err.message || "Ses dosyası indirilirken bir hata oluştu.");
    } finally {
      setIsExportingAudio(false);
    }
  };
  return (
    <div className="app-shell" data-theme={theme}>
      {/* ÜST BAR */}
      <header className="topbar">
<div className="brand" style={{ display: "flex", alignItems: "center", gap: "10px", userSelect: "none" }}>
  <svg width="42" height="40" viewBox="0 0 110 100" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="ClariFeynCapGrad" x1="15%" y1="90%" x2="85%" y2="10%">
        <stop offset="0%" stopColor="#1D4ED8" />
        <stop offset="50%" stopColor="#06B6D4" />
        <stop offset="100%" stopColor="#2DD4BF" />
      </linearGradient>
    </defs>
    {/* Mezuniyet Kepi */}
    <path d="M14 34 L54 16 L94 34 L54 48 Z" stroke="url(#ClariFeynCapGrad)" strokeWidth="4.4" strokeLinejoin="round" />
    <path d="M28 40 V54 C36 50 43 49 47 49" stroke="url(#ClariFeynCapGrad)" strokeWidth="4" strokeLinecap="round" />
    <path d="M80 40 V54 C72 50 65 49 61 49" stroke="url(#ClariFeynCapGrad)" strokeWidth="4" strokeLinecap="round" />
    {/* Püskül */}
    <path d="M89 36 V55" stroke="url(#ClariFeynCapGrad)" strokeWidth="3.6" strokeLinecap="round" />
    <path d="M89 54 L85.5 65 H92.5 Z" fill="url(#ClariFeynCapGrad)" />
    {/* Ses Dalgaları */}
    <rect x="26" y="58" width="3.6" height="8" rx="1.8" fill="url(#ClariFeynCapGrad)" />
    <rect x="32.2" y="53" width="3.6" height="18" rx="1.8" fill="url(#ClariFeynCapGrad)" />
    <rect x="38.4" y="47" width="3.6" height="30" rx="1.8" fill="url(#ClariFeynCapGrad)" />
    <rect x="44.6" y="40" width="3.6" height="44" rx="1.8" fill="url(#ClariFeynCapGrad)" />
    <rect x="50.8" y="34" width="3.6" height="56" rx="1.8" fill="url(#ClariFeynCapGrad)" />
    <rect x="57" y="39" width="3.6" height="46" rx="1.8" fill="url(#ClariFeynCapGrad)" />
    <rect x="63.2" y="45" width="3.6" height="34" rx="1.8" fill="url(#ClariFeynCapGrad)" />
    <rect x="69.4" y="50" width="3.6" height="24" rx="1.8" fill="url(#ClariFeynCapGrad)" />
    <rect x="75.6" y="54" width="3.6" height="16" rx="1.8" fill="url(#ClariFeynCapGrad)" />
    <rect x="81.8" y="58" width="3.6" height="8" rx="1.8" fill="url(#ClariFeynCapGrad)" />
  </svg>

  <span style={{ fontSize: "1.5rem", fontWeight: 700, letterSpacing: "-0.02em", lineHeight: 1 }}>
    <span style={{ color: "#18B6D9" }}>Fey</span>
    <span style={{ color: "currentColor" }}>Mind</span>
  </span>
</div>

<button
  type="button"
  onClick={handleOpenFeynman}
  style={{
    display: "inline-flex",
    alignItems: "center",
    gap: "7px",
    padding: "8px 14px",
    borderRadius: "10px",
    border: "none",
    cursor: "pointer",
    fontWeight: 700,
    fontSize: "0.86rem",
    color: "#FFFFFF",
    background: "linear-gradient(135deg, #1D4ED8, #06B6D4)",
    boxShadow: "0 4px 12px rgba(6, 182, 212, 0.28)",
    whiteSpace: "nowrap",
  }}
>
  🎓 Feyman Modu
</button>

        {totalSentences > 0 && (
          <div className="workspace-tabs" role="tablist" aria-label="Çalışma Görünümü">
            <button
              type="button"
              role="tab"
              aria-selected={mainView === "lesson"}
              className={`workspace-tab-btn ${mainView === "lesson" ? "active" : ""}`}
              onClick={() => setMainView("lesson")}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
              </svg>
              Ders Metni
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={mainView === "mindmap"}
              className={`workspace-tab-btn ${mainView === "mindmap" ? "active" : ""}`}
              onClick={openMindMapTab}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <rect x="9" y="3" width="6" height="5" rx="1.5" />
                <rect x="2" y="16" width="6" height="5" rx="1.5" />
                <rect x="16" y="16" width="6" height="5" rx="1.5" />
                <path d="M12 8v4M5 16v-2a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v2" />
              </svg>
              Zihin Haritası
              {mindMapData && <span className="workspace-tab-dot" />}
            </button>
          </div>
        )}        
        <div className="topbar-right">
          {totalSentences > 0 && (
            <button
              type="button"
              className="mp3-download-btn"
              disabled={isExportingAudio}
              title="Tüm dersi tek MP3 dosyası olarak indir"
              onClick={downloadLessonMp3}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              {isExportingAudio ? "MP3 Hazırlanıyor..." : "MP3 İndir"}
            </button>
          )}
          
          <span className={`status-pill ${isBusy || isPlaying ? "active" : ""}`}>
            <span className="status-dot" />
            {isPlaying ? `%${progressPercent}` : statusText}
          </span>

          <select
            className="top-select"
            value={playbackRate}
            onChange={(e) => setPlaybackRate(Number(e.target.value))}
            title="Konuşma Hızı"
          >
            {SPEEDS.map((spd) => (
              <option key={spd} value={spd}>
                {spd}x
              </option>
            ))}
          </select>

          <select
            className="top-select"
            value={voice}
            onChange={(e) => handleVoiceChange(e.target.value)}
            title="Hoca Sesi"
          >
            {VOICES.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </select>

          <button
            className="icon-pill-btn"
            title={theme === "light" ? "Gece Modu" : "Gündüz Modu"}
            onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
          >
            {theme === "light" ? (
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            ) : (
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <circle cx="12" cy="12" r="5" />
                <path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
              </svg>
            )}
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx,.txt"
            style={{ display: "none" }}
            onChange={handleFileChange}
          />
          <button
            className="upload-btn"
            disabled={isBusy}
            onClick={() => fileInputRef.current?.click()}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            {isBusy ? "Hazırlanıyor..." : "Ders Yükle"}
          </button>
        </div>
      </header>

      {/* ANA ALAN */}
      <div className="workspace">
        <nav className="nav-rail" aria-label="Yan Menü">
          <button
            className={`rail-btn ${openTab === "chapters" ? "active" : ""}`}
            title="Bölüm Haritası"
            onClick={() => toggleLeftTab("chapters")}
          >
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
              <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
            </svg>
            {chapters.length > 0 && (
              <span className="rail-badge indigo">{chapters.length}</span>
            )}
          </button>

          <button
            className={`rail-btn ${openTab === "notes" ? "active" : ""}`}
            title="Önemli Terimler & Post-it"
            onClick={() => toggleLeftTab("notes")}
          >
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
              <path d="M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z" />
            </svg>
            {notes.length > 0 && (
              <span className="rail-badge amber">{notes.length}</span>
            )}
          </button>

          <button
            className={`rail-btn ${openTab === "qa" ? "active" : ""}`}
            title="Soru & Cevaplar"
            onClick={() => toggleLeftTab("qa")}
          >
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
            {qaAnswerCount > 0 && (
              <span className="rail-badge">{qaAnswerCount}</span>
            )}
          </button>

          <button
            className={`rail-btn ${openTab === "quiz" ? "active" : ""}`}
            title="Mini Sınav (Quiz)"
            onClick={() => toggleLeftTab("quiz")}
          >
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 11l3 3L22 4" />
              <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
            </svg>
            {quizQuestions.length > 0 && (
              <span className="rail-badge emerald">{quizQuestions.length}</span>
            )}
          </button>
        </nav>

        {openTab && (
          <aside className="side-drawer">
            {/* 1. BÖLÜMLER */}
            {openTab === "chapters" && (
              <>
                <div className="drawer-header">
                  <div className="drawer-title-group">
                    <h3>Bölüm Haritası</h3>
                    <span>{chapters.length} konu başlığı</span>
                  </div>
                  <button className="drawer-close-btn" onClick={() => setOpenTab(null)}>
                    ✕
                  </button>
                </div>
                <div className="drawer-body">
                  {chapters.length === 0 ? (
                    <p className="drawer-empty">
                      Ders notu yüklendiğinde konu başlıkları burada listelenir.
                    </p>
                  ) : (
                    chapters.map((ch, idx) => {
                      const nextChapterStart = chapters[idx + 1]?.firstSentenceIndex ?? Infinity;
                      const isCurrent =
                        activeIndex >= ch.firstSentenceIndex && activeIndex < nextChapterStart;
                      const isPassed = activeIndex >= nextChapterStart;

                      return (
                        <button
                          key={ch.id}
                          className={`chapter-btn ${isCurrent ? "active" : ""} ${isPassed ? "done" : ""}`}
                          onClick={() => playSentenceByIndex(ch.firstSentenceIndex)}
                        >
                          <span className="chapter-num">{isPassed ? "✓" : idx + 1}</span>
                          <span>{ch.text}</span>
                        </button>
                      );
                    })
                  )}
                </div>
              </>
            )}

            {/* 2. POST-IT */}
            {openTab === "notes" && (
              <>
                <div className="drawer-header">
                  <div className="drawer-title-group">
                    <h3>Post-it Notları</h3>
                    <span>Sınav için kritik terimler</span>
                  </div>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <button
                      className="add-note-btn"
                      onClick={() => setShowNoteForm((prev) => !prev)}
                    >
                      {showNoteForm ? "Vazgeç" : "+ Ekle"}
                    </button>
                    <button className="drawer-close-btn" onClick={() => setOpenTab(null)}>
                      ✕
                    </button>
                  </div>
                </div>
                <div className="drawer-body">
                  {showNoteForm && (
                    <form className="manual-note-form" onSubmit={handleAddManualNote}>
                      <input
                        type="text"
                        placeholder="Terim / Başlık"
                        value={newNoteTitle}
                        onChange={(e) => setNewNoteTitle(e.target.value)}
                      />
                      <textarea
                        rows={2}
                        placeholder="Unutmaman gereken notu yaz..."
                        value={newNoteBody}
                        onChange={(e) => setNewNoteBody(e.target.value)}
                      />
                      <button type="submit">Yapıştır</button>
                    </form>
                  )}

                  {notes.length === 0 ? (
                    <p className="drawer-empty">
                      Ders akarken önemli kavramlar otomatik buraya yapışır. İstersen yukarıdan kendi notunu da ekleyebilirsin.
                    </p>
                  ) : (
                    <div className="postit-list">
                      {notes.map((note, idx) => (
                        <div key={note.id} className={`postit-card color-${idx % 4}`}>
                          <div className="postit-header">
                            <span className="postit-title">{note.title}</span>
                            <button
                              className="postit-delete"
                              title="Kaldır"
                              onClick={() => handleDeleteNote(note.id)}
                            >
                              ×
                            </button>
                          </div>
                          <p className="postit-body">{note.body}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}

            {/* 3. SORU & CEVAP */}
            {openTab === "qa" && (
              <>
                <div className="drawer-header">
                  <div className="drawer-title-group">
                    <h3>Soru & Cevap</h3>
                    <span>El Kaldır sohbetlerin burada birikir</span>
                  </div>
                  <button className="drawer-close-btn" onClick={() => setOpenTab(null)}>
                    ✕
                  </button>
                </div>

                <div className="qa-toolbar">
                  <label>
                    <input
                      type="checkbox"
                      checked={autoSpeakAnswer}
                      onChange={(e) => setAutoSpeakAnswer(e.target.checked)}
                    />
                    Cevabı otomatik seslendir
                  </label>
                  {speakingMsgId && (
                    <button className="bubble-action-btn" onClick={stopQaAudio}>
                      Sesi Sustur
                    </button>
                  )}
                </div>

                <div className="drawer-body">
                  {qaMessages.length === 0 && !isAsking ? (
                    <p className="drawer-empty">
                      Henüz soru sormadın. Alttaki <strong>El Kaldır</strong> butonuna basıp hocaya soru sorduğunda cevaplar burada görünecek.
                    </p>
                  ) : (
                    <div className="qa-list">
                      {qaMessages.map((msg) => {
                        const qaSentences =
                          msg.role === "assistant"
                            ? splitQaSentences(msg.text, true).ready
                            : [];

                        return (
                          <div key={msg.id} className={`chat-bubble ${msg.role}`}>
                            <div className="bubble-role">
                              {msg.role === "user" ? "Sen" : "ClariFeyn"}
                            </div>

                            {msg.role === "assistant" && qaSentences.length > 0 ? (
                              <div className="qa-sentence-group">
                                {qaSentences.map((sentence, sIdx) => {
                                  const isSpoken =
                                    speakingMsgId === msg.id &&
                                    speakingQaSentenceIdx === sIdx;
                                  const isPassed =
                                    speakingMsgId === msg.id &&
                                    speakingQaSentenceIdx > -1 &&
                                    sIdx < speakingQaSentenceIdx;

                                  return (
                                    <span
                                      key={sIdx}
                                      className={`qa-sentence ${
                                        isSpoken ? "active" : ""
                                      } ${isPassed ? "passed" : ""}`}
                                      title="Bu cümleden dinle"
                                      onClick={() => {
                                        if (!isAsking) {
                                          speakQaText(msg.id, msg.text, sIdx, true);
                                        }
                                      }}
                                    >
                                      {sentence}{" "}
                                    </span>
                                  );
                                })}
                              </div>
                            ) : (
                              <div>{msg.text}</div>
                            )}

                            {msg.contextSnippet && (
                              <button
                                type="button"
                                className="bubble-context-tag clickable"
                                title="Dersteki bu cümleye git"
                                disabled={!(msg.contextSentenceIndex >= 0)}
                                onClick={() => {
                                  if (msg.contextSentenceIndex >= 0) {
                                    playSentenceByIndex(msg.contextSentenceIndex);
                                  }
                                }}
                              >
                                “{msg.contextSnippet}” üzerine ↗
                              </button>
                            )}

                            {msg.role === "assistant" && (
                              <div className="bubble-actions">
                                <button
                                  className="bubble-action-btn"
                                  onClick={() => speakQaText(msg.id, msg.text)}
                                >
                                  {speakingMsgId === msg.id ? "Sustur" : "Sesli Dinle"}
                                </button>
                                {totalSentences > 0 && (
                                  <button
                                    className="bubble-action-btn"
                                    title="Kaldığın yerden derse devam et"
                                    onClick={() =>
                                      resumeLessonFromPause(msg.contextSentenceIndex)
                                    }
                                  >
                                    Derse Git
                                  </button>
                                )}
                                <button
                                  className={`bubble-action-btn ${
                                    pinnedMsgIds[msg.id] ? "pinned" : ""
                                  }`}
                                  onClick={() => pinAnswerToPostIt(msg)}
                                >
                                  {pinnedMsgIds[msg.id] ? "Post-it'te ✓" : "Post-it'e At"}
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}

                      {isAsking && qaMessages[qaMessages.length - 1]?.role !== "assistant" && (
                        <div className="chat-bubble assistant">
                          <div className="bubble-role">Akıllı Hoca</div>
                          <div>Hoca sorunu yanıtlıyor...</div>
                        </div>
                      )}
                      <div ref={qaEndRef} />
                    </div>
                  )}
                </div>
              </>
            )}

            {/* 4. MİNİ SINAV (QUIZ) */}
            {openTab === "quiz" && (
              <>
                <div className="drawer-header">
                  <div className="drawer-title-group">
                    <h3>Mini Sınav</h3>
                    <span>Ders notundan otomatik test</span>
                  </div>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    {quizQuestions.length > 0 && !isGeneratingQuiz && (
                      <button
                        className="bubble-action-btn"
                        title="Ayarlara dön"
                        onClick={() => {
                          setQuizQuestions([]);
                          setQuizAnswers({});
                          setQuizFinished(false);
                          setQuizError("");
                        }}
                      >
                        Yeni
                      </button>
                    )}
                    <button className="drawer-close-btn" onClick={() => setOpenTab(null)}>
                      ✕
                    </button>
                  </div>
                </div>

                <div className="drawer-body">
                  {totalSentences === 0 ? (
                    <p className="drawer-empty">
                      Mini sınav oluşturmak için önce bir ders notu (PDF, DOCX veya TXT) yükle.
                    </p>
                  ) : quizQuestions.length === 0 ? (
                    <div className="quiz-setup-box">
                      <div>
                        <div className="quiz-label">Zorluk Seviyesi</div>
                        <div className="quiz-pill-group">
                          {QUIZ_DIFFICULTIES.map((d) => (
                            <button
                              key={d.id}
                              className={`quiz-pill ${quizDifficulty === d.id ? "active" : ""}`}
                              onClick={() => setQuizDifficulty(d.id)}
                            >
                              {d.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="quiz-label">Soru Sayısı</div>
                        <div className="quiz-pill-group">
                          {[5, 8].map((num) => (
                            <button
                              key={num}
                              className={`quiz-pill ${quizCount === num ? "active" : ""}`}
                              onClick={() => setQuizCount(num)}
                            >
                              {num} Soru
                            </button>
                          ))}
                        </div>
                      </div>

                      {quizError && <div className="mic-error-msg">{quizError}</div>}

                      <button
                        className="quiz-start-btn"
                        disabled={isGeneratingQuiz}
                        onClick={generateQuiz}
                      >
                        {isGeneratingQuiz
                          ? "Hoca soruları hazırlıyor..."
                          : "Mini Sınavı Başlat"}
                      </button>
                    </div>
                  ) : quizFinished ? (
                    <div className="quiz-summary-card">
                      <div className="quiz-summary-score">%{quizScorePercent}</div>
                      <div className="quiz-score-chips" style={{ justifyContent: "center", marginBottom: 10 }}>
                        <span className="quiz-score-chip ok">{quizCorrectCount} Doğru</span>
                        <span className="quiz-score-chip bad">{quizWrongCount} Yanlış</span>
                      </div>
                      <p className="quiz-summary-sub">{quizFeedbackText}</p>

                      <div className="quiz-summary-actions">
                        {quizWrongCount > 0 && (
                          <button className="quiz-start-btn" onClick={retryWrongQuestions}>
                            Yanlışları Tekrar Çöz ({quizWrongCount})
                          </button>
                        )}
                        <button
                          className="quiz-secondary-btn"
                          disabled={isGeneratingQuiz}
                          onClick={generateQuiz}
                        >
                          {isGeneratingQuiz ? "Hazırlanıyor..." : "Yeni Sorular Üret"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    currentQuizItem && (
                      <div>
                        <div className="quiz-topbar">
                          <span>
                            Soru {quizIndex + 1} / {quizQuestions.length}
                          </span>
                          <div className="quiz-score-chips">
                            <span className="quiz-score-chip ok">✓ {quizCorrectCount}</span>
                            <span className="quiz-score-chip bad">✕ {quizWrongCount}</span>
                          </div>
                        </div>

                        <div className="quiz-mini-progress">
                          <div
                            className="quiz-mini-progress-fill"
                            style={{
                              width: `${Math.round(((quizIndex + 1) / quizQuestions.length) * 100)}%`,
                            }}
                          />
                        </div>

                        <div className="quiz-question-card">{currentQuizItem.question}</div>

                        <div className="quiz-options">
                          {currentQuizItem.options.map((opt, idx) => {
                            const isAnswered = currentQuizSelected !== undefined;
                            const isSelected = currentQuizSelected === idx;
                            const isCorrect = idx === currentQuizItem.correctIndex;

                            let stateClass = "";
                            if (isAnswered) {
                              if (isCorrect) stateClass = "correct";
                              else if (isSelected) stateClass = "wrong";
                              else stateClass = "muted";
                            }

                            return (
                              <button
                                key={idx}
                                className={`quiz-option-btn ${stateClass}`}
                                disabled={isAnswered}
                                onClick={() => handleSelectQuizOption(idx)}
                              >
                                <span className="quiz-option-letter">
                                  {OPTION_LETTERS[idx]}
                                </span>
                                <span>{opt}</span>
                              </button>
                            );
                          })}
                        </div>

                        {currentQuizSelected !== undefined && (
                          <>
                            <div className="quiz-explanation">
                              <strong>
                                {currentQuizSelected === currentQuizItem.correctIndex
                                  ? "Doğru Cevap!"
                                  : "Hoca Açıklaması"}
                              </strong>
                              <div>{currentQuizItem.explanation}</div>
                              <div className="quiz-exp-actions">
                                <button
                                  className="bubble-action-btn"
                                  onClick={() => jumpToQuizSource(currentQuizItem)}
                                >
                                  İlgili Cümleye Git
                                </button>
                                <button
                                  className={`bubble-action-btn ${
                                    pinnedQuizIds[quizIndex] ? "pinned" : ""
                                  }`}
                                  onClick={() => pinQuizToPostIt(currentQuizItem, quizIndex)}
                                >
                                  {pinnedQuizIds[quizIndex] ? "Post-it'te ✓" : "Post-it'e At"}
                                </button>
                              </div>
                            </div>

                            <div className="quiz-nav-row">
                              <button
                                className="quiz-start-btn"
                                onClick={() => {
                                  if (quizIndex + 1 < quizQuestions.length) {
                                    setQuizIndex((i) => i + 1);
                                  } else {
                                    setQuizFinished(true);
                                  }
                                }}
                              >
                                {quizIndex + 1 < quizQuestions.length
                                  ? "Sonraki Soru →"
                                  : "Sonucu Gör"}
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    )
                  )}
                </div>
              </>
            )}
          </aside>
        )}

        <main className="reader-area">
          {errorMsg && <div className="error-banner">{errorMsg}</div>}

          {mainView === "mindmap" ? (
            <MindMapWall
              data={mindMapData}
              isLoading={isGeneratingMindMap}
              error={mindMapError}
              hasLesson={totalSentences > 0}
              onGenerate={generateMindMap}
              onListenNode={listenMindMapNode}
              onAskNode={askMindMapNode}
              onBackToLesson={() => setMainView("lesson")}
            />
          ) : blocks.length === 0 ? (
            <div
              className={`hero-dropzone ${isDragging ? "dragging" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
            >
             <div style={{ display: "flex", justifyContent: "center", alignItems: "center", margin: "0 auto 16px" }}>
  <svg width="78" height="74" viewBox="10 8 88 88" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="ClariFeynHeroGrad" x1="15%" y1="90%" x2="85%" y2="10%">
        <stop offset="0%" stopColor="#1D4ED8" />
        <stop offset="50%" stopColor="#06B6D4" />
        <stop offset="100%" stopColor="#2DD4BF" />
      </linearGradient>
    </defs>
    {/* Mezuniyet Kepi */}
    <path d="M14 34 L54 16 L94 34 L54 48 Z" fill="none" stroke="url(#ClariFeynHeroGrad)" strokeWidth="4.4" strokeLinejoin="round" />
    <path d="M28 40 V54 C36 50 43 49 47 49" fill="none" stroke="url(#ClariFeynHeroGrad)" strokeWidth="4" strokeLinecap="round" />
    <path d="M80 40 V54 C72 50 65 49 61 49" fill="none" stroke="url(#ClariFeynHeroGrad)" strokeWidth="4" strokeLinecap="round" />
    {/* Püskül */}
    <path d="M89 36 V55" fill="none" stroke="url(#ClariFeynHeroGrad)" strokeWidth="3.6" strokeLinecap="round" />
    <path d="M89 54 L85.5 65 H92.5 Z" fill="url(#ClariFeynHeroGrad)" />
    {/* Ses Dalgaları */}
    <rect x="26" y="58" width="3.6" height="8" rx="1.8" fill="url(#ClariFeynHeroGrad)" />
    <rect x="32.2" y="53" width="3.6" height="18" rx="1.8" fill="url(#ClariFeynHeroGrad)" />
    <rect x="38.4" y="47" width="3.6" height="30" rx="1.8" fill="url(#ClariFeynHeroGrad)" />
    <rect x="44.6" y="40" width="3.6" height="44" rx="1.8" fill="url(#ClariFeynHeroGrad)" />
    <rect x="50.8" y="34" width="3.6" height="56" rx="1.8" fill="url(#ClariFeynHeroGrad)" />
    <rect x="57" y="39" width="3.6" height="46" rx="1.8" fill="url(#ClariFeynHeroGrad)" />
    <rect x="63.2" y="45" width="3.6" height="34" rx="1.8" fill="url(#ClariFeynHeroGrad)" />
    <rect x="69.4" y="50" width="3.6" height="24" rx="1.8" fill="url(#ClariFeynHeroGrad)" />
    <rect x="75.6" y="54" width="3.6" height="16" rx="1.8" fill="url(#ClariFeynHeroGrad)" />
    <rect x="81.8" y="58" width="3.6" height="8" rx="1.8" fill="url(#ClariFeynHeroGrad)" />
  </svg>
</div>

              <h2>
                Sıkıcı Notları <span className="hero-gradient-text">Canlı Derse</span> Çevir
              </h2>
              <p>
                PDF, DOCX veya TXT dosyanı bırak; ClariFeyn bol örnekli ve esprili biçimde anlatsın. İstediğin cümleye tıkla, el kaldırıp sor veya mini sınavla kendini test et.
              </p>

              <div className="feature-chips">
                <span className="feature-chip purple">Tıkla-Dinle Metin</span>
                <span className="feature-chip pink">El Kaldır Soru-Cevap</span>
                <span className="feature-chip teal">Otomatik Mini Sınav</span>
              </div>

              <button
                className="upload-btn"
                style={{ padding: "13px 26px", fontSize: "15px" }}
                disabled={isBusy}
                onClick={() => fileInputRef.current?.click()}
              >
                Ders Notu Seç (.pdf / .docx / .txt)
              </button>
              <div className="drop-hint">veya dosyanı doğrudan buraya sürükle</div>
            </div>
          ) : (
            <article className="reader-card">
              <div className="lesson-banner">
                <div className="lesson-banner-top">
                  <div>
                    <h2>{fileName}</h2>
                    <div className="lesson-stats">
                      <span className="stat-pill">{chapters.length} Bölüm</span>
                      <span className="stat-pill">{totalSentences} Cümle</span>
                      <span className="stat-pill">~{estMinutes} dk ({playbackRate}x)</span>
                    </div>
                  </div>
                  <span className="stat-pill" style={{ fontSize: "13.5px", padding: "6px 13px" }}>
                    %{progressPercent}
                  </span>
                </div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${progressPercent}%` }} />
                </div>
              </div>

              <div className="lesson-body">
                <div className="sentence-list">
                  {decoratedBlocks.map((block) => {
                    if (block.type === "heading") {
                      return (
                        <h3 key={block.id} className="section-heading">
                          {block.text}
                        </h3>
                      );
                    }

                    const isActive = activeSentenceId === block.id;
                    const isPassed = block.sentenceIndex < activeIndex;
                    const listMeta = block.listMeta;

                    return (
                      <div
                        key={block.id}
                        id={block.id}
                        className={`sentence-item ${listMeta ? "list-card" : ""} ${
                          isActive ? "active" : isPassed ? "passed" : ""
                        }`}
                        onClick={() => playSentenceByIndex(block.sentenceIndex)}
                      >
                        {listMeta ? (
                          <>
                            <span className="list-step-badge">
                              {isPassed ? "✓" : listMeta.step}
                            </span>
                            <span className="list-card-text">
                              {listMeta.lead && (
                                <span className="list-card-lead">{listMeta.lead}</span>
                              )}
                              {listMeta.rest}
                            </span>
                            {isActive && (
                              <span className={`eq-bars ${isPlaying ? "playing" : ""}`}>
                                <span />
                                <span />
                                <span />
                              </span>
                            )}
                          </>
                        ) : (
                          <>
                            {isActive && (
                              <span className={`eq-bars ${isPlaying ? "playing" : ""}`}>
                                <span />
                                <span />
                                <span />
                              </span>
                            )}
                            <span>{block.text}</span>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </article>
          )}
        </main>
      </div>

      {/* SOL ALT: SADE ÇALIŞTIRMA KONTROLÜ */}
      {totalSentences > 0 && (
        <div className="mini-player-fab">
          <button
            className="play-fab"
            title="Oynat / Duraklat (Boşluk)"
            onClick={togglePlayPause}
          >
            {isBuffering ? (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8">
                <circle cx="12" cy="12" r="9" strokeOpacity="0.3" />
                <path d="M21 12a9 9 0 0 0-9-9" />
              </svg>
            ) : isPlaying ? (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                <rect x="6" y="5" width="4" height="14" rx="1.2" />
                <rect x="14" y="5" width="4" height="14" rx="1.2" />
              </svg>
            ) : (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" style={{ marginLeft: 2 }}>
                <polygon points="6 4 20 12 6 20 6 4" />
              </svg>
            )}
          </button>

          <button
            className="mini-step-btn"
            title="Önceki cümle"
            disabled={activeIndex <= 0}
            onClick={() => playSentenceByIndex(activeIndex - 1)}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
              <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
            </svg>
          </button>

          <button
            className="mini-step-btn"
            title="Sonraki cümle"
            disabled={activeIndex < 0 || activeIndex >= totalSentences - 1}
            onClick={() => playSentenceByIndex(activeIndex + 1)}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
              <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" />
            </svg>
          </button>
        </div>
      )}

      {/* ALT ORTA: EL KALDIR BUTONU & SORU KUTUSU */}
      {totalSentences > 0 && (
        <div className="center-ask-anchor">
          {!isAskBarOpen ? (
            <button className="raise-hand-pill" onClick={openRaiseHand}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 11V6a2 2 0 0 0-4 0v4" />
                <path d="M14 10V4a2 2 0 0 0-4 0v6" />
                <path d="M10 10.5V6a2 2 0 0 0-4 0v8" />
                <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
              </svg>
              El Kaldır • Hocaya Sor
            </button>
          ) : (
            <div className="ask-spotlight">
              <div className="ask-spotlight-top">
                <span className="ask-context-badge" title={currentSentenceText}>
                  <span className="ask-context-dot" />
                  {currentSentenceText || "Ders hakkında soru sor"}
                </span>
                <button className="ask-close-resume" onClick={closeRaiseHand}>
                  Derse Dön ✕
                </button>
              </div>

              <div className="ask-quick-row">
                {QUICK_QUESTIONS.map((qText) => (
                  <button
                    key={qText}
                    className="quick-chip-btn"
                    disabled={isAsking || isTranscribingMic}
                    onClick={() => submitQuestion(qText)}
                  >
                    {qText}
                  </button>
                ))}
              </div>

              {micError && <div className="mic-error-msg">{micError}</div>}

              <form
                className="ask-form-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  submitQuestion();
                }}
              >
                <input
                  ref={askInputRef}
                  type="text"
                  className="ask-input"
                  placeholder={
                    isListeningMic
                      ? "Dinliyorum... Konuşman bitince kırmızı kareye bas"
                      : isTranscribingMic
                      ? "Sesin yazıya çevriliyor..."
                      : "Hocam burayı anlamadım... (cevap sol panele gelir)"
                  }
                  value={askInput}
                  onChange={(e) => setAskInput(e.target.value)}
                  disabled={isAsking || isTranscribingMic}
                />

                {supportsSpeechRec && (
                  <button
                    type="button"
                    className={`mic-btn ${isListeningMic ? "listening" : ""}`}
                    title={isListeningMic ? "Kaydı bitir ve yazıya çevir" : "Mikrofonla soru sor"}
                    disabled={isAsking || isTranscribingMic}
                    onClick={toggleVoiceInput}
                  >
                    {isListeningMic ? (
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                        <rect x="6" y="6" width="12" height="12" rx="2" />
                      </svg>
                    ) : (
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                        <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                        <line x1="12" y1="19" x2="12" y2="23" />
                        <line x1="8" y1="23" x2="16" y2="23" />
                      </svg>
                    )}
                  </button>
                )}

                <button
                  type="submit"
                  className="ask-send-btn"
                  disabled={isAsking || isTranscribingMic || !askInput.trim()}
                >
                  {isAsking ? "Soruluyor..." : "Sor"}
                </button>
              </form>
            </div>
          )}
 </div>
      )}
      <FeynmanMode
        isOpen={isFeynmanOpen}
        onClose={() => setIsFeynmanOpen(false)}
        lessonText={
          rawLessonTextRef.current ||
          sentencesRef.current.map((s) => s.text).join(" ")
        }
        selectedVoice={voice}
        theme={theme}
        apiBase={API_BASE}
      />
    </div>
  );
}