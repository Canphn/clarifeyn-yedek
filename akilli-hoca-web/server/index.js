const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const express = require("express");
const cors = require("cors");
const multer = require("multer");
const pdfParse = require("pdf-parse");
const mammoth = require("mammoth");
const { GoogleGenAI } = require("@google/genai");
const { MsEdgeTTS, OUTPUT_FORMAT } = require("msedge-tts");

const app = express();
const geminiModelCooldowns = (globalThis.__geminiCooldowns ||= {});
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json({ limit: "15mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Askıda kalan istekleri kesin olarak kesen zaman aşımı yardımcısı
function withTimeout(promise, ms, label = "TIMEOUT") {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms);
  });
  promise.catch(() => {});
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

// Sağlık kontrolü
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", message: "Akıllı Hoca sunucusu çalışıyor." });
});

// GROQ AKTİF MODEL SEÇİCİ
let cachedGroqModels = null;

async function getGroqModels() {
  if (cachedGroqModels && cachedGroqModels.length > 0) {
    return cachedGroqModels;
  }

  const res = await fetch("https://api.groq.com/openai/v1/models", {
    headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) {
    throw new Error(`Groq model listesi alınamadı (${res.status})`);
  }

  const json = await res.json();
  const blockedKeywords = [
    "whisper",
    "guard",
    "tts",
    "playai",
    "orpheus",
    "embed",
    "rerank",
    "moderation",
    "safeguard",
    "compound",
    "speech",
    "vision-preview",
    "allam",
  ];

  const available = (json.data || [])
    .filter((m) => m.active !== false && m.id)
    .map((m) => m.id)
    .filter((id) => {
      const lower = id.toLowerCase();
      return !blockedKeywords.some((kw) => lower.includes(kw));
    });

  const scoreModel = (id) => {
    const lower = id.toLowerCase();
    if (lower.includes("llama-4-scout")) return 105;
    if (lower.includes("llama-4-maverick")) return 100;
    if (lower.includes("kimi")) return 90;
    if (lower.includes("gpt-oss-120b")) return 88;
    if (lower.includes("llama") && lower.includes("70b")) return 85;
    if (lower.includes("llama-3.1-8b-instant")) return 80;
    if (lower.includes("llama")) return 75;
    if (lower.includes("gpt-oss")) return 70;
    if (lower.includes("gemma")) return 65;
    if (lower.includes("qwen")) return 55;
    if (lower.includes("deepseek")) return 40;
    return 10;
  };

  available.sort((a, b) => scoreModel(b) - scoreModel(a));
  cachedGroqModels = available;
  console.log("Groq aktif sohbet modelleri:", available.slice(0, 5));
  return cachedGroqModels;
}

// Uzun ders notlarını paragraf/satır sınırından güvenli parçalara böler
function splitTextIntoChunks(text, maxChars = 8000) {
  if (!text || text.length <= maxChars) return [text];

  const chunks = [];
  let remaining = text.trim();

  while (remaining.length > maxChars) {
    let splitAt = remaining.lastIndexOf("\n\n", maxChars);
    if (splitAt < maxChars * 0.5) {
      splitAt = remaining.lastIndexOf("\n", maxChars);
    }
    if (splitAt < maxChars * 0.5) {
      splitAt = remaining.lastIndexOf(". ", maxChars);
      if (splitAt !== -1) splitAt += 1;
    }
    if (splitAt < maxChars * 0.5) {
      splitAt = maxChars;
    }

    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining) chunks.push(remaining);
  return chunks;
}

async function streamFromGroq(systemPrompt, userText, onChunk) {
  const models = await getGroqModels();
  if (!models.length) {
    throw new Error("Groq hesabında erişilebilir sohbet modeli bulunamadı.");
  }

  const usableModels = models.slice(0, 4);
  const chunks = splitTextIntoChunks(userText, 6000);
  console.log(`Groq özetleme: Metin ${chunks.length} parçaya bölündü.`);

  for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx++) {
    const chunkText = chunks[chunkIdx];
    const chunkNote =
      chunks.length > 1
        ? chunkIdx === 0
          ? `Bu metin uzun bir ders notunun 1/${chunks.length}. bölümüdür. Normal şekilde anlatıma başla.\n\n`
          : `Bu metin uzun bir ders notunun ${chunkIdx + 1}/${chunks.length}. bölümüdür. Tekrar selamlama yapmadan doğrudan ## başlığıyla kaldığın yerden devam et.\n\n`
        : "";

    let chunkSucceeded = false;
    let lastErr = null;

    // Her parçada farklı modelden başlayarak 7000-8000 TPM limitine takılma riskini sıfırla
    for (let attempt = 0; attempt < usableModels.length; attempt++) {
      const modelId = usableModels[(chunkIdx + attempt) % usableModels.length];
      console.log(`Groq parça ${chunkIdx + 1}/${chunks.length} -> model deneniyor: ${modelId}`);

      let chunkStarted = false;
      try {
        const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
          },
          signal: AbortSignal.timeout(35000),
          body: JSON.stringify({
            model: modelId,
            stream: true,
            temperature: 0.6,
            max_tokens: 4096,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: `${chunkNote}Ders Notu:\n${chunkText}` },
            ],
          }),
        });

        if (!groqRes.ok) {
          const errBody = await groqRes.text().catch(() => "");
          lastErr = new Error(`Groq (${modelId}) hatası (${groqRes.status}): ${errBody}`);
          lastErr.status = groqRes.status;
          console.error(lastErr.message);
          continue;
        }

        if (chunkIdx > 0) {
          onChunk("\n\n");
        }

        const reader = groqRes.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";

        while (true) {
          const { value, done } = await withTimeout(reader.read(), 15000, "GROQ_READ_TIMEOUT");
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith("data:")) continue;
            const dataStr = line.slice(5).trim();
            if (!dataStr || dataStr === "[DONE]") continue;

            try {
              const parsed = JSON.parse(dataStr);
              const piece = parsed.choices?.[0]?.delta?.content;
              if (piece) {
                chunkStarted = true;
                onChunk(piece);
              }
            } catch {
              // Yarım gelen parçayı yoksay
            }
          }
        }

        chunkSucceeded = true;
        break;
      } catch (err) {
        lastErr = err;
        console.error(`Groq (${modelId}) akış hatası:`, err.message);
        if (chunkStarted) {
          chunkSucceeded = true;
          break;
        }
      }
    }

    if (!chunkSucceeded) {
      if (chunkIdx === 0) {
        throw lastErr || new Error("Groq yedek modelleri yanıt vermedi.");
      }
      console.error(`Parça ${chunkIdx + 1} tamamlanamadı, mevcut özet sonlandırılıyor.`);
      break;
    }
  }
}

async function streamAskFromGroq(systemPrompt, messages, onChunk) {
  const models = await getGroqModels();
  if (!models.length) {
    throw new Error("Groq modeli bulunamadı.");
  }

  let lastErr = null;
  for (const modelId of models.slice(0, 3)) {
    console.log(`El Kaldır yedek Groq modeli deneniyor: ${modelId}`);
    const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        model: modelId,
        stream: true,
        temperature: 0.7,
        max_tokens: 1200,
        messages: [{ role: "system", content: systemPrompt }, ...messages],
      }),
    });

    if (!groqRes.ok) {
      lastErr = new Error(`Groq (${modelId}) hata kodu: ${groqRes.status}`);
      console.error(lastErr.message);
      continue;
    }

    const reader = groqRes.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    while (true) {
      const { value, done } = await withTimeout(reader.read(), 10000, "GROQ_ASK_TIMEOUT");
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === "[DONE]") continue;

        try {
          const parsed = JSON.parse(dataStr);
          const piece = parsed.choices?.[0]?.delta?.content;
          if (piece) onChunk(piece);
        } catch {
          // Yarım parçayı yoksay
        }
      }
    }

    return;
  }

  throw lastErr || new Error("Groq yanıt üretemedi.");
}

