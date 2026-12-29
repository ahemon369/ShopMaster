'use client';

import { Mic, MicOff, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLang } from '@/lib/i18n';
import { useVoiceSearch, type VoiceErrorCode } from '@/lib/use-voice-search';

const ERROR_KEYS: Record<VoiceErrorCode, string> = {
  unsupported: 'voice.unsupported',
  'not-allowed': 'voice.notAllowed',
  'no-speech': 'voice.noSpeech',
  'audio-capture': 'voice.noMic',
  network: 'voice.network',
  aborted: 'voice.aborted',
  unknown: 'voice.unknown',
};

/**
 * Mic button + listening/interim/error line. Recognition language follows
 * the UI language: bn → bn-BD, en → en-US. Typed search stays untouched
 * when voice is unavailable.
 */
export function VoiceSearchButton({
  onTranscript,
  className,
}: {
  onTranscript: (transcript: string) => void;
  className?: string;
}) {
  const { t, lang } = useLang();
  const voice = useVoiceSearch(onTranscript);

  return (
    <div className={className}>
      <div className="flex items-center gap-2">
        {voice.listening ? (
          <Button
            type="button"
            variant="destructive"
            className="h-11 shrink-0 animate-pulse"
            onClick={voice.stop}
            aria-label={t('voice.stop')}
          >
            <Square className="mr-1 h-4 w-4" aria-hidden /> {t('voice.listening')}
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            className="h-11 shrink-0"
            onClick={() => voice.start(lang === 'bn' ? 'bn-BD' : 'en-US')}
            aria-label={t('voice.start')}
            title={t('voice.hint')}
          >
            {voice.supported ? (
              <Mic className="mr-1 h-4 w-4" aria-hidden />
            ) : (
              <MicOff className="mr-1 h-4 w-4" aria-hidden />
            )}
            {t('voice.button')}
          </Button>
        )}
        {voice.listening && voice.interim ? (
          <p className="min-w-0 truncate text-sm italic text-muted-foreground" aria-live="polite">
            “{voice.interim}”
          </p>
        ) : null}
      </div>
      {voice.error ? (
        <p className="mt-1 text-sm text-destructive" role="alert">
          {t(ERROR_KEYS[voice.error] as Parameters<typeof t>[0])}
        </p>
      ) : null}
    </div>
  );
}
