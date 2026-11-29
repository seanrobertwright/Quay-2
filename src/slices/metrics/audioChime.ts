import { readShellPrefs } from "../shell/shellPrefs.ts";

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!audioCtx) {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (AudioCtx) {
      audioCtx = new AudioCtx();
    }
  }
  if (audioCtx && audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

/** Whether Sound chime is on, as the Settings dialog stores it; an unknown stored value reads as on. */
export function isChimeEnabled(): boolean {
  if (typeof window === "undefined") return false;
  return readShellPrefs(localStorage).soundChime;
}

/** Chime master volume, as the Settings dialog stores it; an unknown stored value reads as 0.3. */
export function getChimeVolume(): number {
  if (typeof window === "undefined") return 0.3;
  return readShellPrefs(localStorage).chimeVolume;
}

/**
 * Play a pleasant ascending harmonic chime when an agent's turn completes, as the bridge's
 * `turn.completed` reports it
 */
export function playTurnCompletedChime(): void {
  if (!isChimeEnabled()) return;
  const masterVol = getChimeVolume();
  if (masterVol <= 0) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  const notes = [
    { freq: 523.25, time: 0.00 }, // C5
    { freq: 659.25, time: 0.08 }, // E5
    { freq: 783.99, time: 0.16 }, // G5
    { freq: 1046.50, time: 0.24 }, // C6
  ];

  notes.forEach(({ freq, time }) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, ctx.currentTime + time);

    gain.gain.setValueAtTime(0.001, ctx.currentTime + time);
    gain.gain.exponentialRampToValueAtTime(masterVol * 0.4, ctx.currentTime + time + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + time + 0.35);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(ctx.currentTime + time);
    osc.stop(ctx.currentTime + time + 0.4);
  });
}

/**
 * Play a gentle double ping when Claude needs attention or decision approval
 */
export function playAttentionChime(): void {
  if (!isChimeEnabled()) return;
  const masterVol = getChimeVolume();
  if (masterVol <= 0) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  const notes = [
    { freq: 587.33, time: 0.00 }, // D5
    { freq: 880.00, time: 0.12 }, // A5
  ];

  notes.forEach(({ freq, time }) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, ctx.currentTime + time);

    gain.gain.setValueAtTime(0.001, ctx.currentTime + time);
    gain.gain.exponentialRampToValueAtTime(masterVol * 0.5, ctx.currentTime + time + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + time + 0.4);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(ctx.currentTime + time);
    osc.stop(ctx.currentTime + time + 0.45);
  });
}