// Ders notundan sadece soruyla ilgili bölümü seçip gönderir
function pickRelevantContext(lessonText, currentSentence, question, maxChars = 3800) {
  if (!lessonText) return "";
  if (lessonText.length <= maxChars) return lessonText;

  const words = `${question || ""} ${currentSentence || ""}`
    .toLowerCase()
    .replace(/[^a-zçğıöşü0-9\s]/gi, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4);

  const uniqueWords = [...new Set(words)].slice(0, 12);
  if (!uniqueWords.length) return lessonText.slice(0, maxChars);

  const chunks = [];
  for (let i = 0; i < lessonText.length; i += 1200) {
    const slice = lessonText.slice(i, i + 1600);
    const lowerSlice = slice.toLowerCase();
    let score = 0;
    for (const w of uniqueWords) {
      if (lowerSlice.includes(w)) score++;
    }
    chunks.push({ slice, score, index: i });
  }

  chunks.sort((a, b) => b.score - a.score);
  const top = chunks.slice(0, 2).sort((a, b) => a.index - b.index);
  return top.map((c) => c.slice).join("\n...\n").slice(0, maxChars);
}

// Hem bağlantıyı hem ilk kelimeyi toplam süre sınırına alır
async function streamGeminiWithFirstTokenTimeout(prompt, timeoutMs, onChunk) {
  const deadline = Date.now() + timeoutMs;

  const responseStream = await withTimeout(
    ai.models.generateContentStream({
      model: "gemini-3.8-flash",
      contents: prompt,
      config: {
        temperature: 0.7,
        maxOutputTokens: 1200,
      },
    }),
    timeoutMs,
    "GEMINI_CONNECT_TIMEOUT"
  );

  const iterator = responseStream[Symbol.asyncIterator]();
  const remainingMs = Math.max(500, deadline - Date.now());

  const firstResult = await withTimeout(
    iterator.next(),
    remainingMs,
    "GEMINI_FIRST_TOKEN_TIMEOUT"
  );

  if (firstResult.done) return;
  if (firstResult.value?.text) {
    onChunk(firstResult.value.text);
  }

  while (true) {
    const next = await withTimeout(iterator.next(), 10000, "GEMINI_CHUNK_TIMEOUT");
    if (next.done) break;
    if (next.value?.text) {
      onChunk(next.value.text);
    }
  }
}

// 1. DOSYA OKUMA (PDF / DOCX / TXT)
app.post("/api/extract", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "Dosya yüklenmedi." });
    }

    const ext = path.extname(req.file.originalname).toLowerCase();
    let rawText = "";

    if (ext === ".pdf") {
      const pdfData = await pdfParse(req.file.buffer);
      rawText = pdfData.text;
    } else if (ext === ".docx") {
      const docxData = await mammoth.extractRawText({ buffer: req.file.buffer });
      rawText = docxData.value;
    } else if (ext === ".txt") {
      rawText = req.file.buffer.toString("utf-8");
    } else {
      return res.status(400).json({ error: "Sadece .pdf, .docx ve .txt desteklenir." });
    }

    const cleanText = rawText
      .replace(/\r\n/g, "\n")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    if (!cleanText) {
      return res.status(400).json({ error: "Dosyadan okunabilir metin çıkarılamadı." });
    }

    res.json({
      fileName: req.file.originalname,
      charCount: cleanText.length,
      text: cleanText,
    });
  } catch (err) {
    console.error("Extract hatası:", err);
    res.status(500).json({ error: "Dosya işlenirken bir hata oluştu." });
  }
});

let cachedGeminiModels = null;

