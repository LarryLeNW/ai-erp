import React, { useCallback, useEffect, useRef, useState } from "react";
import { Mic, Radio, Square, Volume2 } from "lucide-react";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

interface VoiceOrbProps {
  isSpeaking: boolean;
  disabled?: boolean;
  handsFree: boolean;
  onToggleHandsFree: () => void;
  onUserInteraction: () => void;
  onInterruptSpeaking: () => void;
  onLiveTranscriptChange?: (text: string) => void;
  onTranscriptReady: (text: string) => void;
  onAudioRecorded: (blob: Blob, filename: string) => void;
}

const VAD_SPEECH_RMS = 0.025;
const VAD_SILENCE_RMS = 0.018;
const VAD_SILENCE_MS = 1100;
const MAX_RECORD_MS = 15000;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

export const VoiceOrb: React.FC<VoiceOrbProps> = ({
  isSpeaking,
  disabled = false,
  handsFree,
  onToggleHandsFree,
  onUserInteraction,
  onInterruptSpeaking,
  onLiveTranscriptChange,
  onTranscriptReady,
  onAudioRecorded,
}) => {
  const [recording, setRecording] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const vadTimerRef = useRef<number | null>(null);
  const maxTimerRef = useRef<number | null>(null);
  const prevSpeakingRef = useRef<boolean>(false);

  const cleanupMedia = useCallback(() => {
    if (vadTimerRef.current !== null) {
      window.clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    if (maxTimerRef.current !== null) {
      window.clearTimeout(maxTimerRef.current);
      maxTimerRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const stopAllCapture = useCallback(() => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
    }
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    }
    setRecording(false);
  }, []);

  const startMediaRecorderWithVad = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicError("Thiết bị không hỗ trợ ghi âm trình duyệt");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;

      const mimeType = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const type = recorder.mimeType || "audio/webm";
        const ext = type.includes("mp4") ? "m4a" : "webm";
        const blob = new Blob(chunksRef.current, { type });
        cleanupMedia();
        setRecording(false);
        if (blob.size > 0) {
          onAudioRecorded(blob, `voice.${ext}`);
        }
      };

      // Real-time Web Audio AnalyserNode for Siri wave scaling + Auto-VAD silence detection
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        const data = new Uint8Array(analyser.fftSize);

        let speechStarted = false;
        let lastSoundAt = Date.now();
        const startedAt = Date.now();

        vadTimerRef.current = window.setInterval(() => {
          analyser.getByteTimeDomainData(data);
          let sumSq = 0;
          for (let i = 0; i < data.length; i += 1) {
            const norm = (data[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / data.length);
          setAudioLevel(Math.min(1, rms * 6));

          const now = Date.now();
          if (rms >= VAD_SPEECH_RMS) {
            speechStarted = true;
            lastSoundAt = now;
          } else if (speechStarted && rms <= VAD_SILENCE_RMS && now - lastSoundAt >= VAD_SILENCE_MS) {
            if (recorder.state !== "inactive") {
              recorder.stop();
            }
          } else if (!speechStarted && now - startedAt >= 6000) {
            if (recorder.state !== "inactive") {
              recorder.stop();
            }
          }
        }, 60);
      }

      maxTimerRef.current = window.setTimeout(() => {
        if (recorder.state !== "inactive") {
          recorder.stop();
        }
      }, MAX_RECORD_MS);

      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      cleanupMedia();
      setMicError("Không thể truy cập micro. Hãy cấp quyền hoặc nhập văn bản.");
    }
  }, [cleanupMedia, onAudioRecorded]);

  const startListening = useCallback(() => {
    if (disabled || recording) return;
    setMicError(null);
    onLiveTranscriptChange?.("");

    const SpeechCtor = getSpeechRecognitionCtor();
    if (!SpeechCtor) {
      void startMediaRecorderWithVad();
      return;
    }

    try {
      const rec = new SpeechCtor();
      rec.lang = "vi-VN";
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;

      let sent = false;
      let latestTranscript = "";
      let fellBack = false;

      rec.onresult = (ev) => {
        let interim = "";
        let finalText = "";
        for (let i = 0; i < ev.results.length; i += 1) {
          const text = ev.results[i][0]?.transcript || "";
          if (ev.results[i].isFinal) {
            finalText += text;
          } else {
            interim += text;
          }
        }
        latestTranscript = (finalText || interim).trim();
        onLiveTranscriptChange?.(latestTranscript);
        if (finalText.trim() && !sent) {
          sent = true;
          setRecording(false);
          onLiveTranscriptChange?.("");
          onTranscriptReady(finalText.trim());
        }
      };

      rec.onerror = (ev) => {
        if (ev.error === "aborted") {
          setRecording(false);
          onLiveTranscriptChange?.("");
          return;
        }
        if (ev.error === "not-allowed") {
          setMicError("Micro chưa được cấp quyền.");
          setRecording(false);
          onLiveTranscriptChange?.("");
          return;
        }
        // If browser SpeechRecognition service fails (e.g. offline/WebView), fall back to MediaRecorder + server Whisper
        if (!sent && !fellBack) {
          fellBack = true;
          setRecording(false);
          onLiveTranscriptChange?.("");
          void startMediaRecorderWithVad();
        }
      };

      rec.onend = () => {
        recognitionRef.current = null;
        if (fellBack) return;
        setRecording(false);
        if (!sent && latestTranscript) {
          sent = true;
          onLiveTranscriptChange?.("");
          onTranscriptReady(latestTranscript);
        } else {
          onLiveTranscriptChange?.("");
        }
      };

      recognitionRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      void startMediaRecorderWithVad();
    }
  }, [disabled, recording, onLiveTranscriptChange, onTranscriptReady, startMediaRecorderWithVad]);

  // Hands-free loop: automatically resume listening after assistant finishes speaking
  useEffect(() => {
    const wasSpeaking = prevSpeakingRef.current;
    prevSpeakingRef.current = isSpeaking;
    if (handsFree && wasSpeaking && !isSpeaking && !disabled && !recording) {
      const timer = window.setTimeout(() => {
        startListening();
      }, 350);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [handsFree, isSpeaking, disabled, recording, startListening]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.abort();
      cleanupMedia();
    };
  }, [cleanupMedia]);

  const handleOrbClick = () => {
    onUserInteraction();
    if (isSpeaking) {
      onInterruptSpeaking();
      startListening();
      return;
    }
    if (recording) {
      stopAllCapture();
    } else {
      startListening();
    }
  };

  const orbScale = recording ? 1 + audioLevel * 0.18 : 1;

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={() => {
            onUserInteraction();
            onToggleHandsFree();
          }}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] border transition ${
            handsFree
              ? "bg-emerald-500/20 border-emerald-400/50 text-emerald-300"
              : "bg-slate-800/80 border-slate-700 text-slate-400 hover:text-slate-200"
          }`}
          title="Tự động nghe tiếp sau khi trợ lý nói xong"
        >
          <Radio className="w-3 h-3" />
          {handsFree ? "Đàm thoại liên tục: BẬT" : "Đàm thoại liên tục: TẮT"}
        </button>
      </div>

      <button
        type="button"
        disabled={disabled && !isSpeaking}
        onClick={handleOrbClick}
        aria-label={recording ? "Dừng ghi âm" : isSpeaking ? "Ngắt lời và nói tiếp" : "Chạm để nói"}
        style={{ transform: `scale(${orbScale.toFixed(3)})` }}
        className={`relative w-16 h-16 rounded-full flex items-center justify-center transition-transform duration-75 shadow-lg ${
          recording
            ? "bg-gradient-to-tr from-rose-500 to-amber-500 voice-orb-active text-white"
            : isSpeaking
              ? "bg-gradient-to-tr from-indigo-500 to-cyan-400 voice-orb-active text-white"
              : "bg-gradient-to-tr from-sky-500 to-indigo-600 hover:scale-105 text-white"
        } disabled:opacity-50`}
      >
        {recording ? (
          <Square className="w-6 h-6 fill-current" />
        ) : isSpeaking ? (
          <Volume2 className="w-7 h-7 animate-pulse" />
        ) : (
          <Mic className="w-7 h-7" />
        )}
      </button>
      <span className="text-[11px] text-slate-400">
        {recording
          ? "Đang nghe... Ngừng nói 1s để tự gửi"
          : isSpeaking
            ? "Đang nói... Chạm Orb để ngắt lời"
            : "Chạm để nói trực tiếp"}
      </span>
      {micError && <span className="text-[11px] text-rose-400 text-center">{micError}</span>}
    </div>
  );
};
