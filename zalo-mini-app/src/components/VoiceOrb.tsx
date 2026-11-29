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
  onListeningChange?: (listening: boolean) => void;
  onMicLevelChange?: (level: number) => void;
  onLiveTranscriptChange?: (text: string) => void;
  onTranscriptReady: (text: string) => void;
  onAudioRecorded: (blob: Blob, filename: string) => void;
}

const SPEECH_SILENCE_AUTO_SEND_MS = 1100;
const VAD_SILENCE_MS = 950;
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
  onListeningChange,
  onMicLevelChange,
  onLiveTranscriptChange,
  onTranscriptReady,
  onAudioRecorded,
}) => {
  const [recording, setRecording] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechSilenceTimerRef = useRef<number | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const vadTimerRef = useRef<number | null>(null);
  const maxTimerRef = useRef<number | null>(null);
  const prevSpeakingRef = useRef<boolean>(false);
  const autoStartDoneRef = useRef<boolean>(false);
  const abortedCaptureRef = useRef<boolean>(false);
  const resumeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    onListeningChange?.(recording);
  }, [recording, onListeningChange]);

  useEffect(() => {
    onMicLevelChange?.(audioLevel);
  }, [audioLevel, onMicLevelChange]);

  const clearSpeechSilenceTimer = useCallback(() => {
    if (speechSilenceTimerRef.current !== null) {
      window.clearTimeout(speechSilenceTimerRef.current);
      speechSilenceTimerRef.current = null;
    }
  }, []);

  const cleanupMedia = useCallback(() => {
    clearSpeechSilenceTimer();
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
  }, [clearSpeechSilenceTimer]);

  const abortAllCapture = useCallback(() => {
    abortedCaptureRef.current = true;
    clearSpeechSilenceTimer();
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    cleanupMedia();
    onLiveTranscriptChange?.("");
    setRecording(false);
  }, [cleanupMedia, clearSpeechSilenceTimer, onLiveTranscriptChange]);

  const stopAllCapture = useCallback(() => {
    clearSpeechSilenceTimer();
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
  }, [clearSpeechSilenceTimer]);

  const startMediaRecorderWithVad = useCallback(
    async (silentOnBlocked = false) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        if (!silentOnBlocked) setMicError("Thiết bị không hỗ trợ ghi âm trình duyệt");
        return;
      }
      abortedCaptureRef.current = false;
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
      let speechDetected = false;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const type = recorder.mimeType || "audio/webm";
        const ext = type.includes("mp4") ? "m4a" : "webm";
        const blob = new Blob(chunksRef.current, { type });
        cleanupMedia();
        setRecording(false);
        if (!abortedCaptureRef.current && blob.size > 0 && speechDetected) {
          onAudioRecorded(blob, `voice.${ext}`);
        }
      };

      // Adaptive noise-floor Auto-VAD: calibrates ambient noise in first 300ms, then auto-sends on 950ms silence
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

        let noiseSamples = 0;
        let noiseSum = 0;
        let noiseFloor = 0.01;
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
          const now = Date.now();

          if (noiseSamples < 5) {
            noiseSamples += 1;
            noiseSum += rms;
            noiseFloor = Math.max(0.006, noiseSum / noiseSamples);
          } else if (!speechDetected) {
            noiseFloor = noiseFloor * 0.9 + rms * 0.1;
          }

          const speechThreshold = Math.max(0.015, noiseFloor * 2.1);
          const silenceThreshold = Math.max(0.01, noiseFloor * 1.45);
          setAudioLevel(Math.min(1, Math.max(0, (rms - noiseFloor) * 8)));

          if (rms >= speechThreshold) {
            speechDetected = true;
            lastSoundAt = now;
          } else if (speechDetected && rms <= silenceThreshold && now - lastSoundAt >= VAD_SILENCE_MS) {
            if (recorder.state !== "inactive") {
              recorder.stop();
            }
          } else if (!speechDetected && now - startedAt >= 6500) {
            if (recorder.state !== "inactive") {
              recorder.stop();
            }
          }
        }, 60);
      }

      maxTimerRef.current = window.setTimeout(() => {
        speechDetected = true;
        if (recorder.state !== "inactive") {
          recorder.stop();
        }
      }, MAX_RECORD_MS);

      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      cleanupMedia();
      if (!silentOnBlocked) {
        setMicError("Không thể truy cập micro. Hãy cấp quyền hoặc nhập văn bản.");
      }
    }
  }, [cleanupMedia, onAudioRecorded]);

  const startListening = useCallback(
    (silentOnBlocked = false) => {
      if (disabled || recording || isSpeaking) return;
      abortedCaptureRef.current = false;
      setMicError(null);
      onLiveTranscriptChange?.("");
      clearSpeechSilenceTimer();

      const SpeechCtor = getSpeechRecognitionCtor();
      if (!SpeechCtor) {
        void startMediaRecorderWithVad(silentOnBlocked);
        return;
      }

    try {
      const rec = new SpeechCtor();
      rec.lang = "vi-VN";
      rec.interimResults = true;
      rec.continuous = true;
      rec.maxAlternatives = 1;

      let sent = false;
      let latestTranscript = "";
      let fellBack = false;

      const commitTranscript = (text: string) => {
        const clean = text.trim();
        if (!clean || sent || abortedCaptureRef.current) return;
        sent = true;
        clearSpeechSilenceTimer();
        setRecording(false);
        setAudioLevel(0);
        onLiveTranscriptChange?.("");
        try {
          rec.stop();
        } catch {
          // ignore
        }
        onTranscriptReady(clean);
      };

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
        latestTranscript = `${finalText} ${interim}`.trim();
        onLiveTranscriptChange?.(latestTranscript);
        setAudioLevel(latestTranscript ? 0.55 : 0.15);

        if (finalText.trim() && !interim.trim()) {
          commitTranscript(finalText);
          return;
        }

        // Auto-commit as soon as user pauses speaking for 1.1s (no second button tap needed)
        clearSpeechSilenceTimer();
        if (latestTranscript) {
          speechSilenceTimerRef.current = window.setTimeout(() => {
            commitTranscript(latestTranscript);
          }, SPEECH_SILENCE_AUTO_SEND_MS);
        }
      };

      rec.onerror = (ev) => {
        clearSpeechSilenceTimer();
        if (ev.error === "aborted" || ev.error === "no-speech") {
          setRecording(false);
          setAudioLevel(0);
          onLiveTranscriptChange?.("");
          return;
        }
        if (ev.error === "not-allowed") {
          if (!silentOnBlocked) {
            setMicError("Micro chưa được cấp quyền.");
          }
          setRecording(false);
          setAudioLevel(0);
          onLiveTranscriptChange?.("");
          return;
        }
        if (!sent && !fellBack) {
          fellBack = true;
          setRecording(false);
          setAudioLevel(0);
          onLiveTranscriptChange?.("");
          void startMediaRecorderWithVad(silentOnBlocked);
        }
      };

      rec.onend = () => {
        recognitionRef.current = null;
        clearSpeechSilenceTimer();
        setAudioLevel(0);
        if (fellBack || abortedCaptureRef.current) return;
        setRecording(false);
        if (!sent && latestTranscript) {
          commitTranscript(latestTranscript);
        } else {
          onLiveTranscriptChange?.("");
        }
      };

      recognitionRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      void startMediaRecorderWithVad(silentOnBlocked);
    }
  }, [
    clearSpeechSilenceTimer,
    disabled,
    isSpeaking,
    recording,
    onLiveTranscriptChange,
    onTranscriptReady,
    startMediaRecorderWithVad,
  ]);

  // Hard Echo Guard: never keep mic open while Robot is speaking or busy
  useEffect(() => {
    if (isSpeaking || disabled) {
      abortAllCapture();
    }
  }, [isSpeaking, disabled, abortAllCapture]);

  // Auto-start listening when entering screen if welcome speech is not actively playing
  useEffect(() => {
    if (autoStartDoneRef.current) return undefined;
    if (isSpeaking) {
      autoStartDoneRef.current = true;
      return undefined;
    }
    if (!handsFree || disabled || recording) return undefined;
    const timer = window.setTimeout(() => {
      if (autoStartDoneRef.current) return;
      autoStartDoneRef.current = true;
      startListening(true);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [handsFree, disabled, isSpeaking, recording, startListening]);

  // Hands-free loop: resume listening 700ms after assistant finishes speaking (cancels if speaking restarts)
  useEffect(() => {
    const wasSpeaking = prevSpeakingRef.current;
    prevSpeakingRef.current = isSpeaking;
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    if (handsFree && wasSpeaking && !isSpeaking && !disabled && !recording) {
      resumeTimerRef.current = window.setTimeout(() => {
        resumeTimerRef.current = null;
        startListening(true);
      }, 700);
    }
    return () => {
      if (resumeTimerRef.current !== null) {
        window.clearTimeout(resumeTimerRef.current);
        resumeTimerRef.current = null;
      }
    };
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
          ? "Đang nghe... Ngừng nói 1s sẽ tự trả lời"
          : isSpeaking
            ? "Đang nói... Chạm Orb để ngắt lời"
            : "Chạm 1 lần để nói trực tiếp"}
      </span>
      {micError && <span className="text-[11px] text-rose-400 text-center">{micError}</span>}
    </div>
  );
};