async function getGeminiModels() {
  if (cachedGeminiModels && cachedGeminiModels.length > 0) {
    return cachedGeminiModels;
  }

  try {
    // SDK ile aynı sürümü (v1) sorgula ki 404 veren beta modeller gelmesin
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1/models?key=${process.env.GEMINI_API_KEY}`,
      { signal: AbortSignal.timeout(8000) }
    );

    if (!res.ok) throw new Error(`Model listesi alınamadı: ${res.status}`);
    const data = await res.json();

    const allV1Models = (data.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => m.name.replace(/^models\//, ""));

    console.log("API anahtarındaki tüm v1 modelleri:", allV1Models);

    // Sadece numaralı standart flash modelleri (omni, preview, latest hariç)
    const numberedFlash = allV1Models.filter(
      (name) =>
        /^gemini-\d/.test(name) &&
        name.includes("flash") &&
        !/omni|preview|exp|image|audio|tts|live|embedding|vision|robotics|computer-use/.test(name)
    );

    // Standart flash üstte, lite modelleri yedekte; yeni sürümler önde
    numberedFlash.sort((a, b) => {
      const aLite = a.includes("lite") ? 1 : 0;
      const bLite = b.includes("lite") ? 1 : 0;
      if (aLite !== bLite) return aLite - bLite;
      return b.localeCompare(a, undefined, { numeric: true });
    });

    if (numberedFlash.length > 0) {
      cachedGeminiModels = numberedFlash;
      console.log("Özet için seçilen Gemini modelleri:", cachedGeminiModels);
      return cachedGeminiModels;
    }
  } catch (err) {
    console.error("Gemini model listesi çekilemedi, varsayılan kullanılıyor:", err.message);
  }

  return ["gemini-3.8-flash"];
}
function splitTextSafe(text, maxChars = 28000) {
  const clean = (text || "").trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks = [];
  let start = 0;

  while (start < clean.length) {
    let end = Math.min(start + maxChars, clean.length);
    if (end < clean.length) {
      const lastBreak = Math.max(
        clean.lastIndexOf("\n", end),
        clean.lastIndexOf(". ", end),
        clean.lastIndexOf("? ", end),
        clean.lastIndexOf("! ", end)
      );
      if (lastBreak > start + maxChars * 0.6) {
        end = lastBreak + 1;
      }
    }
    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    start = end;
  }

  return chunks;
}

// 3. EL KALDIR - HIZLI AKIŞLI SORU-CEVAP (Birincil: Gemini 4sn korumalı | Yedek: Groq)
app.post("/api/summarize", async (req, res) => {
  const { text } = req.body;

  if (!text || !text.trim()) {
    return res.status(400).json({ error: "Özetlenecek metin boş." });
  }

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  if (res.flushHeaders) res.flushHeaders();

  const systemPrompt = `Sen konuları sade, akıcı ve zihinde kalıcı şekilde anlatan deneyimli bir üniversite hocasısın.
Sana verilen ders notunu hiçbir bölümü, başlığı, önemli kavramı veya sınavda çıkabilecek kritik detayı atlamadan başından sonuna kadar eksiksiz ve sesli anlatıma uygun biçimde özetle.

Anlatım Tarzı ve Kurallar:
- Öncelikle ders notunun kendi içindeki somut örnekleri ve senaryoları bozmadan kullan; metindeki bilgiyi asla tersine çevirme veya dışarıdan alakasız bilgi uydurma.
- Metinde hiç örnek yoksa kavramı netleştirmek için en fazla 1 tane kısa ve gerçekçi günlük hayat örneği ekle.
- Anlatım samimi ve sıcak olsun; ancak her bölümde espri yapmaya zorlama. Tüm ders boyunca en fazla 1 veya 2 doğal benzetme kullan, "vize-final gecesi" gibi kalıp şakaları tekrarlama.
- Konuyu mantıklı bölümlere ayır ve her bölümün başına sadece "## Bölüm Başlığı" formatında başlık koy.
- Öğrencinin mutlaka bilmesi gereken önemli terimleri, formülleri veya sınav ipuçlarını ayrı bir satırda tam olarak şu formatta yaz (her bölümde 1 veya 2 adet):
[[NOT: Kavram veya Terim | Tek cümlelik net, akılda kalıcı açıklama]]
- Sesli okunacak cümlelerde kalın (**), italik (*), madde işareti (-), emoji veya parantez içi gülme efektleri KULLANMA.
- Düz, doğal, akıcı Türkçe cümleler kur ve her cümleyi mutlaka nokta, soru işareti veya ünlemle bitir.`;

  const chunkTextLocal = (raw, maxChars = 28000) => {
    const clean = (raw || "").trim();
    if (!clean) return [];
    if (clean.length <= maxChars) return [clean];
    const parts = [];
    let start = 0;
    while (start < clean.length) {
      let end = Math.min(start + maxChars, clean.length);
      if (end < clean.length) {
        const br = Math.max(
          clean.lastIndexOf("\n", end),
          clean.lastIndexOf(". ", end),
          clean.lastIndexOf("? ", end),
          clean.lastIndexOf("! ", end)
        );
        if (br > start + maxChars * 0.6) end = br + 1;
      }
      const piece = clean.slice(start, end).trim();
      if (piece) parts.push(piece);
      start = end;
    }
    return parts;
  };

  const raceTimeout = (promise, ms, code) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(code)), ms);
      Promise.resolve(promise).then(
        (v) => { clearTimeout(t); resolve(v); },
        (e) => { clearTimeout(t); reject(e); }
      );
    });

  // 3 sn içinde ilk cümle tamamlanmazsa yarım metin sızdırmadan iptal eder
  const tryGeminiFirstSentence = async (modelName, contents, timeoutMs, onText) => {
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    const leftMs = () => {
      const ms = deadline - Date.now();
      if (ms <= 0) throw new Error("FIRST_SENTENCE_TIMEOUT");
      return ms;
    };

    const stream = await raceTimeout(
      ai.models.generateContentStream({
        model: modelName,
        contents,
        config: { temperature: 0.55, maxOutputTokens: 8192 },
      }),
      leftMs(),
      "FIRST_SENTENCE_TIMEOUT"
    );

    const iterator = stream[Symbol.asyncIterator]();
    let buffer = "";
    let sentenceDelivered = false;

    try {
      while (true) {
        const waitMs = sentenceDelivered ? 15000 : leftMs();
        const code = sentenceDelivered ? "STREAM_STALL" : "FIRST_SENTENCE_TIMEOUT";
        const { value, done } = await raceTimeout(iterator.next(), waitMs, code);

        if (done) {
          if (!sentenceDelivered && buffer.trim()) {
            sentenceDelivered = true;
            onText(buffer);
          }
          break;
        }

        const piece = value?.text || "";
        if (!piece) continue;

        if (!sentenceDelivered) {
          buffer += piece;
          // İlk gerçek cümle bitene kadar bekle (en az 20 karakter + . ? !)
          if (buffer.trim().length >= 20 && /[.!?](?:\s|$)/.test(buffer)) {
            sentenceDelivered = true;
            console.log(`[HIZLI] ${modelName} ilk cümle geldi (${Date.now() - startedAt} ms).`);
            onText(buffer);
            buffer = "";
          }
        } else {
          onText(piece);
        }
      }
    } catch (err) {
      iterator.return?.().catch(() => {});
      err.hasStreamed = sentenceDelivered;
      throw err;
    }

    return sentenceDelivered;
  };

  const sendChunk = (piece) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ text: piece })}\n\n`);
    }
  };

  const cooldowns = (globalThis.__geminiCooldowns ||= {});
  const hasGroqBackup = Boolean(process.env.GROQ_API_KEY);
  const bigChunks = chunkTextLocal(text, 28000);
  let lastError = null;
  let anyChunkSucceeded = false;

  // Tek deneme: 3.8 Flash (5 sn) -> 3.6 Flash (3 sn) -> direkt Groq
  const geminiModels = ["gemini-3.8-flash", "gemini-3.6-flash"];
  const FIRST_SENTENCE_LIMIT_MS = 5000;

  console.log(`[HIZLI] Özetleme başladı: ${text.length} karakter -> ${bigChunks.length} parça`);

  for (let i = 0; i < bigChunks.length; i++) {
    const chunkText = bigChunks[i];
    const partNote =
      bigChunks.length > 1
        ? `\n\nNOT: Bu metin uzun bir ders notunun ${i + 1}/${bigChunks.length}. parçasıdır. Sadece bu parçadaki tüm kavramları eksiksiz anlat.${i > 0 ? " Yeniden giriş selamlaması yapma, doğrudan yeni bölüm başlığıyla devam et." : ""}`
        : "";

    const chunkSystemPrompt = `${systemPrompt}${partNote}`;
    let chunkDone = false;

    if (process.env.USE_GROQ_ONLY !== "true") {
      for (const modelName of geminiModels) {
        if (Date.now() < (cooldowns[modelName] || 0)) {
          console.log(`[HIZLI] ${modelName} kota molasında, direkt atlanıyor.`);
          continue;
        }

        try {
          console.log(`[HIZLI] Parça ${i + 1}/${bigChunks.length} -> ${modelName} (maks 3 sn)...`);
          const ok = await tryGeminiFirstSentence(
            modelName,
            `${chunkSystemPrompt}\n\nDers Notu:\n${chunkText}`,
            FIRST_SENTENCE_LIMIT_MS,
            sendChunk
          );
          if (ok) {
            chunkDone = true;
            anyChunkSucceeded = true;
            break;
          }
        } catch (err) {
          lastError = err;
          if (err.hasStreamed) {
            chunkDone = true;
            anyChunkSucceeded = true;
            break;
          }

          const msg = err?.message || String(err);
          const is429 = err?.status === 429 || /429|RESOURCE_EXHAUSTED/i.test(msg);

          if (is429) {
            const isDaily = /PerDay|daily|limit:\s*0/i.test(msg);
            cooldowns[modelName] = Date.now() + (isDaily ? 60 * 60 * 1000 : 60 * 1000);
            console.warn(`[HIZLI] ${modelName} kota doldu -> direkt geçiliyor.`);
          } else if (msg === "FIRST_SENTENCE_TIMEOUT") {
            console.warn(`[HIZLI] ${modelName} 3 sn içinde ilk cümleyi veremedi -> direkt geçiliyor.`);
          } else {
            console.warn(`[HIZLI] ${modelName} hata [${err?.status || msg.slice(0, 60)}] -> direkt geçiliyor.`);
          }
        }
      }
    }

    if (!chunkDone && hasGroqBackup) {
      try {
        console.log(`[HIZLI] Parça ${i + 1}/${bigChunks.length} -> Groq devreye giriyor...`);
        await streamFromGroq(chunkSystemPrompt, chunkText, sendChunk);
        chunkDone = true;
        anyChunkSucceeded = true;
      } catch (groqErr) {
        lastError = groqErr;
        console.error(`[HIZLI] Groq hatası:`, groqErr.message);
      }
    }

    if (!chunkDone) break;
    if (i < bigChunks.length - 1) sendChunk("\n\n");
  }

  if (anyChunkSucceeded) {
    res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
    return res.end();
  }

  res.write(`data: ${JSON.stringify({ error: "Özet üretilirken bir hata oluştu." })}\n\n`);
  res.end();
});

