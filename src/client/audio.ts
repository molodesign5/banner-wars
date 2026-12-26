// src/client/audio.ts
// Browser-only Web Audio cue player with optional file overrides and mute toggle.

export interface SynthCueSpec {
  freq: number;
  endFreq: number;
  duration: number;
  type: OscillatorType;
  gain: number;
}

export type CueName =
  | 'recruit'
  | 'move'
  | 'hit'
  | 'capture'
  | 'event'
  | 'jump'
  | 'attack'
  | 'coin';

export interface PlayOptions {
  suppress?: boolean;
}

export interface AudioPlayer {
  unlock: () => void;
  bindUnlockListeners: (target?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>) => void;
  loadClip: (cue: string, url: string) => Promise<boolean>;
  play: (cue: string, options?: PlayOptions) => void;
  setMuted: (next: boolean) => boolean;
  isMuted: () => boolean;
}

type WindowWithWebkitAudio = Window & {
  webkitAudioContext?: typeof AudioContext;
};

const SYNTH_CUES: Record<CueName, SynthCueSpec> = {
  recruit: { freq: 330, endFreq: 440, duration: 0.09, type: 'triangle', gain: 0.12 },
  move: { freq: 220, endFreq: 260, duration: 0.07, type: 'sine', gain: 0.1 },
  hit: { freq: 150, endFreq: 65, duration: 0.11, type: 'sawtooth', gain: 0.12 },
  capture: { freq: 392, endFreq: 587, duration: 0.22, type: 'triangle', gain: 0.15 },
  event: { freq: 294, endFreq: 247, duration: 0.18, type: 'sine', gain: 0.12 },
  jump: { freq: 280, endFreq: 520, duration: 0.08, type: 'square', gain: 0.06 },
  attack: { freq: 420, endFreq: 140, duration: 0.08, type: 'sawtooth', gain: 0.09 },
  coin: { freq: 660, endFreq: 880, duration: 0.09, type: 'triangle', gain: 0.11 },
};

export function createAudio(): AudioPlayer {
  let ctx: AudioContext | null = null;
  let muted = false;
  const buffers = new Map<string, AudioBuffer>();

  function ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const win = window as WindowWithWebkitAudio;
    const AudioCtx = window.AudioContext || win.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!ctx) ctx = new AudioCtx();
    return ctx;
  }

  function unlock(): void {
    const audioCtx = ensureContext();
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
  }

  function bindUnlockListeners(
    target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> = window,
  ): void {
    const onGesture = (): void => {
      unlock();
      target.removeEventListener('pointerdown', onGesture);
      target.removeEventListener('keydown', onGesture);
    };
    target.addEventListener('pointerdown', onGesture, { passive: true });
    target.addEventListener('keydown', onGesture, { passive: true });
  }

  async function loadClip(cue: string, url: string): Promise<boolean> {
    const audioCtx = ensureContext();
    if (!audioCtx) return false;
    try {
      const res = await fetch(url);
      const data = await res.arrayBuffer();
      buffers.set(cue, await audioCtx.decodeAudioData(data));
      return true;
    } catch {
      return false;
    }
  }

  function play(cue: string, { suppress = false }: PlayOptions = {}): void {
    if (muted || suppress) return;
    const audioCtx = ensureContext();
    if (!audioCtx || audioCtx.state !== 'running') return;

    const buffer = buffers.get(cue);
    if (buffer) {
      const src = audioCtx.createBufferSource();
      src.buffer = buffer;
      src.connect(audioCtx.destination);
      src.start();
      return;
    }

    const spec = (SYNTH_CUES as Partial<Record<string, SynthCueSpec>>)[cue];
    if (!spec) return;

    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = spec.type;
    osc.frequency.setValueAtTime(spec.freq, now);
    osc.frequency.exponentialRampToValueAtTime(spec.endFreq, now + spec.duration);

    gain.gain.setValueAtTime(spec.gain, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + spec.duration);

    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + spec.duration);
  }

  function setMuted(next: boolean): boolean {
    muted = Boolean(next);
    return muted;
  }

  function isMuted(): boolean {
    return muted;
  }

  return { unlock, bindUnlockListeners, loadClip, play, setMuted, isMuted };
}
