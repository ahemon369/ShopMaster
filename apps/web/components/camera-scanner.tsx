'use client';

import { Camera, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/** Minimal BarcodeDetector typing (Chrome/Android; not in TS DOM lib yet). */
interface DetectedBarcode {
  rawValue: string;
  format: string;
}
interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<DetectedBarcode[]>;
}
type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

function barcodeDetectorCtor(): BarcodeDetectorCtor | null {
  const ctor = (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  return ctor ?? null;
}

/**
 * Camera barcode scanner for POS. Uses the native BarcodeDetector API
 * (Chrome on Android/desktop) with getUserMedia — no extra dependency.
 * Browsers without it (e.g. iOS Safari) get a clear message plus manual
 * code entry, so the flow never dead-ends.
 */
export function CameraScannerModal({
  onScan,
  onClose,
}: {
  onScan: (code: string) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState('');
  const doneRef = useRef(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let cancelled = false;

    async function start() {
      const Detector = barcodeDetectorCtor();
      if (!Detector) {
        setError(
          'Camera scanning is not supported in this browser (works in Chrome on Android/desktop). Type the barcode below instead, or use a USB/Bluetooth scanner.',
        );
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('No camera access in this browser. Type the barcode below instead.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        });
      } catch {
        if (!cancelled) {
          setError(
            'Camera permission denied or no camera found. Allow camera access in the browser, or type the barcode below.',
          );
        }
        return;
      }
      if (cancelled) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      await video.play().catch(() => undefined);

      const detector = new Detector({
        formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'],
      });
      timer = setInterval(() => {
        if (doneRef.current || video.readyState < 2) return;
        detector
          .detect(video)
          .then((codes) => {
            const code = codes[0]?.rawValue?.trim();
            if (code && !doneRef.current) {
              doneRef.current = true;
              navigator.vibrate?.(80);
              onScan(code);
            }
          })
          .catch(() => undefined);
      }, 250);
    }

    void start();
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    // onScan is stable enough for the modal lifetime.
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Scan barcode with camera"
    >
      <div className="w-full max-w-md rounded-xl bg-background p-4 shadow-xl">
        <div className="mb-3 flex items-center gap-2">
          <p className="mr-auto flex items-center gap-2 font-semibold">
            <Camera className="h-4 w-4" aria-hidden /> Scan barcode
          </p>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close scanner">
            <X className="h-4 w-4" aria-hidden />
          </Button>
        </div>

        {error ? (
          <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm dark:border-amber-900 dark:bg-amber-950/40">
            {error}
          </p>
        ) : (
          <div className="relative overflow-hidden rounded-lg bg-black">
            <video ref={videoRef} playsInline muted className="aspect-[4/3] w-full object-cover" />
            <div
              className="pointer-events-none absolute inset-x-8 top-1/2 h-24 -translate-y-1/2 rounded-md border-2 border-white/80"
              aria-hidden
            />
            <p className="absolute inset-x-0 bottom-2 text-center text-xs text-white">
              Point the camera at the barcode
            </p>
          </div>
        )}

        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const code = manual.trim();
            if (code) onScan(code);
          }}
        >
          <Input
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            placeholder="Or type barcode / SKU…"
            aria-label="Type barcode manually"
          />
          <Button type="submit" disabled={!manual.trim()}>
            Add
          </Button>
        </form>
      </div>
    </div>
  );
}
