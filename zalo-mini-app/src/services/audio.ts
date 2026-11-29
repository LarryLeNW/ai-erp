const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

let sharedAudio: HTMLAudioElement | null = null;
let sharedAudioUnlocked = false;
let playbackCtx: AudioContext | null = null;
let playbackAnalyser: AnalyserNode | null = null;
let sourceBound = false;

export function getSharedAudio(): HTMLAudioElement {
  if (!sharedAudio) {
    sharedAudio = new Audio();
  }
  return sharedAudio;
}

export function getPlaybackAnalyser(): AnalyserNode | null {
  return playbackAnalyser;
}

export function ensurePlaybackAnalyser(audio: HTMLAudioElement): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!playbackCtx) {
      playbackCtx = new AudioCtx();
    }
    if (playbackCtx.state === "suspended") {
      void playbackCtx.resume().catch(() => {});
    }
    if (!sourceBound) {
      const src = playbackCtx.createMediaElementSource(audio);
      const analyser = playbackCtx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      analyser.connect(playbackCtx.destination);
      playbackAnalyser = analyser;
      sourceBound = true;
    }
  } catch {
    // Fallback lip-sync works even if WebAudio binding is unavailable
  }
}

export function unlockSharedAudio(): void {
  const audio = getSharedAudio();
  ensurePlaybackAnalyser(audio);
  if (!sharedAudioUnlocked) {
    audio.src = SILENT_WAV_DATA_URI;
    audio.muted = true;
    void audio
      .play()
      .then(() => {
        audio.pause();
        audio.currentTime = 0;
        audio.muted = false;
        sharedAudioUnlocked = true;
      })
      .catch(() => {
        audio.muted = false;
      });
  }
}