// 3.5. SESİ YAZIYA ÇEVİRME (Birincil: Groq Whisper | Yedek: Gemini)
app.post("/api/transcribe", upload.single("audio"), async (req, res) => {
  try {
    if (!req.file || !req.file.buffer || req.file.buffer.length < 400) {
      return res.status(400).json({ error: "Ses algılanamadı, biraz daha uzun konuşup dene." });
    }

    const baseMime = (req.file.mimetype || "audio/webm").split(";")[0];
    const ext = baseMime.includes("mp4") ? "mp4" : baseMime.includes("ogg") ? "ogg" : "webm";

    if (process.env.GROQ_API_KEY) {
      const whisperModels = ["whisper-large-v3-turbo", "whisper-large-v3"];
      for (const modelId of whisperModels) {
        try {
          const form = new FormData();
          const blob = new Blob([req.file.buffer], { type: baseMime });
          form.append("file", blob, `soru.${ext}`);
          form.append("model", modelId);
          form.append("language", "tr");
          form.append("response_format", "json");

          const groqRes = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
            method: "POST",
            headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
            signal: AbortSignal.timeout(10000),
            body: form,
          });

          if (!groqRes.ok) {
            console.error(`Groq Whisper (${modelId}) hatası:`, groqRes.status);
            continue;
          }

          const data = await groqRes.json();
          const text = (data.text || "").trim();
          if (text) {
            return res.json({ text, provider: "groq-whisper" });
          }
        } catch (err) {
          console.error(`Groq Whisper (${modelId}) deneme hatası:`, err.message);
        }
      }
    }

    const response = await withTimeout(
      ai.models.generateContent({
        model: "gemini-3.8-flash",
        contents: [
          {
            inlineData: {
              mimeType: baseMime,
              data: req.file.buffer.toString("base64"),
            },
          },
          "Bu ses kaydındaki Türkçe konuşmayı ek yorum yapmadan sadece duyduğun metin olarak yaz.",
        ],
      }),
      10000,
      "GEMINI_TRANSCRIBE_TIMEOUT"
    );

    const text = (response.text || "").trim();
    if (!text) {
      return res.status(400).json({ error: "Konuşma anlaşılamadı, tekrar dene." });
    }

    return res.json({ text, provider: "gemini" });
  } catch (err) {
    console.error("Transcribe hatası:", err);
    return res.status(500).json({ error: "Ses yazıya çevrilemedi, tekrar dene." });
  }
});
// 3.7. MİNİ SINAV (QUIZ) ÜRETİCİ (Birincil: Gemini | Yedek: Groq)
function parseQuizJson(rawText) {
  if (!rawText) return [];
  const cleaned = rawText
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();

  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) return [];

  const parsed = JSON.parse(cleaned.slice(start, end + 1));
  if (!Array.isArray(parsed)) return [];

  return parsed
    .filter(
      (q) =>
        q &&
        typeof q.question === "string" &&
        Array.isArray(q.options) &&
        q.options.length === 4 &&
        Number.isInteger(q.correctIndex) &&
        q.correctIndex >= 0 &&
        q.correctIndex < 4
    )
    .map((q) => ({
      question: q.question.trim(),
      options: q.options.map((opt) => String(opt).replace(/^[A-D]\)\s*/i, "").trim()),
      correctIndex: q.correctIndex,
      explanation: String(q.explanation || "Ders notundaki temel tanıma dayanır.").trim(),
      keyword: String(q.keyword || "").trim(),
    }));
}

async function generateQuizFromGroq(prompt) {
  const models = await getGroqModels();
  if (!models.length) throw new Error("Groq modeli bulunamadı.");

  let lastErr = null;
  for (const modelId of models.slice(0, 3)) {
    console.log(`Quiz -> Groq yedek modeli deneniyor: ${modelId}`);
    const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({
        model: modelId,
        temperature: 0.6,
        messages: [
          {
            role: "system",
            content:
              "Sen üniversite sınav sorusu hazırlayan bir hocasın. Sadece geçerli bir JSON dizisi döndür, başına veya sonuna başka hiçbir metin ekleme.",
          },
          { role: "user", content: prompt },
        ],
      }),
    });

    if (!groqRes.ok) {
      lastErr = new Error(`Groq Quiz (${modelId}) hatası: ${groqRes.status}`);
      continue;
    }

    const data = await groqRes.json();
    const content = data.choices?.[0]?.message?.content || "";
    const questions = parseQuizJson(content);
    if (questions.length > 0) return questions;
  }

  throw lastErr || new Error("Groq geçerli quiz üretemedi.");
}

app.post("/api/quiz", async (req, res) => {
  const { lessonText, count = 5, difficulty = "vize" } = req.body;

  if (!lessonText || !lessonText.trim()) {
    return res.status(400).json({ error: "Soru üretmek için önce ders notu yüklemelisin." });
  }

  const safeCount = Math.min(10, Math.max(3, Number(count) || 5));
  const diffMap = {
    kolay: "Temel kavramları pekiştiren, net ve öğretici ısınma soruları olsun.",
    vize: "Üniversite vize sınavı düzeyinde, kavramları karşılaştıran ve kavrama ölçen sorular olsun.",
    final: "Üniversite final sınavı düzeyinde, çeldiricileri güçlü, senaryo ve yorum gerektiren sorular olsun.",
  };
  const diffNote = diffMap[difficulty] || diffMap.vize;

  const trimmedText = lessonText.slice(0, 12000);
  const prompt = `Aşağıdaki ders notuna dayanarak tam olarak ${safeCount} adet çoktan seçmeli (4 şıklı) Türkçe soru hazırla.
Zorluk seviyesi: ${diffNote}

Kurallar:
- Her sorunun 4 mantıklı şıkkı olsun ve şık metinlerinin başına "A)", "B)" yazma.
- Doğru cevapların index'ini (0, 1, 2, 3) dengeli dağıt; hep aynı şık doğru olmasın.
- "explanation" alanı en fazla 2 cümlelik samimi, net bir hoca açıklaması olsun.
- "keyword" alanı sorunun ders notunda geçtiği en belirgin 1-2 anahtar kelimeyi içersin.
- ÇIKTI OLARAK SADECE GEÇERLİ JSON DİZİSİ VER, başka hiçbir açıklama ekleme.

Format:
[
  {
    "question": "Soru metni?",
    "options": ["Şık 1", "Şık 2", "Şık 3", "Şık 4"],
    "correctIndex": 1,
    "explanation": "Kısa ve akılda kalıcı açıklama.",
    "keyword": "Anahtar kavram"
  }
]

Ders Notu:
${trimmedText}`;

  // 1. ÖNCELİK: GEMINI (5 sn içinde ilk kelime gelmezse anında sonraki modele geç)
    if (process.env.USE_GROQ_ONLY !== "true") {
      const fastModels = ["gemini-3.8-flash", "gemini-3.6-flash"];

      for (const modelName of fastModels) {
        if (Date.now() < (geminiModelCooldowns[modelName] || 0)) {
          continue;
        }

        try {
          console.log(`Parça ${i + 1}/${bigChunks.length} -> Gemini (${modelName}) bekleniyor (maks 5 sn)...`);

          const streamed = await streamGeminiFirstWordGuard({
            modelName,
            contents: `${chunkSystemPrompt}\n\nDers Notu:\n${chunkText}`,
            firstWordTimeoutMs: 5000,
            chunkStallMs: 15000,
            onText: sendChunk,
          });

          if (streamed) {
            chunkDone = true;
            anyChunkSucceeded = true;
            break;
          }
        } catch (err) {
          lastError = err;
          const status = err?.status || "";
          const msg = err?.message || String(err);
          const is429 = status === 429 || /429|RESOURCE_EXHAUSTED/i.test(msg);

          if (err.hasStreamed) {
            chunkDone = true;
            anyChunkSucceeded = true;
            break;
          }

          if (is429) {
            const isDaily = /PerDay|daily|limit:\s*0/i.test(msg);
            geminiModelCooldowns[modelName] = Date.now() + (isDaily ? 60 * 60 * 1000 : 60 * 1000);
            console.warn(`Gemini (${modelName}) kota doldu -> sıradaki modele geçiliyor.`);
          } else if (msg === "GEMINI_FIRST_WORD_TIMEOUT") {
            console.warn(`Gemini (${modelName}) 5 sn içinde ilk kelimeyi veremedi -> sıradaki modele geçiliyor.`);
          } else {
            console.warn(`Gemini (${modelName}) geçildi [${status || msg.slice(0, 60)}]`);
          }
        }
      }
    }

  // 2. OTOMATİK YEDEK: GROQ
  if (process.env.GROQ_API_KEY) {
    try {
      const questions = await generateQuizFromGroq(prompt);
      return res.json({ questions, provider: "groq" });
    } catch (groqErr) {
      console.error("Quiz -> Groq yedeği hatası:", groqErr.message);
    }
  }

  return res.status(503).json({
    error: "Sınav soruları şu an üretilemedi (sunucular yoğun). Birazdan tekrar dene.",
  });
});
// 3.8. ZİHİN HARİTASI (POST-İT AİLE AĞACI) ÜRETİCİ (Birincil: Gemini | Yedek: Groq)
function sampleTextForMindMap(text, maxChars = 10500) {
  const clean = (text || "").trim();
  if (clean.length <= maxChars) return clean;
  const part = Math.floor(maxChars / 3);
  const start = clean.slice(0, part);
  const midStart = Math.floor((clean.length - part) / 2);
  const middle = clean.slice(midStart, midStart + part);
  const end = clean.slice(clean.length - part);
  return `${start}\n\n[...]\n\n${middle}\n\n[...]\n\n${end}`;
}

