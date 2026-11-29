import React, { useCallback, useEffect, useRef, useState } from "react";
import { LogOut, Send, ThumbsDown, ThumbsUp, Volume2, VolumeX, X } from "lucide-react";
import { AlertBanner } from "../components/AlertBanner";
import { HitlConfirmCard } from "../components/HitlConfirmCard";
import { QrScannerBtn } from "../components/QrScannerBtn";
import { RichCard } from "../components/RichCard";
import { VoiceOrb } from "../components/VoiceOrb";
import {
  blobToBase64,
  cancelHitlAction,
  confirmHitlAction,
  connectAlertsWebSocket,
  connectChatWebSocket,
  fetchActiveAlerts,
  getApiUrl,
  sendChatText,
  sendChatVoice,
  sendFeedback,
  type WsChatEvent,
} from "../services/api";
import type { AlertItem, AssistantResponse, ChatMessage, UserContext } from "../types";

interface HomePageProps {
  token: string;
  user: UserContext;
  onLogout: () => void;
}

const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

export const HomePage: React.FC<HomePageProps> = ({ token, user, onLogout }) => {
  const [sessionId] = useState<string>(() => `sess_${Date.now()}`);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      sender: "assistant",
      text: `Xin chào ${user.full_name} (${user.role}). Chạm micro để nói chuyện trực tiếp với trợ lý.`,
    },
  ]);
  const [inputText, setInputText] = useState("");
  const [liveTranscript, setLiveTranscript] = useState("");
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [handsFree, setHandsFree] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUnlockedRef = useRef<boolean>(false);
  const chatWsRef = useRef<WebSocket | null>(null);
  const pendingReqMsgMapRef = useRef<Map<string, string>>(new Map());
  const pendingAudioUserPostedRef = useRef<Set<string>>(new Set());
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, liveTranscript]);

  const stopSpeaking = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
    setSpeakingMsgId(null);
  }, []);

  const unlockAudio = useCallback(() => {
    if (!audioRef.current) {
      audioRef.current = new Audio();
    }
    if (!audioUnlockedRef.current) {
      const audio = audioRef.current;
      audio.src = SILENT_WAV_DATA_URI;
      audio.muted = true;
      void audio
        .play()
        .then(() => {
          audio.pause();
          audio.currentTime = 0;
          audio.muted = false;
          audioUnlockedRef.current = true;
        })
        .catch(() => {
          audio.muted = false;
        });
    }
  }, []);

  const speakWithBrowserFallback = useCallback(
    (text: string, msgId?: string) => {
      if (!("speechSynthesis" in window) || !text.trim()) {
        setIsSpeaking(false);
        setSpeakingMsgId(null);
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
      utter.onstart = () => {
        setIsSpeaking(true);
        setSpeakingMsgId(msgId || null);
      };
      utter.onend = () => {
        setIsSpeaking(false);
        setSpeakingMsgId(null);
      };
      utter.onerror = () => {
        setIsSpeaking(false);
        setSpeakingMsgId(null);
      };
      window.speechSynthesis.speak(utter);
    },
    [],
  );

  const playVoiceResponse = useCallback(
    (audioUrl: string | null, fallbackText: string, msgId?: string) => {
      stopSpeaking();
      if (!audioUrl) {
        speakWithBrowserFallback(fallbackText, msgId);
        return;
      }

      if (!audioRef.current) {
        audioRef.current = new Audio();
      }
      const audio = audioRef.current;
      audio.muted = false;
      audio.src = getApiUrl(audioUrl);
      audio.onplay = () => {
        setIsSpeaking(true);
        setSpeakingMsgId(msgId || null);
      };
      audio.onended = () => {
        setIsSpeaking(false);
        setSpeakingMsgId(null);
      };
      audio.onerror = () => {
        speakWithBrowserFallback(fallbackText, msgId);
      };
      void audio.play().catch(() => {
        speakWithBrowserFallback(fallbackText, msgId);
      });
    },
    [speakWithBrowserFallback, stopSpeaking],
  );

  const appendAssistantReply = useCallback(
    (resp: AssistantResponse, options?: { autoPlay?: boolean; reqId?: string }) => {
      const msgId = `asst_${Date.now()}_${Math.random()}`;
      if (options?.reqId) {
        pendingReqMsgMapRef.current.set(options.reqId, msgId);
      }
      setMessages((prev) => [
        ...prev,
        {
          id: msgId,
          sender: "assistant",
          text: resp.text_detail || resp.voice_summary,
          response: resp,
          hitlStatus: resp.ui_card_type === "HITL_PRINT_CONFIRM" ? "PENDING_CONFIRM" : undefined,
          feedback: null,
        },
      ]);
      if (options?.autoPlay !== false && (resp.audio_url || resp.voice_summary)) {
        playVoiceResponse(resp.audio_url, resp.voice_summary, msgId);
      }
      return msgId;
    },
    [playVoiceResponse],
  );

  // Alerts WebSocket
  useEffect(() => {
    void fetchActiveAlerts(token).then((initial) => {
      if (initial.length > 0) setAlerts(initial);
    });
    const ws = connectAlertsWebSocket(token, (incoming) => {
      setAlerts((prev) => {
        const existingKeys = new Set(prev.map((a) => a.alert_key));
        const fresh = incoming.filter((a) => !existingKeys.has(a.alert_key));
        return [...fresh, ...prev];
      });
    });
    return () => {
      ws.close();
    };
  }, [token]);

  // Persistent Realtime Chat WebSocket with auto-reconnect
  useEffect(() => {
    let closedByUser = false;
    let reconnectTimer: number | null = null;

    const handleWsEvent = (evt: WsChatEvent) => {
      const reqId = evt.request_id || "";
      if (evt.type === "transcript") {
        if (reqId && !pendingAudioUserPostedRef.current.has(reqId)) {
          pendingAudioUserPostedRef.current.add(reqId);
          setMessages((prev) => [
            ...prev,
            { id: `usr_${Date.now()}`, sender: "user", text: evt.transcript },
          ]);
        }
        return;
      }

      if (evt.type === "assistant_text") {
        setBusy(false);
        appendAssistantReply(evt.response, { autoPlay: false, reqId });
        return;
      }

      if (evt.type === "tts_audio") {
        const inlineAudioSrc = evt.audio_base64
          ? `data:audio/mpeg;base64,${evt.audio_base64}`
          : evt.audio_url;
        const targetMsgId = reqId ? pendingReqMsgMapRef.current.get(reqId) : undefined;
        if (targetMsgId) {
          pendingReqMsgMapRef.current.delete(reqId);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === targetMsgId && m.response
                ? {
                    ...m,
                    response: {
                      ...m.response,
                      audio_url: inlineAudioSrc ?? evt.audio_url,
                      tts_available: evt.tts_available,
                      trace_id: evt.trace_id ?? m.response.trace_id,
                    },
                  }
                : m,
            ),
          );
        }
        playVoiceResponse(inlineAudioSrc ?? null, evt.voice_summary, targetMsgId);
        return;
      }

      if (evt.type === "error") {
        setBusy(false);
        setMessages((prev) => [
          ...prev,
          { id: `err_${Date.now()}`, sender: "assistant", text: evt.error },
        ]);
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
  }, [appendAssistantReply, playVoiceResponse, token]);

  const submitTextQuery = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || busy) return;

      const activeQr = qrCode;
      setQrCode(null);
      const reqId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      pendingAudioUserPostedRef.current.add(reqId);

      setMessages((prev) => [
        ...prev,
        { id: `usr_${Date.now()}`, sender: "user", text: activeQr ? `${text} [QR: ${activeQr}]` : text },
      ]);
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
        appendAssistantReply(resp);
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: `err_${Date.now()}`,
            sender: "assistant",
            text: err instanceof Error ? err.message : "Đã xảy ra lỗi khi gọi trợ lý.",
          },
        ]);
      } finally {
        setBusy(false);
      }
    },
    [appendAssistantReply, busy, qrCode, sessionId, token],
  );

  const handleSendText = async (e?: React.FormEvent) => {
    e?.preventDefault();
    unlockAudio();
    const text = inputText.trim();
    if (!text || busy) return;
    setInputText("");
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
        setMessages((prev) => [
          ...prev,
          {
            id: `usr_${Date.now()}`,
            sender: "user",
            text: activeQr ? `${result.transcript} [QR: ${activeQr}]` : result.transcript,
          },
        ]);
        appendAssistantReply(result.response);
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: `err_${Date.now()}`,
            sender: "assistant",
            text: err instanceof Error ? err.message : "Lỗi xử lý giọng nói.",
          },
        ]);
      } finally {
        setBusy(false);
      }
    },
    [appendAssistantReply, busy, qrCode, sessionId, token],
  );

  const handleConfirmHitl = async (msgId: string, actionId: string) => {
    await confirmHitlAction(token, actionId);
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, hitlStatus: "PRINTED" } : m)),
    );
  };

  const handleCancelHitl = async (msgId: string, actionId: string) => {
    await cancelHitlAction(token, actionId);
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, hitlStatus: "CANCELLED" } : m)),
    );
  };

  const handleFeedback = async (msgId: string, traceId: string, fb: "thumbs_up" | "thumbs_down") => {
    setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, feedback: fb } : m)));
    await sendFeedback(token, traceId, fb).catch(() => {});
  };

  return (
    <div className="h-screen flex flex-col bg-slate-950 text-slate-100">
      {/* Header */}
      <header className="px-4 py-3 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-white">ERP Voice Assistant</span>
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
        <button
          type="button"
          onClick={onLogout}
          className="p-2 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white"
          title="Đăng xuất"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </header>

      {/* Realtime In-App Alert Banner (replaces paid Zalo OA) */}
      <AlertBanner
        alerts={alerts}
        onDismiss={(key) => setAlerts((prev) => prev.filter((a) => a.alert_key !== key))}
      />

      {/* Chat Stream */}
      <main className="flex-1 overflow-y-auto px-3.5 py-4 space-y-3">
        {messages.map((msg) => {
          const isMsgSpeaking = speakingMsgId === msg.id && isSpeaking;
          return (
            <div
              key={msg.id}
              className={`flex ${msg.sender === "user" ? "justify-end" : "justify-start"}`}
            >
              <div
                className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-sm ${
                  msg.sender === "user"
                    ? "bg-sky-600 text-white rounded-br-sm"
                    : "bg-slate-900 border border-slate-800 text-slate-100 rounded-bl-sm"
                }`}
              >
                <div className="whitespace-pre-wrap leading-relaxed">{msg.text}</div>

                {msg.response && (
                  <>
                    <RichCard
                      cardType={msg.response.ui_card_type}
                      cardData={msg.response.ui_card_data}
                    />
                    {msg.response.ui_card_type === "HITL_PRINT_CONFIRM" &&
                      msg.response.hitl_action_id && (
                        <HitlConfirmCard
                          hitlActionId={msg.response.hitl_action_id}
                          cardData={msg.response.ui_card_data}
                          status={msg.hitlStatus || "PENDING_CONFIRM"}
                          onConfirm={(aid) => handleConfirmHitl(msg.id, aid)}
                          onCancel={(aid) => handleCancelHitl(msg.id, aid)}
                        />
                      )}
                    <div className="flex items-center justify-between gap-2 mt-2 pt-1.5 border-t border-slate-800/80 text-slate-400">
                      <button
                        type="button"
                        onClick={() => {
                          unlockAudio();
                          if (isMsgSpeaking) {
                            stopSpeaking();
                          } else {
                            playVoiceResponse(
                              msg.response!.audio_url,
                              msg.response!.voice_summary || msg.text,
                              msg.id,
                            );
                          }
                        }}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] hover:bg-slate-800 ${
                          isMsgSpeaking ? "text-sky-400" : "text-slate-300"
                        }`}
                      >
                        {isMsgSpeaking ? (
                          <>
                            <VolumeX className="w-3.5 h-3.5" /> Dừng đọc
                          </>
                        ) : (
                          <>
                            <Volume2 className="w-3.5 h-3.5" /> Nghe lại
                          </>
                        )}
                      </button>

                      {msg.response.trace_id && (
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px]">Đánh giá:</span>
                          <button
                            type="button"
                            onClick={() =>
                              void handleFeedback(msg.id, msg.response!.trace_id!, "thumbs_up")
                            }
                            className={`p-1 rounded hover:bg-slate-800 ${
                              msg.feedback === "thumbs_up" ? "text-emerald-400" : ""
                            }`}
                          >
                            <ThumbsUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleFeedback(msg.id, msg.response!.trace_id!, "thumbs_down")
                            }
                            className={`p-1 rounded hover:bg-slate-800 ${
                              msg.feedback === "thumbs_down" ? "text-rose-400" : ""
                            }`}
                          >
                            <ThumbsDown className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          );
        })}
        {liveTranscript && (
          <div className="flex justify-end">
            <div className="max-w-[85%] rounded-2xl px-3.5 py-2 text-sm bg-sky-900/60 border border-sky-500/40 text-sky-100 italic">
              {liveTranscript}...
            </div>
          </div>
        )}
        {busy && (
          <div className="text-xs text-slate-400 animate-pulse px-2">Trợ lý đang xử lý...</div>
        )}
        <div ref={bottomRef} />
      </main>

      {/* Bottom Voice Orb & Text/QR Input Bar */}
      <footer className="border-t border-slate-800 bg-slate-900/95 px-3 pt-2.5 pb-4 space-y-2.5">
        {qrCode && (
          <div className="flex items-center justify-between bg-sky-950/70 border border-sky-700/50 rounded-lg px-3 py-1.5 text-xs text-sky-200">
            <span>Đã quét QR: <strong>{qrCode}</strong></span>
            <button type="button" onClick={() => setQrCode(null)}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <form onSubmit={(e) => void handleSendText(e)} className="flex items-center gap-2">
          <QrScannerBtn onScanned={(code) => setQrCode(code)} disabled={busy} />
          <input
            type="text"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder="Hỏi tồn kho, quy trình SOP hoặc lệnh in tem..."
            className="flex-1 rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-sky-500"
          />
          <button
            type="submit"
            disabled={busy || !inputText.trim()}
            className="p-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-slate-950"
          >
            <Send className="w-5 h-5" />
          </button>
        </form>

        <div className="flex justify-center pt-1">
          <VoiceOrb
            isSpeaking={isSpeaking}
            disabled={busy}
            handsFree={handsFree}
            onToggleHandsFree={() => setHandsFree((prev) => !prev)}
            onUserInteraction={unlockAudio}
            onInterruptSpeaking={stopSpeaking}
            onLiveTranscriptChange={setLiveTranscript}
            onTranscriptReady={(text) => void submitTextQuery(text)}
            onAudioRecorded={(blob, name) => void handleVoiceAudio(blob, name)}
          />
        </div>
      </footer>
    </div>
  );
};
