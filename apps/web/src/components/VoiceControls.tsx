"use client";

import { useRef, useState } from "react";
import { Mic, MicOff, Volume2, VolumeX } from "lucide-react";

interface RecognitionResultEvent extends Event {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognitionInstance;
    webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
  }
}

interface VoiceControlsProps {
  onTranscript: (text: string) => void;
  readAloud: boolean;
  onReadAloudChange: (enabled: boolean) => void;
  onLanguageChange?: (language: "en-IN" | "hi-IN") => void;
}

export function VoiceControls({
  onTranscript,
  readAloud,
  onReadAloudChange,
  onLanguageChange,
}: VoiceControlsProps) {
  const [language, setLanguage] = useState<"en-IN" | "hi-IN">("en-IN");
  const [listening, setListening] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);

  function toggleListening() {
    if (listening) {
      recognitionRef.current?.stop();
      return;
    }
    const Recognition =
      window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Recognition) {
      setUnavailable(true);
      return;
    }
    const recognition = new Recognition();
    recognition.lang = language;
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript?.trim();
      if (transcript) onTranscript(transcript);
    };
    recognition.onerror = () => setUnavailable(true);
    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
    };
    recognitionRef.current = recognition;
    setUnavailable(false);
    setListening(true);
    recognition.start();
  }

  return (
    <div className="flex items-center gap-1.5">
      <select
        aria-label="Voice input language"
        value={language}
        onChange={(event) => {
          const nextLanguage = event.target.value as "en-IN" | "hi-IN";
          setLanguage(nextLanguage);
          onLanguageChange?.(nextLanguage);
        }}
        className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-2 text-xs text-slate-300"
      >
        <option value="en-IN">English (India)</option>
        <option value="hi-IN">Hindi (India)</option>
      </select>
      <button
        type="button"
        onClick={toggleListening}
        aria-label={listening ? "Stop voice input" : "Start voice input"}
        title={unavailable ? "Voice input unavailable; type your request instead" : "Speak your request"}
        className={`flex h-10 w-10 items-center justify-center rounded-xl border ${
          listening
            ? "border-rose-500/60 bg-rose-500/15 text-rose-300"
            : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
        }`}
      >
        {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
      </button>
      <button
        type="button"
        onClick={() => onReadAloudChange(!readAloud)}
        aria-label={readAloud ? "Disable spoken replies" : "Enable spoken replies"}
        title={readAloud ? "Spoken replies on" : "Spoken replies off"}
        className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
      >
        {readAloud ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
      </button>
      {unavailable && (
        <span className="sr-only" role="status">
          Voice input is unavailable. Use the text input.
        </span>
      )}
    </div>
  );
}