function normalizeMindMapNode(node, prefix, idx) {
  if (!node || typeof node !== "object") return null;
  const title = String(node.title || "").trim();
  if (!title) return null;

  const id = String(node.id || `${prefix}-${idx + 1}`);
  const rawChildren = Array.isArray(node.children) ? node.children : [];

  return {
    id,
    title,
    relation: String(node.relation || "").trim(),
    meaning: String(node.meaning || "").trim(),
    keyword: String(node.keyword || title).trim(),
    children: rawChildren
      .map((ch, cIdx) => normalizeMindMapNode(ch, id, cIdx))
      .filter(Boolean),
  };
}

function parseMindMapJson(rawText) {
  if (!rawText) return null;
  const cleaned = rawText
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();

  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;

  const parsed = JSON.parse(cleaned.slice(start, end + 1));
  if (!parsed || typeof parsed !== "object") return null;

  const rawBranches = Array.isArray(parsed.branches)
    ? parsed.branches
    : Array.isArray(parsed.children)
    ? parsed.children
    : [];

  const branches = rawBranches
    .map((b, idx) => normalizeMindMapNode(b, "b", idx))
    .filter(Boolean);

  if (branches.length === 0) return null;

  return {
    title: String(parsed.title || "Ders Zihin Haritası").trim(),
    summary: String(parsed.summary || "").trim(),
    branches,
  };
}

async function generateMindMapFromGroq(prompt) {
  const models = await getGroqModels();
  if (!models.length) throw new Error("Groq modeli bulunamadı.");

  let lastErr = null;
  for (const modelId of models.slice(0, 3)) {
    console.log(`Zihin Haritası -> Groq yedek modeli deneniyor: ${modelId}`);
    const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      },
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        model: modelId,
        temperature: 0.45,
        max_tokens: 2400,
        messages: [
          {
            role: "system",
            content:
              "Sen üniversite ders notlarından kavramsal aile ağacı çıkaran bir eğitim tasarımcısısın. Sadece geçerli JSON döndür, başka hiçbir açıklama ekleme.",
          },
          { role: "user", content: prompt },
        ],
      }),
    });

    if (!groqRes.ok) {
      lastErr = new Error(`Groq Zihin Haritası (${modelId}) hatası: ${groqRes.status}`);
      continue;
    }

    const data = await groqRes.json();
    const content = data.choices?.[0]?.message?.content || "";
    const tree = parseMindMapJson(content);
    if (tree) return tree;
  }

  throw lastErr || new Error("Groq geçerli zihin haritası üretemedi.");
}
function parseJsonSafe(rawText) {
  const cleaned = String(rawText || "")
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();

  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error("Yanıtta geçerli JSON nesnesi bulunamadı.");
  }

  const jsonSlice = cleaned
    .slice(firstBrace, lastBrace + 1)
    .replace(/,\s*([}\]])/g, "$1"); // Sondaki hatalı virgülleri temizler

  return JSON.parse(jsonSlice);
}
app.post("/api/mindmap", async (req, res) => {
  const { lessonText } = req.body;

  if (!lessonText || !lessonText.trim()) {
    return res.status(400).json({ error: "Zihin haritası için önce ders notu yüklemelisin." });
  }

  const sampledText = sampleTextForMindMap(lessonText, 10500);

  const prompt = `Aşağıdaki ders notunu bir "aile ağacı" şeklinde hiyerarşik kavramsal zihin haritasına dönüştür.
Kurallar:
- En tepede dersin ana başlığı ("title") ve en fazla 1 cümlelik ana fikri ("summary") olsun.
- Ana başlığın altında 3 ile 5 arası ana dal ("branches") olsun.
- Her ana dalın altında 2 ile 4 arası alt kavram ("children") olsun; gerekli görülen önemli alt kavramlara en fazla 2 adet 3. seviye detay/örnek eklenebilir.
- Her düğümde "relation" alanı olsun: üstündeki kavramla arasındaki ilişkiyi 1-2 kelimeyle netçe belirtsin (örnek: "ana konusu", "türüdür", "aşaması", "kapsar", "örneği", "sonucu", "ayrımı").
- Her düğümde "meaning" alanı olsun: kavramın ne anlama geldiğini en fazla 1 kısa, akılda kalıcı cümleyle (maks. 110 karakter) açıklasın.
- Her düğümde "keyword" alanı olsun: ders metninde bu kavramı bulmayı sağlayacak 1-2 kelimelik anahtar terim.
- ÇIKTI OLARAK SADECE GEÇERLİ JSON NESNESİ VER, başına veya sonuna başka hiçbir yazı yazma.

Format:
{
  "title": "Dersin Ana Başlığı",
  "summary": "Bu dersin temel odak noktası tek cümlede.",
  "branches": [
    {
      "title": "Ana Kavram 1",
      "relation": "temel başlığı",
      "meaning": "Kısa ve net tanım.",
      "keyword": "Anahtar terim",
      "children": [
        {
          "title": "Alt Kavram 1.1",
          "relation": "türüdür",
          "meaning": "Bu alt kavramın özlü anlamı.",
          "keyword": "Alt terim",
          "children": []
        }
      ]
    }
  ]
}

Ders Notu:
${sampledText}`;

  const cleanJsonOutput = (raw) =>
    String(raw || "")
      .replace(/```json/gi, "")
      .replace(/```/g, "")
      .replace(/,\s*([}\]])/g, "$1")
      .trim();

  // 1. ÖNCELİK: GEMINI (3.8 [6 sn] -> 1 sn -> 3.8 [3 sn] -> 3.6 [5 sn] -> Groq)
    if (process.env.USE_GROQ_ONLY !== "true") {
      const attemptPlan = [
        { modelName: "gemini-3.8-flash", timeoutMs: 4000, waitAfterFailMs: 1000 },
        { modelName: "gemini-3.8-flash", timeoutMs: 2000, waitAfterFailMs: 0 },
        { modelName: "gemini-3.6-flash", timeoutMs: 2000, waitAfterFailMs: 0 },
      ];

      for (let idx = 0; idx < attemptPlan.length; idx++) {
        const { modelName, timeoutMs, waitAfterFailMs } = attemptPlan[idx];

        if (Date.now() < (geminiModelCooldowns[modelName] || 0)) {
          continue; // Kotası dolan modeli boşa denemeden geç
        }

        let chunkStreamed = false;
        try {
          console.log(
            `Parça ${i + 1}/${bigChunks.length} -> Gemini (${modelName}) adım ${idx + 1}/${attemptPlan.length} (${timeoutMs / 1000} sn)...`
          );

          const responseStream = await withTimeout(
            ai.models.generateContentStream({
              model: modelName,
              contents: `${chunkSystemPrompt}\n\nDers Notu:\n${chunkText}`,
              config: {
                temperature: 0.55,
                maxOutputTokens: 8192,
              },
            }),
            timeoutMs,
            "GEMINI_SUMMARIZE_TIMEOUT"
          );

          for await (const chunk of responseStream) {
            if (chunk.text) {
              chunkStreamed = true;
              sendChunk(chunk.text);
            }
          }

          if (chunkStreamed) {
            chunkDone = true;
            anyChunkSucceeded = true;
            break;
          }
        } catch (err) {
          lastError = err;
          const status = err?.status || "";
          const msg = err?.message || String(err);
          const is429 = status === 429 || /429|RESOURCE_EXHAUSTED/i.test(msg);

          if (chunkStreamed) {
            chunkDone = true;
            anyChunkSucceeded = true;
            break;
          }

          if (is429) {
            const isDaily = /PerDay|daily|limit:\s*0/i.test(msg);
            geminiModelCooldowns[modelName] = Date.now() + (isDaily ? 60 * 60 * 1000 : 60 * 1000);
            console.warn(
              `Gemini (${modelName}) ${isDaily ? "günlük" : "dakikalık"} limit -> sıradaki modele geçiliyor.`
            );
          } else {
            console.warn(`Gemini (${modelName}) geçildi [${status || msg.slice(0, 60)}]`);
          }

          const nextAttempt = attemptPlan[idx + 1];
          if (
            waitAfterFailMs > 0 &&
            nextAttempt &&
            Date.now() >= (geminiModelCooldowns[nextAttempt.modelName] || 0)
          ) {
            await sleep(waitAfterFailMs);
          }
        }
      }
    }

  // 2. OTOMATİK YEDEK: GROQ (JSON modu + 4096 token + Kırık JSON olursa sonraki modele geçer)
  if (process.env.GROQ_API_KEY) {
    const groqModels =
      typeof getGroqModels === "function"
        ? await getGroqModels()
        : ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"];

    for (const modelName of groqModels) {
      try {
        console.log(`Zihin Haritası -> Groq yedek modeli deneniyor: ${modelName}`);
        const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
          },
          body: JSON.stringify({
            model: modelName,
            temperature: 0.3,
            max_tokens: 4096,
            response_format: { type: "json_object" },
            messages: [
              {
                role: "system",
                content: "Sadece geçerli ve eksiksiz bir JSON nesnesi döndür. Başka hiçbir metin yazma.",
              },
              { role: "user", content: prompt },
            ],
          }),
          signal: AbortSignal.timeout(30000),
        });

        if (!groqRes.ok) {
          throw new Error(`Groq HTTP ${groqRes.status}`);
        }

        const groqData = await groqRes.json();
        const rawOut = groqData?.choices?.[0]?.message?.content || "";
        const tree = parseMindMapJson(cleanJsonOutput(rawOut));

        if (tree) {
          console.log(`Zihin Haritası -> Groq (${modelName}) başarılı.`);
          return res.json({ mindMap: tree, provider: "groq" });
        }
        throw new Error("GROQ_INVALID_MINDMAP_JSON");
      } catch (groqErr) {
        console.error(`Zihin Haritası -> Groq (${modelName}) hatası:`, groqErr.message);
      }
    }
  }

  return res.status(503).json({
    error: "Zihin haritası şu an oluşturulamadı (sunucular yoğun). Birazdan tekrar dene.",
  });
});

