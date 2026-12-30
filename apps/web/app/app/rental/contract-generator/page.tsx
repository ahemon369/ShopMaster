'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { formatContractDate, moneyInWords, normalizeCurrency } from '@shopmaster/shared';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';

const selectClass =
  'flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm';

type Fields = Record<string, string>;
type Typo = { size: number; style: 'normal' | 'bold' | 'italic' };
const TYPO_KEYS = ['reNo', 'date', 'property', 'address', 'owner', 'tenant', 'rent', 'deposit'] as const;
const defaultTypo = (): Record<string, Typo> =>
  Object.fromEntries(TYPO_KEYS.map((k) => [k, { size: k === 'reNo' ? 20 : 16, style: 'normal' as const }]));

export default function ContractGeneratorPage() {
  useProtected();
  const { t } = useLang();
  const leases = useQuery({ queryKey: ['rental-leases'], queryFn: () => api.rentalLeases() });
  const [leaseId, setLeaseId] = useState('');
  const [f, setF] = useState<Fields>({ arabic: 'النظافة المستقبلة والضيافة ذ.م.م' });
  const [defaults, setDefaults] = useState<Fields>({});
  const [logo, setLogo] = useState('');
  const [buildingImg, setBuildingImg] = useState('');
  const [watermark, setWatermark] = useState('');
  const [typo, setTypo] = useState<Record<string, Typo>>(defaultTypo);
  const [border, setBorder] = useState<'classic' | 'modern' | 'minimal'>('classic');
  const [buildingSize, setBuildingSize] = useState(156);
  const [rowSpacing, setRowSpacing] = useState(17);
  const [scale, setScale] = useState(1);
  const [msg, setMsg] = useState('');
  const previewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!leaseId && leases.data?.items[0]) setLeaseId(leases.data.items[0].id);
  }, [leases.data, leaseId]);

  useEffect(() => {
    if (!leaseId) return;
    api.rentalLeaseContract(leaseId).then((c) => {
      const cur = normalizeCurrency(c.currency);
      const rentNum = Number(c.monthlyRent);
      const words = moneyInWords(Math.round(rentNum * 100), cur);
      const rentText =
        cur === 'QAR'
          ? `${rentNum} ${c.kahramaaIncluded ? 'With Kahramaa' : '+ Kahramaa'} (${words})`
          : `${rentNum} (${words})`;
      const pt = c.unit.propertyType ?? '';
      const paren = pt.indexOf('(');
      const next: Fields = {
        arabic: 'النظافة المستقبلة والضيافة ذ.م.م',
        company: c.company.name,
        reNo: c.unit.name.toUpperCase().replace(/\s+(\d)/, ' . $1'),
        date: c.contractDate ? new Date(c.contractDate).toLocaleDateString('en-GB') : '',
        propertyType: paren > 0 ? pt.slice(0, paren).trim() : pt,
        propertyDetails: paren > 0 ? pt.slice(paren) : '',
        address: [c.property.area, `Villa number-${c.unit.name.replace(/\D/g, '')}`, c.property.zone ? `Zone-${c.property.zone}` : '', c.property.street ? `Street -${c.property.street}` : '', c.property.eleNo ? `ELE NO: ${c.property.eleNo}` : ''].filter(Boolean).join(', '),
        owner: c.company.name.replace(/ W\.L\.L$/, ''),
        ownerCr: c.company.crNo ? `C.R No: ${c.company.crNo} DOHA - QATAR` : '',
        tenant: c.rentalTenant.name,
        qatarId: c.rentalTenant.nid ?? '',
        mobile: c.rentalTenant.phone,
        periodFrom: c.startDate ? formatContractDate(c.startDate) : '',
        periodTo: c.endDate ? formatContractDate(c.endDate) : '',
        rent: rentText,
        deposit: Number(c.securityDepositAmount) > 0 ? String(c.securityDepositAmount) : 'NO DEPOSIT',
        footerPhone: c.company.phone ?? '',
        footerCr: c.company.crNo ? `C.R.No : ${c.company.crNo}` : '',
        footerEmail: c.company.email ?? '',
      };
      setF(next);
      setDefaults(next);
      if (c.company.logoUrl) {
        setLogo(c.company.logoUrl);
        setBuildingImg((b) => b || c.company.logoUrl!);
        setWatermark((w) => w || c.company.logoUrl!);
      }
    }).catch(() => setMsg('Could not load lease contract data.'));
  }, [leaseId]);

  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  const fileTo = (setter: (s: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const r = new FileReader();
      r.onload = () => setter(String(r.result));
      r.readAsDataURL(file);
    }
  };

  function reset() {
    setF(defaults);
    setTypo(defaultTypo());
    setBorder('classic');
    setBuildingSize(156);
    setRowSpacing(17);
    setScale(1);
    setMsg('');
  }

  async function downloadPng() {
    const node = previewRef.current;
    if (!node) return;
    try {
      const clone = node.cloneNode(true) as HTMLElement;
      clone.style.transform = 'none';
      const xml = new XMLSerializer().serializeToString(clone);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="794" height="1123"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml">${xml}</div></foreignObject></svg>`;
      const img = new Image();
      await new Promise<void>((res, rej) => {
        img.onload = () => res();
        img.onerror = () => rej(new Error('render'));
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      });
      const canvas = document.createElement('canvas');
      canvas.width = 1588;
      canvas.height = 2246;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const a = document.createElement('a');
      a.download = 'tenancy-contract.png';
      a.href = canvas.toDataURL('image/png');
      a.click();
    } catch {
      setMsg(t('contractGen.pngFailed'));
    }
  }

  const borderCss =
    border === 'minimal' ? '1px solid #ddd' : border === 'modern' ? '1px solid #14213d' : '1px solid #222';
  const cell: React.CSSProperties = {
    border: borderCss,
    padding: `${rowSpacing / 2}px 14px`,
    verticalAlign: 'middle',
    ...(border === 'modern' ? { background: '#fbfcfe' } : {}),
  };
  const labelCell: React.CSSProperties = { ...cell, width: '28%', fontWeight: 600, fontSize: 15, letterSpacing: 0.5 };
  const typoStyle = (k: string): React.CSSProperties => ({
    ...cell,
    width: '72%',
    fontSize: typo[k]?.size ?? 16,
    fontWeight: typo[k]?.style === 'bold' ? 800 : 600,
    fontStyle: typo[k]?.style === 'italic' ? 'italic' : 'normal',
  });
  const plainValue: React.CSSProperties = { ...cell, width: '72%', fontSize: 16, fontWeight: 600 };

  const field = (k: string, lbl: string) => (
    <div key={k}>
      <Label htmlFor={k}>{lbl}</Label>
      <Input id={k} value={f[k] ?? ''} onChange={(e) => set(k, e.target.value)} />
    </div>
  );
  const slider = (lbl: string, val: number, min: number, max: number, step: number, on: (n: number) => void) => (
    <div>
      <Label>{lbl}: {val}</Label>
      <input type="range" className="w-full" min={min} max={max} step={step} value={val} onChange={(e) => on(Number(e.target.value))} />
    </div>
  );
  const typoControl = (k: string, lbl: string) => (
    <div key={k} className="grid grid-cols-2 gap-2">
      {slider(`${lbl} Size`, (typo[k]?.size ?? 16), 11, 32, 1, (n) => setTypo({ ...typo, [k]: { size: n, style: typo[k]?.style ?? 'normal' } }))}
      <div>
        <Label>{lbl} Style</Label>
        <select
          className={selectClass}
          value={(typo[k]?.style ?? 'normal')}
          onChange={(e) => setTypo({ ...typo, [k]: { size: typo[k]?.size ?? 16, style: e.target.value as Typo['style'] } })}
        >
          <option value="normal">Normal</option>
          <option value="bold">Bold</option>
          <option value="italic">Italic</option>
        </select>
      </div>
    </div>
  );

  return (
    <AppShell>
      <style>{`@media print { body * { visibility: hidden; } #contract-preview, #contract-preview * { visibility: visible; } #contract-preview { position: absolute; left: 0; top: 0; transform: none !important; } @page { size: A4; margin: 0; } }`}</style>
      <h1 className="mb-1 text-2xl font-bold">{t('contractGen.title')}</h1>
      <p className="mb-4 text-sm text-muted-foreground">{t('contractGen.subtitle')}</p>
      {msg ? <p className="mb-3 text-sm text-red-600">{msg}</p> : null}
      <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
        <div className="max-h-[calc(100vh-140px)] space-y-4 overflow-y-auto pr-1 print:hidden">
          <div>
            <Label>{t('contractGen.lease')}</Label>
            <select className={selectClass} value={leaseId} onChange={(e) => setLeaseId(e.target.value)}>
              {(leases.data?.items ?? []).map((l) => (
                <option key={l.id} value={l.id}>
                  {l.unit?.name ?? l.id} — {l.rentalTenant?.name ?? ''}
                </option>
              ))}
            </select>
          </div>
          <fieldset className="space-y-2 rounded-xl border p-3">
            <legend className="px-1 text-sm font-semibold">{t('contractGen.header')}</legend>
            {field('arabic', 'Header Line 1 (Arabic)')}
            {field('company', 'Header Line 2 (English)')}
            <div><Label>Header Logo</Label><Input type="file" accept="image/*" onChange={fileTo(setLogo)} /></div>
          </fieldset>
          <fieldset className="space-y-2 rounded-xl border p-3">
            <legend className="px-1 text-sm font-semibold">{t('contractGen.data')}</legend>
            {field('reNo', 'RE NO')}{field('date', 'Date')}{field('propertyType', 'Property Type')}
            {field('propertyDetails', 'Property Details')}{field('address', 'Address')}
            {field('owner', 'Owner')}{field('ownerCr', 'Owner CR')}{field('tenant', 'Tenant')}
            {field('qatarId', 'Qatar ID')}{field('mobile', 'Mobile')}
            {field('periodFrom', 'Period From')}{field('periodTo', 'Period To')}
            {field('rent', 'Rent')}{field('deposit', 'Deposit')}
            {field('footerPhone', 'Footer Phone')}{field('footerCr', 'Footer CR')}{field('footerEmail', 'Footer Email')}
          </fieldset>
          <fieldset className="space-y-3 rounded-xl border p-3">
            <legend className="px-1 text-sm font-semibold">Per-Field Typography</legend>
            {typoControl('reNo', 'RE NO')}
            {typoControl('date', 'Date')}
            {typoControl('property', 'Property')}
            {typoControl('address', 'Address')}
            {typoControl('owner', 'Owner')}
            {typoControl('tenant', 'Tenant')}
            {typoControl('rent', 'Rent')}
            {typoControl('deposit', 'Deposit')}
          </fieldset>
          <fieldset className="space-y-2 rounded-xl border p-3">
            <legend className="px-1 text-sm font-semibold">Table Style</legend>
            <div>
              <Label>Border Style</Label>
              <select className={selectClass} value={border} onChange={(e) => setBorder(e.target.value as typeof border)}>
                <option value="classic">Classic</option>
                <option value="modern">Modern</option>
                <option value="minimal">Minimal</option>
              </select>
            </div>
          </fieldset>
          <fieldset className="space-y-2 rounded-xl border p-3">
            <legend className="px-1 text-sm font-semibold">Images</legend>
            <div><Label>Watermark Image</Label><Input type="file" accept="image/*" onChange={fileTo(setWatermark)} /></div>
            <div><Label>Building Image</Label><Input type="file" accept="image/*" onChange={fileTo(setBuildingImg)} /></div>
            {slider('Building Image Size (px)', buildingSize, 60, 260, 1, setBuildingSize)}
          </fieldset>
          <fieldset className="space-y-2 rounded-xl border p-3">
            <legend className="px-1 text-sm font-semibold">Spacing &amp; Scale</legend>
            {slider('Row Spacing', rowSpacing, 4, 40, 1, setRowSpacing)}
            {slider('Preview Scale', scale, 0.5, 1.2, 0.05, setScale)}
          </fieldset>
          <div className="flex flex-wrap gap-2 pb-4">
            <Button style={{ background: '#14213d' }} onClick={() => window.print()}>{t('contractGen.printPdf')}</Button>
            <Button style={{ background: '#0a9b3c' }} onClick={downloadPng}>{t('contractGen.downloadPng')}</Button>
            <Button style={{ background: '#c8102e' }} onClick={() => window.print()}>{t('contractGen.print')}</Button>
            <Button variant="outline" onClick={reset}>Reset</Button>
          </div>
        </div>

        <div className="overflow-auto bg-neutral-200 p-4">
          <div
            id="contract-preview"
            ref={previewRef}
            style={{
              width: 794, minHeight: 1123, background: '#fff', color: '#111',
              fontFamily: 'Arial, sans-serif', padding: 48, boxSizing: 'border-box',
              transform: `scale(${scale})`, transformOrigin: 'top left', position: 'relative',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
              {logo ? <img src={logo} alt="" style={{ height: 72, objectFit: 'contain' }} /> : null}
              <div>
                <div dir="rtl" style={{ textAlign: 'left', color: '#8a6d1f', fontSize: 26, fontWeight: 700 }}>{f.arabic}</div>
                <div style={{ color: '#0a9b3c', fontSize: 24, fontWeight: 800 }}>{f.company}</div>
              </div>
            </div>
            <div style={{ height: 4, background: '#c8102e', marginTop: 14 }} />
            <div style={{ height: 4, background: '#14213d', marginLeft: '38%', marginBottom: 22 }} />
            <div style={{ position: 'relative' }}>
              {watermark ? (
                <img src={watermark} alt="" style={{ position: 'absolute', inset: 0, margin: 'auto', width: '55%', opacity: 0.1, pointerEvents: 'none' }} />
              ) : null}
              <table style={{ width: '100%', borderCollapse: 'collapse', position: 'relative' }}>
                <tbody>
                  <tr>
                    <td rowSpan={3} style={{ ...cell, width: '28%', textAlign: 'center' }}>
                      {buildingImg ? <img src={buildingImg} alt="" style={{ width: buildingSize, maxWidth: '100%', objectFit: 'contain' }} /> : null}
                    </td>
                    <td style={typoStyle('reNo')}>{f.reNo}</td>
                  </tr>
                  <tr><td style={plainValue}>TENANCY CONTRACT</td></tr>
                  <tr>
                    <td style={typoStyle('date')}>
                      {f.date}
                      <br />
                      <span style={{ fontSize: 15 }}>BINDING BOTH PARTIES</span>
                    </td>
                  </tr>
                  <tr><td style={labelCell}>TYPE OF PROPERTY</td><td style={typoStyle('property')}>{f.propertyType}<br />{f.propertyDetails}</td></tr>
                  <tr><td style={labelCell}>ADDRESS</td><td style={typoStyle('address')}>{f.address}</td></tr>
                  <tr><td style={labelCell}>RE-RENT OWNER</td><td style={typoStyle('owner')}>{f.owner}<br />{f.ownerCr}</td></tr>
                  <tr><td style={labelCell}>TENANT</td><td style={typoStyle('tenant')}>{f.tenant}</td></tr>
                  <tr><td style={labelCell}>QATAR ID</td><td style={plainValue}>{f.qatarId}</td></tr>
                  <tr><td style={labelCell}>ADDRESS OF TENANT</td><td style={plainValue}>Mobile No: {f.mobile}</td></tr>
                  <tr><td style={labelCell}>PERIOD OF TENANCY</td><td style={plainValue}>{f.periodFrom} to {f.periodTo}</td></tr>
                  <tr><td style={labelCell}>RENT</td><td style={typoStyle('rent')}>{f.rent}</td></tr>
                  <tr><td style={labelCell}>DEPOSIT</td><td style={typoStyle('deposit')}>{f.deposit}</td></tr>
                </tbody>
              </table>
            </div>
            <div style={{ marginTop: 26, background: '#14213d', color: '#fff', borderRadius: 999, padding: '16px 28px', display: 'flex', justifyContent: 'space-between', gap: 16, fontSize: 15, fontWeight: 600 }}>
              <span>☎ {f.footerPhone}</span>
              <span style={{ textAlign: 'center' }}>{f.footerCr}<br />Doha - Qatar</span>
              <span>✉ {f.footerEmail}</span>
            </div>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
