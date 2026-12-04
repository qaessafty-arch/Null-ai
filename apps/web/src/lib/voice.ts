import { useCallback, useEffect, useRef, useState } from "react";

/* Minimal typings for the Web Speech API (not in lib.dom for all browsers). */
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}
interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { results: ArrayLike<SpeechRecognitionResultLike>; resultIndex: number }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}

function recognitionCtor(): (new () => SpeechRecognitionLike) | undefined {
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition ?? w.webkitSpeechRecognition) as (new () => SpeechRecognitionLike) | undefined;
}

export const speechInputSupported = () => typeof window !== "undefined" && !!recognitionCtor();
export const speechOutputSupported = () => typeof window !== "undefined" && "speechSynthesis" in window;

/**
 * Push-to-talk. Uses the browser's speech recognition. Note: in Chromium-based
 * browsers this service sends audio to the browser vendor's cloud — the Privacy
 * page says so. There is no background / wake-word listening.
 */
export function usePushToTalk(onFinal: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const rec = useRef<SpeechRecognitionLike | null>(null);
  const finalText = useRef("");
  const audio = useRef<{ ctx: AudioContext; stream: MediaStream; raf: number } | null>(null);

  const stopMeter = () => {
    if (!audio.current) return;
    cancelAnimationFrame(audio.current.raf);
    audio.current.stream.getTracks().forEach((t) => t.stop());
    void audio.current.ctx.close();
    audio.current = null;
    setLevel(0);
  };

  const start = useCallback(async () => {
    const Ctor = recognitionCtor();
    if (!Ctor) {
      setError("Voice input is not supported in this browser. Use Chrome or Edge, or type instead.");
      return;
    }
    setError(null);
    finalText.current = "";
    setInterim("");
    const r = new Ctor();
    r.lang = navigator.language || "en-US";
    r.continuous = true;
    r.interimResults = true;
    r.onresult = (e) => {
      let text = "";
      for (let i = 0; i < e.results.length; i++) text += e.results[i]![0].transcript;
      finalText.current = text;
      setInterim(text);
    };
    r.onerror = (e) => {
      setError(e.error === "not-allowed" ? "Microphone permission was denied." : e.error === "network" ? "Speech service unreachable (it needs internet)." : `Voice error: ${e.error}`);
      setListening(false);
      stopMeter();
    };
    r.onend = () => {
      setListening(false);
      stopMeter();
      const t = finalText.current.trim();
      if (t) onFinal(t);
      setInterim("");
    };
    rec.current = r;
    try {
      r.start();
      setListening(true);
    } catch {
      setError("Could not start voice input.");
      return;
    }
    // Input level meter for the core animation (local only, never recorded).
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
        setLevel(peak / 128);
        if (audio.current) audio.current.raf = requestAnimationFrame(tick);
      };
      audio.current = { ctx, stream, raf: requestAnimationFrame(tick) };
    } catch {
      /* meter is optional */
    }
  }, [onFinal]);

  const stop = useCallback(() => rec.current?.stop(), []);
  const cancel = useCallback(() => {
    finalText.current = "";
    rec.current?.abort();
  }, []);

  useEffect(() => () => {
    rec.current?.abort();
    stopMeter();
  }, []);

  return { listening, interim, error, level, start, stop, cancel, supported: speechInputSupported() };
}

export function speak(text: string, opts: { voiceName?: string | null; rate?: number; onStart?: () => void; onEnd?: () => void } = {}) {
  if (!speechOutputSupported()) return false;
  window.speechSynthesis.cancel();
  const clean = text.replace(/```[\s\S]*?```/g, " code block omitted. ").replace(/[*_#`>]/g, "").slice(0, 4000);
  const u = new SpeechSynthesisUtterance(clean);
  u.rate = opts.rate ?? 1;
  const voice = opts.voiceName ? window.speechSynthesis.getVoices().find((v) => v.name === opts.voiceName) : undefined;
  if (voice) u.voice = voice;
  u.onstart = () => opts.onStart?.();
  u.onend = () => opts.onEnd?.();
  u.onerror = () => opts.onEnd?.();
  window.speechSynthesis.speak(u);
  return true;
}

export function stopSpeaking() {
  if (speechOutputSupported()) window.speechSynthesis.cancel();
}