// 4. CÜMLE BAZLI SESLENDİRME (Edge-TTS)
// Seslendirme öncesi nefes duraklaması, sıralama vurgusu ve parantez dönüşümü
function formatTextForSpeech(rawText) {
  const connectors = ["bir diğer deyişle", "diğer ismiyle", "yani"];
  let idx = 0;

  let text = rawText
    .replace(/[#*_`>]/g, "")
    // Parantez içindeki terim açıklamalarını konuşma diline çevir
    .replace(/\s*\(([^()]{2,120})\)/g, (match, inner) => {
      const content = inner.trim();
      if (/^\d+([.,-]\d+)*$/.test(content)) return `, ${content}`;
      if (/^(örn|örneğin|mesela)\b/i.test(content)) return `; ${content};`;
      const phrase = connectors[idx++ % connectors.length];
      return `; ${phrase} ${content};`;
    });

  // İki noktadan sonra listeye girerken belirgin nefes ver
  text = text.replace(/:\s+/g, "... ");

  // Tek cümle içinde sıralama kelimesi kalırsa araya cümle sonu nefesi koy
  text = text.replace(
    /([,;])\s*([Bb]irincisi|[İi]kincisi|[Üü]çüncüsü|[Dd]ördüncüsü|[Bb]eşincisi|[İi]lk olarak|[İi]kinci olarak|[Üü]çüncü olarak|[Dd]ördüncü olarak|[Ss]on olarak)(?=\s|[,;:]|$)/g,
    ". $2"
  );

  // Sıralama kelimesinden hemen sonra kısa vurgu nefesi ekle ("Birincisi... ")
  text = text.replace(
    /(^|[.!?]\s+)([Bb]irincisi|[İi]kincisi|[Üü]çüncüsü|[Dd]ördüncüsü|[Bb]eşincisi|[İi]lk olarak|[İi]kinci olarak|[Üü]çüncü olarak|[Dd]ördüncü olarak|[Ss]on olarak)[,;:]?\s+/g,
    "$1$2... "
  );

  // Virgülde çok az daha uzun nefes (3,14 gibi sayılara dokunmadan)
  text = text.replace(/([^\d]),\s+/g, "$1; ");

  // Çakışan noktalama işaretlerini temizle
  text = text
    .replace(/;\s*,/g, ";")
    .replace(/;\s*;/g, ";")
    .replace(/;\s*([.!?])/g, "$1")
    .replace(/\.{4,}/g, "...")
    .replace(/\s{2,}/g, " ")
    .trim();

  return text;
}

// 4. CÜMLE BAZLI SESLENDİRME (Edge-TTS)
function raceWithTimeout(promise, ms, errCode) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(errCode)), ms);
    Promise.resolve(promise).then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function streamGeminiFirstWordGuard({
  modelName,
  contents,
  firstWordTimeoutMs = 5000,
  chunkStallMs = 15000,
  onText,
}) {
  const startedAt = Date.now();
  const deadline = startedAt + firstWordTimeoutMs;

  const getRemainingMs = () => {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error("GEMINI_FIRST_WORD_TIMEOUT");
    return left;
  };

  const responseStream = await raceWithTimeout(
    ai.models.generateContentStream({
      model: modelName,
      contents,
      config: {
        temperature: 0.55,
        maxOutputTokens: 8192,
      },
    }),
    getRemainingMs(),
    "GEMINI_FIRST_WORD_TIMEOUT"
  );

  const iterator = responseStream[Symbol.asyncIterator]();
  let gotFirstWord = false;

  try {
    while (true) {
      const waitMs = gotFirstWord ? chunkStallMs : getRemainingMs();
      const errCode = gotFirstWord ? "GEMINI_STREAM_STALL" : "GEMINI_FIRST_WORD_TIMEOUT";
      const { value, done } = await raceWithTimeout(iterator.next(), waitMs, errCode);

      if (done) break;

      const piece = value?.text || "";
      if (piece) {
        if (!gotFirstWord) {
          gotFirstWord = true;
          console.log(`Gemini (${modelName}) ilk kelime geldi (${Date.now() - startedAt} ms).`);
        }
        onText(piece);
      }
    }
  } catch (err) {
    iterator.return?.().catch(() => {});
    err.hasStreamed = gotFirstWord;
    throw err;
  }

  return gotFirstWord;
}

