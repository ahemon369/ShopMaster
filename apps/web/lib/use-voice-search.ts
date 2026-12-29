'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Web Speech API wrapper (webkitSpeechRecognition). Audio is processed by
 * the browser vendor's speech service — nothing is sent to our server and
 * no transcript is ever faked: unsupported browsers report 'unsupported'.
 *
 * Support reality: Chrome/Edge (desktop + Android) work well, including
 * bn-BD. Safari has partial support (often en-only, requires user gesture
 * per session). Firefox has no SpeechRecognition at all.
 */

export type VoiceErrorCode =
  'unsupported' | 'not-allowed' | 'no-speech' | 'audio-capture' | 'network' | 'aborted' | 'unknown';

interface SpeechAlternativeLike {
  transcript: string;
  confidence: number;
}
interface SpeechResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechAlternativeLike;
}
interface SpeechResultEventLike {
  resultIndex: number;
  results: { length: number; [index: number]: SpeechResultLike };
}
interface SpeechErrorEventLike {
  error: string;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: SpeechResultEventLike) => void) | null;
  onerror: ((event: SpeechErrorEventLike) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function recognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function useVoiceSearch(onFinalTranscript: (transcript: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<VoiceErrorCode | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const callbackRef = useRef(onFinalTranscript);
  callbackRef.current = onFinalTranscript;

  useEffect(() => {
    setSupported(recognitionCtor() !== null);
    return () => {
      recognitionRef.current?.abort();
      recognitionRef.current = null;
    };
  }, []);

  const stop = useCallback(() => {
    recognitionRef.current?.stop();
  }, []);

  const start = useCallback((lang: 'bn-BD' | 'en-US') => {
    const Ctor = recognitionCtor();
    if (!Ctor) {
      setError('unsupported');
      return;
    }
    setError(null);
    setInterim('');
    recognitionRef.current?.abort();
    const recognition = new Ctor();
    recognition.lang = lang;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event) => {
      let interimText = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]!;
        const transcript = result[0]?.transcript ?? '';
        if (result.isFinal) {
          setInterim('');
          if (transcript.trim()) callbackRef.current(transcript.trim());
        } else {
          interimText += transcript;
        }
      }
      if (interimText) setInterim(interimText);
    };
    recognition.onerror = (event) => {
      const code = event.error;
      setError(
        code === 'not-allowed' ||
          code === 'service-not-allowed' ||
          code === 'no-speech' ||
          code === 'audio-capture' ||
          code === 'network' ||
          code === 'aborted'
          ? code === 'service-not-allowed'
            ? 'not-allowed'
            : (code as VoiceErrorCode)
          : 'unknown',
      );
      setListening(false);
      setInterim('');
    };
    recognition.onend = () => {
      setListening(false);
      setInterim('');
      if (recognitionRef.current === recognition) recognitionRef.current = null;
    };
    recognitionRef.current = recognition;
    try {
      recognition.start();
      setListening(true);
    } catch {
      setError('unknown');
      setListening(false);
    }
  }, []);

  return { supported, listening, interim, error, start, stop, clearError: () => setError(null) };
}
