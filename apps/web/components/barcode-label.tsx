'use client';

import { formatBDT } from '@shopmaster/shared';
import JsBarcode from 'jsbarcode';
import { Printer, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import QRCode from 'react-qr-code';
import { useLang } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export interface LabelProduct {
  name: string;
  barcode?: string | null;
  sku?: string | null;
  salePricePoisha: number;
}

const SIZES = [
  { id: '50x30', label: '50 × 30 mm', width: 50, height: 30 },
  { id: '40x25', label: '40 × 25 mm', width: 40, height: 25 },
  { id: '58x40', label: '58 × 40 mm', width: 58, height: 40 },
] as const;

/** Code128 barcode as inline SVG (works for SKU/barcode text). */
export function BarcodeSvg({ value, height = 36 }: { value: string; height?: number }) {
  const ref = useRef<SVGSVGElement>(null);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    if (!ref.current) return;
    try {
      JsBarcode(ref.current, value, {
        format: 'CODE128',
        displayValue: true,
        fontSize: 11,
        height,
        margin: 2,
        background: '#ffffff',
        lineColor: '#000000',
      });
      setInvalid(false);
    } catch {
      setInvalid(true);
    }
  }, [value, height]);

  if (invalid) return <p className="text-xs text-destructive">Cannot encode “{value}” as barcode</p>;
  return <svg ref={ref} role="img" aria-label={`Barcode ${value}`} className="max-w-full" />;
}

/** QR code as inline SVG encoding the same barcode/SKU value. */
export function QrSvg({ value, sizeMm = 14 }: { value: string; sizeMm?: number }) {
  return (
    <QRCode
      value={value}
      size={128}
      style={{ width: `${sizeMm}mm`, height: `${sizeMm}mm` }}
      aria-label={`QR code ${value}`}
      role="img"
    />
  );
}

export type LabelFormat = 'barcode' | 'qr';
const FORMAT_KEY = 'shopmaster.labelFormat';

/**
 * Barcode/QR label printing: pick copies + label size, print a sheet/roll of
 * labels (shop name optional, product name, price, Code128 barcode).
 * Printing uses #label-print + @media print CSS in globals.css.
 */
export function LabelPrintModal({
  product,
  shopName,
  onClose,
}: {
  product: LabelProduct;
  shopName?: string;
  onClose: () => void;
}) {
  const { t } = useLang();
  const [copies, setCopies] = useState('12');
  const [format, setFormat] = useState<LabelFormat>('barcode');
  useEffect(() => {
    try {
      if (window.localStorage.getItem(FORMAT_KEY) === 'qr') setFormat('qr');
    } catch {
      // storage unavailable — default barcode
    }
  }, []);
  function chooseFormat(next: LabelFormat) {
    setFormat(next);
    try {
      window.localStorage.setItem(FORMAT_KEY, next);
    } catch {
      // ignore
    }
  }
  const [sizeId, setSizeId] = useState<(typeof SIZES)[number]['id']>('50x30');
  const [showPrice, setShowPrice] = useState(true);
  const [showShop, setShowShop] = useState(true);
  const size = SIZES.find((s) => s.id === sizeId) ?? SIZES[0];
  const value = (product.barcode || product.sku || '').trim();
  const count = Math.min(200, Math.max(1, Number.parseInt(copies, 10) || 1));

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Print labels for ${product.name}`}
    >
      <div className="w-full max-w-3xl rounded-xl bg-background p-4 shadow-xl">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <p className="mr-auto font-semibold">
            {t('label.title')} — {product.name}
          </p>
          <Button size="sm" onClick={() => window.print()} disabled={!value}>
            <Printer className="mr-1 h-4 w-4" aria-hidden /> {t('label.print')}
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close label printing">
            <X className="h-4 w-4" aria-hidden />
          </Button>
        </div>

        {!value ? (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
{t('label.noCode')}
          </p>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-end gap-3">
              <div className="space-y-1">
                <Label htmlFor="label-copies">{t('label.copies')}</Label>
                <Input
                  id="label-copies"
                  type="number"
                  min={1}
                  max={200}
                  value={copies}
                  onChange={(e) => setCopies(e.target.value)}
                  className="w-24"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="label-size">{t('label.size')}</Label>
                <select
                  id="label-size"
                  value={sizeId}
                  onChange={(e) => setSizeId(e.target.value as typeof sizeId)}
                  className="flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm"
                >
                  {SIZES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="label-format">{t('label.format')}</Label>
                <select
                  id="label-format"
                  value={format}
                  onChange={(e) => chooseFormat(e.target.value as LabelFormat)}
                  className="flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm"
                >
                  <option value="barcode">{t('label.barcode')}</option>
                  <option value="qr">{t('label.qr')}</option>
                </select>
              </div>
              <label className="flex items-center gap-2 pb-2 text-sm">
                <input
                  type="checkbox"
                  checked={showPrice}
                  onChange={(e) => setShowPrice(e.target.checked)}
                />
                {t('label.showPrice')}
              </label>
              <label className="flex items-center gap-2 pb-2 text-sm">
                <input
                  type="checkbox"
                  checked={showShop}
                  onChange={(e) => setShowShop(e.target.checked)}
                />
                {t('label.showShop')}
              </label>
            </div>
            <p className="mb-2 text-xs text-muted-foreground">
{t('label.tip')}
            </p>
            <div className="max-h-[65vh] overflow-y-auto rounded-lg border bg-neutral-200 p-3 dark:bg-neutral-800">
              <div id="label-print" className="flex flex-wrap gap-2">
                {Array.from({ length: count }, (_, i) => (
                  <div
                    key={i}
                    className="flex flex-col items-center justify-center overflow-hidden bg-white px-1 py-0.5 text-center text-black"
                    style={{ width: `${size.width}mm`, height: `${size.height}mm` }}
                  >
                    {showShop && shopName ? (
                      <p className="w-full truncate text-[9px] font-semibold leading-tight">
                        {shopName}
                      </p>
                    ) : null}
                    <p className="w-full truncate text-[10px] leading-tight">{product.name}</p>
                    {format === 'qr' ? (
                      <>
                        <QrSvg value={value} sizeMm={size.height <= 25 ? 11 : 15} />
                        <p className="w-full truncate text-[8px] leading-tight">{value}</p>
                      </>
                    ) : (
                      <BarcodeSvg value={value} height={size.height <= 25 ? 26 : 34} />
                    )}
                    {showPrice ? (
                      <p className="text-[11px] font-bold leading-tight">
                        {formatBDT(product.salePricePoisha)}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