app.post("/api/tts", async (req, res) => {
  const { text, voice } = req.body;

  if (!text || !text.trim()) {
    return res.status(400).json({ error: "Seslendirilecek metin boş." });
  }

  const allowedVoices = ["tr-TR-AhmetNeural", "tr-TR-EmelNeural"];
  const selectedVoice = allowedVoices.includes(voice) ? voice : "tr-TR-AhmetNeural";
  const cleanText = formatTextForSpeech(text);

  try {
    const tts = new MsEdgeTTS();
    await tts.setMetadata(
      selectedVoice,
      OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3
    );

    const streamResult = tts.toStream(cleanText);
    const audioStream = streamResult.audioStream || streamResult;

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "no-cache");

    audioStream.on("error", (streamErr) => {
      console.error("TTS akış hatası:", streamErr);
      if (!res.headersSent) {
        res.status(500).json({ error: "Ses akışı oluşturulamadı." });
      } else {
        res.end();
      }
    });

    audioStream.pipe(res);
  } catch (err) {
    console.error("TTS hatası:", err);
    if (!res.headersSent) {
      res.status(500).json({ error: "Ses üretilemedi." });
    }
  }
});
// Metin listesini Edge-TTS sınırını aşmayacak güvenli parçalara gruplar
function buildTtsDownloadChunks(sentences, maxChars = 1800) {
  const chunks = [];
  let current = "";

  for (const raw of sentences) {
    const clean = formatTextForSpeech(String(raw || ""));
    if (!clean) continue;

    if ((current + " " + clean).trim().length > maxChars) {
      if (current.trim()) chunks.push(current.trim());
      current = clean;
    } else {
      current = current ? `${current} ${clean}` : clean;
    }
  }

  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

async function synthesizeChunkToBuffer(text, voice) {
  let lastErr = null;

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const tts = new MsEdgeTTS();
      await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);

      const streamResult = tts.toStream(text);
      const audioStream = streamResult.audioStream || streamResult;

      const buf = await new Promise((resolve, reject) => {
        const parts = [];
        const timer = setTimeout(() => reject(new Error("TTS_CHUNK_TIMEOUT")), 25000);

        audioStream.on("data", (chunk) => parts.push(Buffer.from(chunk)));
        audioStream.on("end", () => {
          clearTimeout(timer);
          resolve(Buffer.concat(parts));
        });
        audioStream.on("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      if (buf.length > 0) return buf;
    } catch (err) {
      lastErr = err;
      console.error(`MP3 parça denemesi ${attempt} başarısız:`, err.message);
    }
  }

  throw lastErr || new Error("Ses parçası üretilemedi.");
}

// 4.1. TÜM DERSİ TEK MP3 OLARAK İNDİRME
app.post("/api/tts/download", async (req, res) => {
  const { sentences, text, voice, title } = req.body;

  const list =
    Array.isArray(sentences) && sentences.length > 0
      ? sentences
      : typeof text === "string" && text.trim()
      ? text.split(/\n+/)
      : [];

  if (list.length === 0) {
    return res.status(400).json({ error: "İndirilecek ders metni bulunamadı." });
  }

  const allowedVoices = ["tr-TR-AhmetNeural", "tr-TR-EmelNeural"];
  const selectedVoice = allowedVoices.includes(voice) ? voice : "tr-TR-AhmetNeural";
  const chunks = buildTtsDownloadChunks(list, 1800);

  if (chunks.length === 0) {
    return res.status(400).json({ error: "Seslendirilebilir içerik bulunamadı." });
  }

  try {
    console.log(`MP3 İndirme başladı: ${chunks.length} parça (${selectedVoice})`);
    const buffers = [];

    for (let i = 0; i < chunks.length; i++) {
      const partBuf = await synthesizeChunkToBuffer(chunks[i], selectedVoice);
      buffers.push(partBuf);
    }

    const fullMp3 = Buffer.concat(buffers);
    const safeName = String(title || "akilli-hoca-ders")
      .toLowerCase()
      .replace(/[ç]/g, "c")
      .replace(/[ğ]/g, "g")
      .replace(/[ı]/g, "i")
      .replace(/[ö]/g, "o")
      .replace(/[ş]/g, "s")
      .replace(/[ü]/g, "u")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "akilli-hoca-ders";

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}.mp3"`);
    res.setHeader("Content-Length", fullMp3.length);
    return res.send(fullMp3);
  } catch (err) {
    console.error("MP3 indirme hatası:", err);
    return res.status(500).json({ error: "Ses dosyası birleştirilemedi. Tekrar dene." });
  }
});
app.post("/api/ask", async (req, res) => {
  const { question, prompt, lessonText, context, currentSentence, history } = req.body || {};
  const userQuestion = String(question || prompt || "").trim();
  const baseText = String(lessonText || context || "").trim().slice(0, 14000);

  if (!userQuestion) {
    return res.status(400).json({ error: "Soru boş olamaz." });
  }

  const historyText = Array.isArray(history) && history.length > 0
    ? "\nÖnceki Konuşma:\n" +
      history
        .slice(-6)
        .map((m) => `${m.role === "user" ? "Öğrenci" : "Hoca"}: ${m.text || m.content || ""}`)
        .join("\n")
    : "";

  const fullPrompt = `Sen ders anlatan samimi, anlaşılır ve esprili bir üniversite hocasısın.
Öğrenci ders sırasında el kaldırdı ve soru sordu.
Kurallar:
- Öncelikle verilen ders notuna dayanarak net, anlaşılır ve kısa-öz (en fazla 4-6 cümle) cevap ver.
- Sesli okunmaya uygun düz Türkçe kullan; kalın (**), madde işareti (-), emoji kullanma.
- Her cümleyi nokta, soru işareti veya ünlemle bitir.
${currentSentence ? `\nŞu an anlatılan cümle: "${currentSentence}"` : ""}
${baseText ? `\nDers Notu:\n${baseText}` : ""}
${historyText}

Öğrencinin Sorusu: ${userQuestion}`;

  const raceTimeout = (p, ms, code) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(code)), ms);
      Promise.resolve(p).then(
        (v) => { clearTimeout(t); resolve(v); },
        (e) => { clearTimeout(t); reject(e); }
      );
    });

  const cooldowns = (globalThis.__geminiCooldowns ||= {});
  const geminiModels = ["gemini-3.8-flash", "gemini-3.6-flash"];

  // 1. ÖNCELİK: GEMINI (Hızlı geçiş)
  if (process.env.USE_GROQ_ONLY !== "true") {
    for (const modelName of geminiModels) {
      if (Date.now() < (cooldowns[modelName] || 0)) continue;
      try {
        console.log(`El Kaldır -> Gemini (${modelName})...`);
        const response = await raceTimeout(
          ai.models.generateContent({
            model: modelName,
            contents: fullPrompt,
            config: { temperature: 0.5, maxOutputTokens: 1024 },
          }),
          5000,
          "ASK_GEMINI_TIMEOUT"
        );

        const answer = (response.text || "").trim();
        if (answer) {
          return res.json({ answer, reply: answer, provider: "gemini" });
        }
      } catch (err) {
        const msg = err?.message || String(err);
        if (err?.status === 429 || /429|RESOURCE_EXHAUSTED/i.test(msg)) {
          const isDaily = /PerDay|daily|limit:\s*0/i.test(msg);
          cooldowns[modelName] = Date.now() + (isDaily ? 60 * 60 * 1000 : 60 * 1000);
        }
        console.warn(`El Kaldır -> Gemini (${modelName}) geçildi:`, msg.slice(0, 80));
      }
    }
  }

  // 2. YEDEK: GROQ
  if (process.env.GROQ_API_KEY) {
    const groqModels =
      typeof getGroqModels === "function"
        ? await getGroqModels()
        : ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"];

    for (const modelName of groqModels) {
      try {
        console.log(`El Kaldır -> Groq (${modelName})...`);
        const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
          },
          body: JSON.stringify({
            model: modelName,
            temperature: 0.5,
            max_tokens: 1024,
            messages: [{ role: "user", content: fullPrompt }],
          }),
          signal: AbortSignal.timeout(15000),
        });

        if (!groqRes.ok) throw new Error(`Groq HTTP ${groqRes.status}`);
        const data = await groqRes.json();
        const answer = (data?.choices?.[0]?.message?.content || "").trim();
        if (answer) {
          return res.json({ answer, reply: answer, provider: "groq" });
        }
      } catch (groqErr) {
        console.error(`El Kaldır -> Groq (${modelName}) hatası:`, groqErr.message);
      }
    }
  }

  return res.status(503).json({ error: "Soru şu an yanıtlanamadı. Birazdan tekrar dene." });
});

// 3.9. FEYNMAN MODU - ÖĞRENCİ ANLATIMI DEĞERLENDİRME (Birincil: Gemini | Yedek: Groq)
function normalizeFeynmanResult(raw) {
  if (!raw || typeof raw !== "object") return null;

  const rawScore = Number(raw.score);
  const score = Number.isFinite(rawScore)
    ? Math.max(0, Math.min(100, Math.round(rawScore)))
    : 50;

  const toStringList = (arr) =>
    Array.isArray(arr)
      ? arr
          .map((item) => {
            if (typeof item === "string") return item.trim();
            if (item && typeof item === "object") {
              const title = item.concept || item.title || item.whatYouSaid || "";
              const desc = item.whyItMatters || item.correction || item.detail || "";
              return [title, desc].filter(Boolean).join(": ").trim();
            }
            return "";
          })
          .filter(Boolean)
      : [];

  const level =
    String(raw.level || "").trim() ||
    (score >= 85
      ? "Konuya Hakimsin"
      : score >= 65
      ? "İyi Gidiyorsun"
      : score >= 40
      ? "Temel Var, Eksikler Kaldı"
      : "Tekrar Gözden Geçirelim");

  return {
    score,
    level,
    praise: String(raw.praise || "Kendi cümlelerinle anlatmaya çalışman öğrenmeyi hızlandırır.").trim(),
    correctPoints: toStringList(raw.correctPoints),
    missingPoints: toStringList(raw.missingPoints),
    misconceptions: toStringList(raw.misconceptions),
    followUpQuestion: String(raw.followUpQuestion || "").trim(),
    spokenFeedback: String(raw.spokenFeedback || raw.praise || "").trim(),
  };
}

