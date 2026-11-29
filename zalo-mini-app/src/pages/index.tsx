import React, { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, LogOut, Send, Table2, X } from "lucide-react";
import { HitlConfirmCard } from "../components/HitlConfirmCard";
import { QrScannerBtn } from "../components/QrScannerBtn";
import { RichCard } from "../components/RichCard";
import { Robot3DAvatar, type RobotMood } from "../components/Robot3DAvatar";
import { VoiceOrb } from "../components/VoiceOrb";
import {
  blobToBase64,
  cancelHitlAction,
  confirmHitlAction,
  connectChatWebSocket,
  getApiUrl,
  sendChatText,
  sendChatVoice,
  sendFeedback,
  synthesizeTtsText,
  type WsChatEvent,
} from "../services/api";
import {
  ensurePlaybackAnalyser,
  getPlaybackAnalyser,
  getSharedAudio,
  unlockSharedAudio,
} from "../services/audio";
import type { AssistantResponse, ChatMessage, UserContext } from "../types";

interface HomePageProps {
  token: string;
  user: UserContext;
  onLogout: () => void;
}

export const HomePage: React.FC<HomePageProps> = ({ token, user, onLogout }) => {
  const [sessionId] = useState<string>(() => `sess_${Date.now()}`);
  const [latestUserText, setLatestUserText] = useState<string>("");
  const [liveTranscript, setLiveTranscript] = useState("");
  const [latestAssistantMsg, setLatestAssistantMsg] = useState<ChatMessage>({
    id: "welcome",
    sender: "assistant",
    text: `Xin chào ${user.full_name}. Chạm micro bên dưới để nói chuyện trực tiếp với tôi.`,
  });
  const [activeCardMsg, setActiveCardMsg] = useState<ChatMessage | null>(null);
  const [showDataPanel, setShowDataPanel] = useState(false);
  const [showTextInput, setShowTextInput] = useState(false);

  const [inputText, setInputText] = useState("");
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [speakingLevel, setSpeakingLevel] = useState(0);
  const [handsFree, setHandsFree] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);
  const [robotMood, setRobotMood] = useState<RobotMood>("neutral");

  const playbackRafRef = useRef<number | null>(null);
  const feedbackAudioCacheRef = useRef<Record<string, string>>({});
  const moodTimerRef = useRef<number | null>(null);
  const feedbackReqSeqRef = useRef<number>(0);

  const chatWsRef = useRef<WebSocket | null>(null);
  const pendingReqMsgMapRef = useRef<Map<string, ChatMessage>>(new Map());
  const pendingAudioUserPostedRef = useRef<Set<string>>(new Set());

  const stopMeterLoop = useCallback(() => {
    if (playbackRafRef.current !== null) {
      window.cancelAnimationFrame(playbackRafRef.current);
      playbackRafRef.current = null;
    }
    setSpeakingLevel(0);
  }, []);

  const startMeterLoop = useCallback(() => {
    stopMeterLoop();
    const analyser = getPlaybackAnalyser();
    if (!analyser) return;
    const data = new Uint8Array(analyser.fftSize);
    const tick = () => {
      analyser.getByteTimeDomainData(data);
      let sumSq = 0;
      for (let i = 0; i < data.length; i += 1) {
        const norm = (data[i] - 128) / 128;
        sumSq += norm * norm;
      }
      const rms = Math.sqrt(sumSq / data.length);
      setSpeakingLevel(Math.min(1, rms * 4.2));
      playbackRafRef.current = window.requestAnimationFrame(tick);
    };
    playbackRafRef.current = window.requestAnimationFrame(tick);
  }, [stopMeterLoop]);

  const stopSpeaking = useCallback(() => {
    stopMeterLoop();
    const audio = getSharedAudio();
    audio.pause();
    audio.currentTime = 0;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
  }, [stopMeterLoop]);

  const unlockAudio = useCallback(() => {
    unlockSharedAudio();
  }, []);

  useEffect(() => {
    const handleFirstGesture = () => {
      unlockAudio();
    };
    window.addEventListener("pointerdown", handleFirstGesture, { once: true });
    window.addEventListener("keydown", handleFirstGesture, { once: true });
    return () => {
      window.removeEventListener("pointerdown", handleFirstGesture);
      window.removeEventListener("keydown", handleFirstGesture);
    };
  }, [unlockAudio]);

  const speakWithBrowserFallback = useCallback(
    (text: string) => {
      if (!("speechSynthesis" in window) || !text.trim()) {
        setIsSpeaking(false);
        return;
      }
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "vi-VN";
      utter.rate = 1.05;
      const voices = window.speechSynthesis.getVoices();
      const preferredVoice =
        voices.find((v) => v.lang.toLowerCase().startsWith("vi") && /hoaimy|linh|female/i.test(v.name)) ||
        voices.find((v) => v.lang.toLowerCase().startsWith("vi"));
      if (preferredVoice) {
        utter.voice = preferredVoice;
      }
      utter.onstart = () => setIsSpeaking(true);
      utter.onend = () => {
        setIsSpeaking(false);
        setSpeakingLevel(0);
      };
      utter.onerror = () => {
        setIsSpeaking(false);
        setSpeakingLevel(0);
      };
      window.speechSynthesis.speak(utter);
    },
    [],
  );

  const playVoiceResponse = useCallback(
    (audioUrl: string | null, fallbackText: string) => {
      stopMeterLoop();
      const audio = getSharedAudio();
      audio.pause();
      audio.currentTime = 0;
      if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }

      if (!audioUrl) {
        speakWithBrowserFallback(fallbackText);
        return;
      }

      setIsSpeaking(true);
      ensurePlaybackAnalyser(audio);
      audio.muted = false;
      audio.src = getApiUrl(audioUrl);
      audio.onplay = () => {
        setIsSpeaking(true);
        startMeterLoop();
      };
      audio.onended = () => {
        stopMeterLoop();
        setIsSpeaking(false);
      };
      audio.onerror = () => {
        stopMeterLoop();
        speakWithBrowserFallback(fallbackText);
      };
      void audio.play().catch(() => {
        stopMeterLoop();
        speakWithBrowserFallback(fallbackText);
      });
    },
    [speakWithBrowserFallback, startMeterLoop, stopMeterLoop],
  );

  const applyAssistantReply = useCallback(
    (resp: AssistantResponse, options?: { autoPlay?: boolean; reqId?: string }) => {
      const msg: ChatMessage = {
        id: `asst_${Date.now()}_${Math.random()}`,
        sender: "assistant",
        text: resp.voice_summary || resp.text_detail,
        response: resp,
        hitlStatus: resp.ui_card_type === "HITL_PRINT_CONFIRM" ? "PENDING_CONFIRM" : undefined,
        feedback: null,
      };
      if (options?.reqId) {
        pendingReqMsgMapRef.current.set(options.reqId, msg);
      }
      setLatestAssistantMsg(msg);

      if (resp.ui_card_type && resp.ui_card_type !== "NONE") {
        setActiveCardMsg(msg);
        setShowDataPanel(true);
      } else {
        setShowDataPanel(false);
      }

      if (options?.autoPlay !== false && (resp.audio_url || resp.voice_summary)) {
        playVoiceResponse(resp.audio_url, resp.voice_summary);
      }
      return msg;
    },
    [playVoiceResponse],
  );

  // Persistent Realtime Chat WebSocket
  useEffect(() => {
    let closedByUser = false;
    let reconnectTimer: number | null = null;

    const handleWsEvent = (evt: WsChatEvent) => {
      const reqId = evt.request_id || "";
      if (evt.type === "transcript") {
        if (reqId && !pendingAudioUserPostedRef.current.has(reqId)) {
          pendingAudioUserPostedRef.current.add(reqId);
          setLatestUserText(evt.transcript);
        }
        return;
      }

      if (evt.type === "assistant_text") {
        setBusy(false);
        applyAssistantReply(evt.response, { autoPlay: false, reqId });
        return;
      }

      if (evt.type === "tts_audio") {
        const inlineAudioSrc = evt.audio_base64
          ? `data:audio/mpeg;base64,${evt.audio_base64}`
          : evt.audio_url;
        const targetMsg = reqId ? pendingReqMsgMapRef.current.get(reqId) : undefined;
        if (targetMsg && targetMsg.response) {
          pendingReqMsgMapRef.current.delete(reqId);
          const updated: ChatMessage = {
            ...targetMsg,
            response: {
              ...targetMsg.response,
              audio_url: inlineAudioSrc ?? evt.audio_url,
              tts_available: evt.tts_available,
              trace_id: evt.trace_id ?? targetMsg.response.trace_id,
            },
          };
          setLatestAssistantMsg((prev) => (prev.id === updated.id ? updated : prev));
          setActiveCardMsg((prev) => (prev && prev.id === updated.id ? updated : prev));
        }
        playVoiceResponse(inlineAudioSrc ?? null, evt.voice_summary);
        return;
      }

      if (evt.type === "error") {
        setBusy(false);
        setLatestAssistantMsg({
          id: `err_${Date.now()}`,
          sender: "assistant",
          text: evt.error,
        });
      }
    };

    const connect = () => {
      const ws = connectChatWebSocket(token, handleWsEvent, (connected) => {
        setWsConnected(connected);
        if (!connected && !closedByUser) {
          reconnectTimer = window.setTimeout(connect, 2000);
        }
      });
      chatWsRef.current = ws;
    };

    connect();
    return () => {
      closedByUser = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      chatWsRef.current?.close();
      chatWsRef.current = null;
    };
  }, [applyAssistantReply, playVoiceResponse, token]);

  // Speak welcome greeting immediately when entering HomePage after login
  useEffect(() => {
    let cancelled = false;
    const greeting = `Xin chào ${user.full_name}. Tôi có thể giúp gì cho bạn?`;
    setLatestAssistantMsg((prev) => ({
      ...prev,
      text: greeting,
    }));
    void synthesizeTtsText(token, greeting).then((res) => {
      if (cancelled) return;
      const src = res.audio_base64 ? `data:audio/mpeg;base64,${res.audio_base64}` : res.audio_url;
      setLatestAssistantMsg((prev) => ({
        ...prev,
        text: greeting,
        response: {
          voice_summary: greeting,
          text_detail: greeting,
          ui_card_type: "NONE",
          ui_card_data: null,
          hitl_action_id: null,
          audio_url: src ?? null,
          tts_available: res.tts_available,
        },
      }));
      playVoiceResponse(src ?? null, greeting);
    });
    return () => {
      cancelled = true;
    };
  }, [playVoiceResponse, token, user.full_name]);

  useEffect(() => {
    return () => {
      stopSpeaking();
    };
  }, [stopSpeaking]);

  const submitTextQuery = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || busy) return;

      const activeQr = qrCode;
      setQrCode(null);
      const reqId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      pendingAudioUserPostedRef.current.add(reqId);

      setRobotMood("neutral");
      setLatestUserText(activeQr ? `${text} [QR: ${activeQr}]` : text);
      setBusy(true);

      const ws = chatWsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: "text",
            request_id: reqId,
            progressive: true,
            message: text,
            session_id: sessionId,
            qr_code: activeQr || null,
          }),
        );
        return;
      }

      try {
        const resp = await sendChatText(token, text, sessionId, activeQr);
        applyAssistantReply(resp);
      } catch (err) {
        setLatestAssistantMsg({
          id: `err_${Date.now()}`,
          sender: "assistant",
          text: err instanceof Error ? err.message : "Đã xảy ra lỗi khi gọi trợ lý.",
        });
      } finally {
        setBusy(false);
      }
    },
    [applyAssistantReply, busy, qrCode, sessionId, token],
  );

  const handleSendText = async (e?: React.FormEvent) => {
    e?.preventDefault();
    unlockAudio();
    const text = inputText.trim();
    if (!text || busy) return;
    setInputText("");
    setShowTextInput(false);
    await submitTextQuery(text);
  };

  const handleVoiceAudio = useCallback(
    async (blob: Blob, filename: string) => {
      if (busy) return;
      setBusy(true);
      const activeQr = qrCode;
      setQrCode(null);
      const reqId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

      const ws = chatWsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          const audioBase64 = await blobToBase64(blob);
          ws.send(
            JSON.stringify({
              type: "audio",
              request_id: reqId,
              progressive: true,
              audio_base64: audioBase64,
              filename,
              session_id: sessionId,
              qr_code: activeQr || null,
            }),
          );
          return;
        } catch {
          // fall back to REST upload below
        }
      }

      try {
        const result = await sendChatVoice(token, blob, filename, sessionId, activeQr);
        setLatestUserText(activeQr ? `${result.transcript} [QR: ${activeQr}]` : result.transcript);
        applyAssistantReply(result.response);
      } catch (err) {
        setLatestAssistantMsg({
          id: `err_${Date.now()}`,
          sender: "assistant",
          text: err instanceof Error ? err.message : "Lỗi xử lý giọng nói.",
        });
      } finally {
        setBusy(false);
      }
    },
    [applyAssistantReply, busy, qrCode, sessionId, token],
  );

  const handleConfirmHitl = async (msgId: string, actionId: string) => {
    await confirmHitlAction(token, actionId);
    setActiveCardMsg((prev) => (prev && prev.id === msgId ? { ...prev, hitlStatus: "PRINTED" } : prev));
  };

  const handleCancelHitl = async (msgId: string, actionId: string) => {
    await cancelHitlAction(token, actionId);
    setActiveCardMsg((prev) =>
      prev && prev.id === msgId ? { ...prev, hitlStatus: "CANCELLED" } : prev,
    );
  };

  const handleFeedback = async (fb: "thumbs_up" | "thumbs_down") => {
    const traceId = latestAssistantMsg.response?.trace_id;
    if (!traceId) return;
    if (latestAssistantMsg.feedback === fb && isSpeaking) {
      return;
    }
    unlockAudio();
    const seq = ++feedbackReqSeqRef.current;
    setLatestAssistantMsg((prev) => ({ ...prev, feedback: fb }));
    setRobotMood(fb === "thumbs_up" ? "happy" : "sad");
    if (moodTimerRef.current !== null) {
      window.clearTimeout(moodTimerRef.current);
    }
    moodTimerRef.current = window.setTimeout(() => {
      setRobotMood("neutral");
      moodTimerRef.current = null;
    }, 5500);
    void sendFeedback(token, traceId, fb).catch(() => {});

    const ackText =
      fb === "thumbs_up"
        ? "Cảm ơn bạn đã đánh giá tích cực! Tôi sẽ tiếp tục hỗ trợ bạn thật tốt."
        : "Xin lỗi bạn vì câu trả lời chưa như ý. Tôi đã ghi nhận góp ý để cải thiện hơn ạ.";

    const cachedSrc = feedbackAudioCacheRef.current[fb];
    if (cachedSrc) {
      playVoiceResponse(cachedSrc, ackText);
      return;
    }

    const tts = await synthesizeTtsText(token, ackText).catch(() => ({
      audio_url: null,
      audio_base64: null,
      tts_available: false,
    }));
    if (feedbackReqSeqRef.current !== seq) return;
    const src = tts.audio_base64 ? `data:audio/mpeg;base64,${tts.audio_base64}` : tts.audio_url;
    if (src) {
      feedbackAudioCacheRef.current[fb] = src;
    }
    playVoiceResponse(src ?? null, ackText);
  };

  const hasCardData = Boolean(
    showDataPanel &&
      activeCardMsg?.response &&
      activeCardMsg.response.ui_card_type !== "NONE",
  );

  const bubbleText = busy
    ? "Đang suy nghĩ câu trả lời..."
    : latestAssistantMsg.response?.voice_summary || latestAssistantMsg.text;

  return (
    <div className="h-screen flex flex-col bg-gradient-to-b from-slate-950 via-slate-900 to-slate-950 text-slate-100">
      {/* Header */}
      <header className="px-4 py-3 bg-slate-900/80 border-b border-slate-800 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <img
            src="/brand-logo.png"
            alt="Logo"
            className="w-8 h-8 rounded-lg object-contain bg-slate-950/80 p-0.5 border border-slate-700/80"
          />
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-white">ERP 3D Voice Assistant</span>
              <span
                className={`inline-block w-2 h-2 rounded-full ${
                  wsConnected ? "bg-emerald-400" : "bg-amber-400"
                }`}
                title={wsConnected ? "Realtime WebSocket đã kết nối" : "Đang dùng HTTP dự phòng"}
              />
            </div>
            <div className="text-[11px] text-slate-400">
              {user.employee_code} • {user.role} • Kho: {user.allowed_warehouses.join(", ")}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {activeCardMsg?.response && activeCardMsg.response.ui_card_type !== "NONE" && !showDataPanel && (
            <button
              type="button"
              onClick={() => setShowDataPanel(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-500/20 border border-sky-400/40 text-xs text-sky-300 hover:bg-sky-500/30"
              title="Mở lại bảng dữ liệu gần nhất"
            >
              <Table2 className="w-3.5 h-3.5" /> Dữ liệu
            </button>
          )}
          <button
            type="button"
            onClick={onLogout}
            className="p-2 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white"
            title="Đăng xuất"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Stage: 3D Robot centered by default; splits Left (Robot) + Right (Data Table/Card) when data is returned */}
      <main
        className={`flex-1 overflow-y-auto px-4 py-3 flex flex-col items-center justify-center gap-4 ${
          hasCardData ? "md:flex-row md:items-stretch md:justify-center md:gap-5" : ""
        }`}
      >
        <div
          className={`flex flex-col items-center justify-center transition-all duration-300 ${
            hasCardData ? "w-full md:w-[360px] lg:w-[400px] shrink-0" : "w-full max-w-md"
          }`}
        >
          <Robot3DAvatar
            isSpeaking={isSpeaking}
            isListening={isListening}
            isThinking={busy}
            speakingLevel={speakingLevel}
            micLevel={micLevel}
            speechText={bubbleText}
            userSubtitle={liveTranscript || latestUserText}
            compact={false}
            pointingRight={hasCardData}
            mood={robotMood}
            canReplay={Boolean(latestAssistantMsg.response)}
            onReplayToggle={() => {
              unlockAudio();
              if (isSpeaking) {
                stopSpeaking();
              } else if (latestAssistantMsg.response) {
                playVoiceResponse(
                  latestAssistantMsg.response.audio_url,
                  latestAssistantMsg.response.voice_summary || latestAssistantMsg.text,
                );
              }
            }}
            traceId={latestAssistantMsg.response?.trace_id}
            feedback={latestAssistantMsg.feedback}
            onFeedback={(fb) => void handleFeedback(fb)}
          />
        </div>

        {hasCardData && activeCardMsg?.response && (
          <section className="w-full md:flex-1 md:min-w-0 md:max-w-3xl rounded-2xl bg-slate-900/95 border border-slate-700/80 p-4 shadow-2xl flex flex-col md:max-h-full overflow-hidden">
            <div className="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-800 shrink-0">
              <span className="text-xs font-semibold uppercase tracking-wider text-sky-300">
                Dữ liệu chi tiết ({activeCardMsg.response.ui_card_type})
              </span>
              <button
                type="button"
                onClick={() => setShowDataPanel(false)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-xs text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="w-3.5 h-3.5" /> Đóng bảng
              </button>
            </div>

            <div className="overflow-y-auto pr-1 space-y-2">
              {!activeCardMsg.response.ui_card_data && activeCardMsg.response.text_detail && (
                <div className="text-xs text-slate-300 whitespace-pre-wrap leading-relaxed">
                  {activeCardMsg.response.text_detail}
                </div>
              )}

              <RichCard
                cardType={activeCardMsg.response.ui_card_type}
                cardData={activeCardMsg.response.ui_card_data}
              />

              {activeCardMsg.response.ui_card_type === "HITL_PRINT_CONFIRM" &&
                activeCardMsg.response.hitl_action_id && (
                  <HitlConfirmCard
                    hitlActionId={activeCardMsg.response.hitl_action_id}
                    cardData={activeCardMsg.response.ui_card_data}
                    status={activeCardMsg.hitlStatus || "PENDING_CONFIRM"}
                    onConfirm={(aid) => handleConfirmHitl(activeCardMsg.id, aid)}
                    onCancel={(aid) => handleCancelHitl(activeCardMsg.id, aid)}
                  />
                )}
            </div>
          </section>
        )}
      </main>

      {/* Bottom Voice Orb & Collapsible Text/QR Input Bar */}
      <footer className="border-t border-slate-800/80 bg-slate-900/90 px-3 pt-2 pb-3 space-y-2">
        {qrCode && (
          <div className="max-w-xl mx-auto flex items-center justify-between bg-sky-950/70 border border-sky-700/50 rounded-lg px-3 py-1.5 text-xs text-sky-200">
            <span>Đã quét QR: <strong>{qrCode}</strong></span>
            <button type="button" onClick={() => setQrCode(null)}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {showTextInput && (
          <form
            onSubmit={(e) => void handleSendText(e)}
            className="max-w-xl mx-auto flex items-center gap-2"
          >
            <input
              type="text"
              autoFocus
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder="Hỏi tồn kho, quy trình SOP hoặc lệnh in tem..."
              className="flex-1 rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2 text-sm text-white focus:outline-none focus:border-sky-500"
            />
            <button
              type="submit"
              disabled={busy || !inputText.trim()}
              className="p-2 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-slate-950"
              title="Gửi"
            >
              <Send className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setShowTextInput(false)}
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300"
              title="Ẩn khung nhập chữ"
            >
              <X className="w-4 h-4" />
            </button>
          </form>
        )}

        <div className="max-w-xl mx-auto flex items-center justify-center gap-5">
          <QrScannerBtn onScanned={(code) => setQrCode(code)} disabled={busy} />
          <VoiceOrb
            isSpeaking={isSpeaking}
            disabled={busy}
            handsFree={handsFree}
            onToggleHandsFree={() => setHandsFree((prev) => !prev)}
            onUserInteraction={unlockAudio}
            onInterruptSpeaking={stopSpeaking}
            onListeningChange={setIsListening}
            onMicLevelChange={setMicLevel}
            onLiveTranscriptChange={setLiveTranscript}
            onTranscriptReady={(text) => void submitTextQuery(text)}
            onAudioRecorded={(blob, name) => void handleVoiceAudio(blob, name)}
          />
          <button
            type="button"
            onClick={() => setShowTextInput((prev) => !prev)}
            disabled={busy}
            title={showTextInput ? "Ẩn bàn phím nhập chữ" : "Nhập câu hỏi bằng chữ"}
            className={`p-2.5 rounded-xl border transition disabled:opacity-50 ${
              showTextInput
                ? "bg-sky-500/20 border-sky-400/60 text-sky-300"
                : "bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200"
            }`}
          >
            <Keyboard className="w-5 h-5" />
          </button>
        </div>
      </footer>
    </div>
  );
};
