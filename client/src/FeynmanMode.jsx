import { useEffect, useRef, useState } from "react";

export default function FeynmanMode({
  isOpen,
  onClose,
  lessonText,
  selectedVoice = "tr-TR-AhmetNeural",
  theme = "light",
  apiBase = "",
}) {
  const [explanation, setExplanation] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [previousFollowUp, setPreviousFollowUp] = useState("");
  const [attemptCount, setAttemptCount] = useState(0);

  // Mikrofonla sesli anlatım state'leri
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);

  // Geri bildirimi sesli dinleme state'leri
  const [isSpeaking, setIsSpeaking] = useState(false);
  const audioPlayerRef = useRef(null);

  const isDark = theme === "dark";

  const stopAudio = () => {
    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
      if (audioPlayerRef.current.src) {
        URL.revokeObjectURL(audioPlayerRef.current.src);
      }
      audioPlayerRef.current = null;
    }
    setIsSpeaking(false);
  };

  useEffect(() => {
    if (!isOpen) {
      stopAudio();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.stop();
      }
      setIsRecording(false);
    }
    return () => stopAudio();
  }, [isOpen]);

  if (!isOpen) return null;

  const startRecording = async () => {
    setError("");
    stopAudio();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : MediaRecorder.isTypeSupported("audio/mp4")
        ? "audio/mp4"
        : "";

      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      audioChunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) audioChunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, {
          type: mimeType || "audio/webm",
        });

        if (blob.size < 400) {
          setError("Ses çok kısa kaldı, biraz daha uzun konuşup tekrar dene.");
          return;
        }

        setIsTranscribing(true);
        try {
          const form = new FormData();
          form.append("audio", blob, mimeType.includes("mp4") ? "anlatim.mp4" : "anlatim.webm");
          const res = await fetch(`${apiBase}/api/transcribe`, {
            method: "POST",
            body: form,
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || "Ses yazıya çevrilemedi.");
          if (data.text) {
            setExplanation((prev) => (prev.trim() ? `${prev.trim()} ${data.text}` : data.text));
          }
        } catch (err) {
          setError(err.message || "Ses işlenirken hata oluştu.");
        } finally {
          setIsTranscribing(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch {
      setError("Mikrofon izni alınamadı. Tarayıcı ayarlarından mikrofon erişimine izin ver.");
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
  };

  const handleEvaluate = async () => {
    if (!explanation.trim() || explanation.trim().length < 15) {
      setError("Lütfen konuyu en az birkaç cümleyle kendi sözlerinle anlat.");
      return;
    }
    setError("");
    stopAudio();
    setLoading(true);

    try {
      const res = await fetch(`${apiBase}/api/feynman`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lessonText,
          studentExplanation: explanation,
          previousFollowUp,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Değerlendirme alınamadı.");
      setResult(data.result);
      setAttemptCount((c) => c + 1);
    } catch (err) {
      setError(err.message || "Sunucuya bağlanılamadı.");
    } finally {
      setLoading(false);
    }
  };

  const handleSpeakFeedback = async () => {
    if (isSpeaking) {
      stopAudio();
      return;
    }
    const textToRead = result?.spokenFeedback || result?.praise;
    if (!textToRead) return;

    setIsSpeaking(true);
    try {
      const res = await fetch(`${apiBase}/api/tts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: textToRead, voice: selectedVoice }),
      });
      if (!res.ok) throw new Error("Ses üretilemedi");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audioPlayerRef.current = audio;
      audio.onended = () => stopAudio();
      audio.onerror = () => stopAudio();
      await audio.play();
    } catch {
      stopAudio();
      setError("Sesli geri bildirim oynatılamadı.");
    }
  };

  const handleTryAgainWithFollowUp = () => {
    stopAudio();
    if (result?.followUpQuestion) {
      setPreviousFollowUp(result.followUpQuestion);
    }
    setResult(null);
  };

  const scoreColor =
    !result
      ? "#06B6D4"
      : result.score >= 80
      ? "#10B981"
      : result.score >= 55
      ? "#F59E0B"
      : "#EF4444";

  const surfaceBg = isDark ? "#0F172A" : "#FFFFFF";
  const cardBg = isDark ? "#1E293B" : "#F8FAFC";
  const borderCol = isDark ? "rgba(148,163,184,0.22)" : "#E2E8F0";
  const textMain = isDark ? "#F1F5F9" : "#0F172A";
  const textMuted = isDark ? "#94A3B8" : "#475569";

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        background: "rgba(2, 6, 23, 0.68)",
        backdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "740px",
          maxHeight: "90vh",
          overflowY: "auto",
          background: surfaceBg,
          color: textMain,
          borderRadius: "20px",
          border: `1px solid ${borderCol}`,
          boxShadow: "0 24px 60px rgba(0,0,0,0.35)",
          padding: "24px",
        }}
      >
        {/* Üst Başlık */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            marginBottom: "16px",
          }}
        >
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <span
                style={{
                  background: "linear-gradient(135deg, #1D4ED8, #06B6D4)",
                  color: "#fff",
                  fontSize: "0.75rem",
                  fontWeight: 700,
                  padding: "3px 10px",
                  borderRadius: "999px",
                }}
              >
                FEYNMAN MODU
              </span>
              {attemptCount > 0 && (
                <span style={{ fontSize: "0.8rem", color: textMuted }}>
                  Tur #{attemptCount}
                </span>
              )}
            </div>
            <h2 style={{ margin: "6px 0 2px", fontSize: "1.35rem", fontWeight: 800 }}>
              Şimdi Sen Anlat, Eksikleri Yakalayalım
            </h2>
            <p style={{ margin: 0, fontSize: "0.88rem", color: textMuted }}>
              Konuyu hiç bilmeyen bir arkadaşına anlatır gibi kendi cümlelerinle özetle.
            </p>
          </div>
          <button
            onClick={onClose}
            style={{
              background: "transparent",
              border: `1px solid ${borderCol}`,
              color: textMain,
              borderRadius: "10px",
              width: "36px",
              height: "36px",
              cursor: "pointer",
              fontSize: "1.1rem",
              fontWeight: 700,
            }}
            aria-label="Kapat"
          >
            ✕
          </button>
        </div>

        {/* Önceki Takip Sorusu İpucu */}
        {previousFollowUp && !result && (
          <div
            style={{
              background: isDark ? "rgba(6,182,212,0.12)" : "#ECFEFF",
              border: "1px solid rgba(6,182,212,0.4)",
              borderRadius: "12px",
              padding: "12px 14px",
              marginBottom: "14px",
              fontSize: "0.9rem",
            }}
          >
            <strong style={{ color: "#06B6D4" }}>Odaklanacağın Takip Sorusu: </strong>
            {previousFollowUp}
          </div>
        )}

        {/* Hata Mesajı */}
        {error && (
          <div
            style={{
              background: isDark ? "rgba(239,68,68,0.15)" : "#FEF2F2",
              border: "1px solid rgba(239,68,68,0.45)",
              color: isDark ? "#FCA5A5" : "#B91C1C",
              borderRadius: "12px",
              padding: "10px 14px",
              marginBottom: "14px",
              fontSize: "0.88rem",
            }}
          >
            {error}
          </div>
        )}

        {/* ANLATIM EKRANI */}
        {!result ? (
          <div>
            <textarea
              value={explanation}
              onChange={(e) => setExplanation(e.target.value)}
              rows={7}
              placeholder="Örnek: Bu derste temel olarak şu kavramdan bahsediliyor. Mantığı aslında günlük hayattaki..."
              style={{
                width: "100%",
                boxSizing: "border-box",
                borderRadius: "14px",
                border: `1px solid ${borderCol}`,
                background: cardBg,
                color: textMain,
                padding: "14px",
                fontSize: "0.96rem",
                lineHeight: 1.6,
                resize: "vertical",
                outline: "none",
              }}
            />

            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "10px",
                marginTop: "14px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <button
                  type="button"
                  onClick={isRecording ? stopRecording : startRecording}
                  disabled={isTranscribing || loading}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "8px",
                    padding: "10px 16px",
                    borderRadius: "12px",
                    border: "none",
                    cursor: "pointer",
                    fontWeight: 700,
                    fontSize: "0.9rem",
                    background: isRecording ? "#EF4444" : cardBg,
                    color: isRecording ? "#FFFFFF" : textMain,
                    outline: isRecording ? "none" : `1px solid ${borderCol}`,
                  }}
                >
                  {isRecording
                    ? "⏹ Kaydı Bitir"
                    : isTranscribing
                    ? "⏳ Ses Yazıya Çevriliyor..."
                    : "🎙️ Sesli Anlat"}
                </button>

                {explanation.trim() && (
                  <button
                    type="button"
                    onClick={() => setExplanation("")}
                    style={{
                      background: "transparent",
                      border: "none",
                      color: textMuted,
                      cursor: "pointer",
                      fontSize: "0.85rem",
                    }}
                  >
                    Temizle
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={handleEvaluate}
                disabled={loading || isRecording || isTranscribing}
                style={{
                  padding: "11px 22px",
                  borderRadius: "12px",
                  border: "none",
                  cursor: loading ? "wait" : "pointer",
                  fontWeight: 700,
                  fontSize: "0.95rem",
                  color: "#FFFFFF",
                  background: "linear-gradient(135deg, #1D4ED8, #06B6D4)",
                  opacity: loading || isRecording || isTranscribing ? 0.65 : 1,
                }}
              >
                {loading ? "Analiz Ediliyor..." : "Anlatımımı Değerlendir →"}
              </button>
            </div>
          </div>
        ) : (
          /* SONUÇ / KARNE EKRANI */
          <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
            {/* Skor Kartı */}
            <div
              style={{
                background: cardBg,
                border: `1px solid ${borderCol}`,
                borderRadius: "16px",
                padding: "16px 18px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: "12px",
                }}
              >
                <div>
                  <div style={{ fontSize: "0.82rem", color: textMuted, fontWeight: 600 }}>
                    KAVRAMA SKORU
                  </div>
                  <div style={{ display: "flex", alignItems: "baseline", gap: "10px" }}>
                    <span style={{ fontSize: "2.1rem", fontWeight: 800, color: scoreColor }}>
                      %{result.score}
                    </span>
                    <span style={{ fontSize: "1rem", fontWeight: 700 }}>{result.level}</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleSpeakFeedback}
                  style={{
                    padding: "9px 15px",
                    borderRadius: "10px",
                    border: `1px solid ${borderCol}`,
                    background: isSpeaking ? "#06B6D4" : surfaceBg,
                    color: isSpeaking ? "#fff" : textMain,
                    fontWeight: 700,
                    fontSize: "0.86rem",
                    cursor: "pointer",
                  }}
                >
                  {isSpeaking ? "⏹ Dinlemeyi Durdur" : "🔊 Geri Bildirimi Dinle"}
                </button>
              </div>

              {/* İlerleme Çubuğu */}
              <div
                style={{
                  height: "9px",
                  borderRadius: "999px",
                  background: isDark ? "#334155" : "#E2E8F0",
                  overflow: "hidden",
                  marginTop: "10px",
                }}
              >
                <div
                  style={{
                    width: `${result.score}%`,
                    height: "100%",
                    background: scoreColor,
                    transition: "width 0.5s ease",
                  }}
                />
              </div>

              <p style={{ margin: "12px 0 0", fontSize: "0.93rem", lineHeight: 1.55 }}>
                {result.praise}
              </p>
            </div>

            {/* Doğru Yakalananlar */}
            {result.correctPoints.length > 0 && (
              <div
                style={{
                  background: isDark ? "rgba(16,185,129,0.1)" : "#ECFDF5",
                  border: "1px solid rgba(16,185,129,0.35)",
                  borderRadius: "14px",
                  padding: "14px 16px",
                }}
              >
                <div style={{ fontWeight: 800, color: "#10B981", marginBottom: "8px" }}>
                  ✓ Doğru Yakaladıkların
                </div>
                <ul style={{ margin: 0, paddingLeft: "18px", lineHeight: 1.6, fontSize: "0.9rem" }}>
                  {result.correctPoints.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Eksik Kalanlar */}
            {result.missingPoints.length > 0 && (
              <div
                style={{
                  background: isDark ? "rgba(245,158,11,0.1)" : "#FFFBEB",
                  border: "1px solid rgba(245,158,11,0.4)",
                  borderRadius: "14px",
                  padding: "14px 16px",
                }}
              >
                <div style={{ fontWeight: 800, color: "#D97706", marginBottom: "8px" }}>
                  ⚠ Atladığın / Eksik Kısımlar
                </div>
                <ul style={{ margin: 0, paddingLeft: "18px", lineHeight: 1.6, fontSize: "0.9rem" }}>
                  {result.missingPoints.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Kavram Yanılgıları */}
            {result.misconceptions.length > 0 && (
              <div
                style={{
                  background: isDark ? "rgba(239,68,68,0.1)" : "#FEF2F2",
                  border: "1px solid rgba(239,68,68,0.4)",
                  borderRadius: "14px",
                  padding: "14px 16px",
                }}
              >
                <div style={{ fontWeight: 800, color: "#EF4444", marginBottom: "8px" }}>
                  ✕ Düzeltmen Gereken Noktalar
                </div>
                <ul style={{ margin: 0, paddingLeft: "18px", lineHeight: 1.6, fontSize: "0.9rem" }}>
                  {result.misconceptions.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Meraklı Öğrenci Takip Sorusu */}
            {result.followUpQuestion && (
              <div
                style={{
                  background: isDark ? "rgba(6,182,212,0.12)" : "#ECFEFF",
                  border: "1px solid rgba(6,182,212,0.4)",
                  borderRadius: "14px",
                  padding: "14px 16px",
                }}
              >
                <div style={{ fontWeight: 800, color: "#06B6D4", marginBottom: "6px" }}>
                  💡 Meraklı Öğrenci Sorusu
                </div>
                <p style={{ margin: 0, fontSize: "0.93rem", lineHeight: 1.55 }}>
                  {result.followUpQuestion}
                </p>
              </div>
            )}

            {/* Alt Butonlar */}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "4px" }}>
              <button
                type="button"
                onClick={handleTryAgainWithFollowUp}
                style={{
                  padding: "10px 18px",
                  borderRadius: "12px",
                  border: "none",
                  cursor: "pointer",
                  fontWeight: 700,
                  color: "#FFFFFF",
                  background: "linear-gradient(135deg, #1D4ED8, #06B6D4)",
                }}
              >
                Eksikleri Tamamla & Tekrar Anlat
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}