app.post("/api/feynman", async (req, res) => {
  const { lessonText, studentExplanation, previousFollowUp } = req.body || {};

  const cleanLesson = String(lessonText || "").trim();
  const cleanExplanation = String(studentExplanation || "").trim();

  if (!cleanLesson) {
    return res.status(400).json({ error: "Değerlendirme için önce bir ders notu yüklemelisin." });
  }
  if (cleanExplanation.length < 15) {
    return res.status(400).json({ error: "Anlatımın çok kısa; en az birkaç cümleyle konuyu kendi sözlerinle açıkla." });
  }

  const sampledLesson = sampleTextForMindMap(cleanLesson, 13000);
  const followUpContext = previousFollowUp
    ? `\nÖnceki turda öğrenciye sorulan takip sorusu: "${previousFollowUp}"\nÖğrencinin bu soruyu ve eksik bıraktığı noktaları ne kadar kapattığını da değerlendir.`
    : "";

  const prompt = `Sen Richard Feynman tekniğiyle çalışan samimi, yapıcı ve dikkatli bir üniversite çalışma koçusun.
Öğrenci aşağıda verilen ders notunu okudu/dinledi ve şimdi konuyu kendi cümleleriyle sana anlatıyor.

Görevin: Öğrencinin anlatımını YALNIZCA ders notundaki bilgilerle karşılaştırıp eksiklerini ve kavram yanılgılarını netçe ortaya çıkarmak.

Kurallar:
- "score": 0 ile 100 arasında gerçekçi bir kavrama puanı ver (sadece 1-2 cümle yüzeysel anlatımsa 20-45 arası, temel fikir var ama kritik detaylar eksikse 50-75 arası, kapsamlı ve doğruysa 80-100 arası).
- "level": Kısa durum etiketi (örn: "Konuya Hakimsin", "İyi Gidiyorsun", "Eksik Parçalar Var").
- "praise": Öğrenciyi motive eden 1-2 cümlelik samimi geri bildirim.
- "correctPoints": Öğrencinin doğru yakaladığı noktaları kısa, net maddeler halinde yaz (en fazla 5 madde).
- "missingPoints": Ders notunda sınav açısından önemli olup öğrencinin hiç değinmediği veya yarım bıraktığı kavramları "Kavram: Kısa açıklaması" şeklinde yaz (en fazla 5 madde).
- "misconceptions": Öğrencinin yanlış anlattığı veya birbiriyle karıştırdığı bir yer varsa doğrusunu yaz; yanlış yoksa boş dizi [] bırak.
- "followUpQuestion": Öğrencinin eksik bıraktığı en kritik noktayı kendi kendine fark etmesini sağlayacak, meraklı bir öğrenci gibi sorulmuş tek bir basit soru yaz (eğer puan 90+ ve eksik yoksa konuyu derinleştiren bir uygulama sorusu sor).
- "spokenFeedback": Sesli okunmaya uygun, akıcı Türkçe ile 3-4 cümlelik özet değerlendirme ve sonunda takip sorusu. Kalın (**), madde işareti (-) veya emoji KULLANMA.
- ÇIKTI OLARAK SADECE GEÇERLİ JSON NESNESİ DÖNDÜR, başına veya sonuna başka hiçbir yazı yazma.

Format:
{
  "score": 72,
  "level": "İyi Gidiyorsun",
  "praise": "Ana mantığı çok güzel sadeleştirmişsin.",
  "correctPoints": ["Doğru açıklanan kavram 1"],
  "missingPoints": ["Atlanan Kavram: Notta geçen önemi ve kısa tanımı"],
  "misconceptions": [],
  "followUpQuestion": "Peki bu süreçte X olmasaydı sistem nasıl tepki verirdi?",
  "spokenFeedback": "Ana mantığı gerçekten sade ve anlaşılır özetlemişsin..."
}
${followUpContext}

Ders Notu:
${sampledLesson}

Öğrencinin Kendi Anlatımı:
${cleanExplanation}`;

  const cooldowns = (globalThis.__geminiCooldowns ||= {});
  const geminiModels = ["gemini-3.8-flash", "gemini-3.6-flash"];

  // 1. ÖNCELİK: GEMINI
  if (process.env.USE_GROQ_ONLY !== "true") {
    for (const modelName of geminiModels) {
      if (Date.now() < (cooldowns[modelName] || 0)) continue;
      try {
        console.log(`Feynman Modu -> Gemini (${modelName})...`);
        const response = await withTimeout(
          ai.models.generateContent({
            model: modelName,
            contents: prompt,
            config: { temperature: 0.4, maxOutputTokens: 2048 },
          }),
          10000,
          "FEYNMAN_GEMINI_TIMEOUT"
        );

        const parsed = parseJsonSafe(response.text || "");
        const result = normalizeFeynmanResult(parsed);
        if (result) {
          return res.json({ result, provider: "gemini" });
        }
      } catch (err) {
        const msg = err?.message || String(err);
        if (err?.status === 429 || /429|RESOURCE_EXHAUSTED/i.test(msg)) {
          const isDaily = /PerDay|daily|limit:\s*0/i.test(msg);
          cooldowns[modelName] = Date.now() + (isDaily ? 60 * 60 * 1000 : 60 * 1000);
        }
        console.warn(`Feynman Modu -> Gemini (${modelName}) geçildi:`, msg.slice(0, 80));
      }
    }
  }

  // 2. YEDEK: GROQ
  if (process.env.GROQ_API_KEY) {
    const groqModels = await getGroqModels();
    for (const modelName of groqModels.slice(0, 3)) {
      try {
        console.log(`Feynman Modu -> Groq (${modelName})...`);
        const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
          },
          body: JSON.stringify({
            model: modelName,
            temperature: 0.35,
            max_tokens: 2048,
            response_format: { type: "json_object" },
            messages: [
              {
                role: "system",
                content: "Sadece geçerli bir JSON nesnesi döndür. Başka hiçbir metin ekleme.",
              },
              { role: "user", content: prompt },
            ],
          }),
          signal: AbortSignal.timeout(20000),
        });

        if (!groqRes.ok) throw new Error(`Groq HTTP ${groqRes.status}`);
        const data = await groqRes.json();
        const parsed = parseJsonSafe(data?.choices?.[0]?.message?.content || "");
        const result = normalizeFeynmanResult(parsed);
        if (result) {
          return res.json({ result, provider: "groq" });
        }
      } catch (groqErr) {
        console.error(`Feynman Modu -> Groq (${modelName}) hatası:`, groqErr.message);
      }
    }
  }

  return res.status(503).json({
    error: "Anlatım şu an değerlendirilemedi (sunucular yoğun). Birazdan tekrar dene.",
  });
});

app.use("/api", (req, res) => {
  res.status(404).json({ error: `API rotası bulunamadı: ${req.method} ${req.originalUrl}` });
});

app.use((err, req, res, next) => {
  console.error("Sunucu hatası:", err);
  res.status(500).json({
    error: err?.message || "Sunucuda beklenmeyen bir hata oluştu.",
  });
});

const fs = require("fs");

// Uyku engelleyici kontrol adresi
app.get("/health", (req, res) => {
  res.status(200).send("OK");
});

// Olası client/dist yollarını sırayla kontrol et
const candidatePaths = [
  path.join(__dirname, "..", "..", "client", "dist"),
  path.resolve(process.cwd(), "client", "dist"),
  path.resolve(process.cwd(), "..", "client", "dist"),
];

const frontendPath =
  candidatePaths.find((p) => fs.existsSync(path.join(p, "index.html"))) ||
  candidatePaths[0];

console.log("Frontend static path:", frontendPath);
console.log(
  "index.html exists:",
  fs.existsSync(path.join(frontendPath, "index.html"))
);

app.use(express.static(frontendPath));

app.use((req, res, next) => {
  if (req.method === "GET" && !req.path.startsWith("/api")) {
    const indexHtml = path.join(frontendPath, "index.html");
    if (fs.existsSync(indexHtml)) {
      return res.sendFile(indexHtml);
    }
    return res
      .status(404)
      .send(`Build bulunamadı. Aranan yol: ${frontendPath}`);
  }
  next();
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Sunucu ${PORT} portunda çalışıyor`);
});