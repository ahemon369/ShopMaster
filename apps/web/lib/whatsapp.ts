/**
 * WhatsApp share links (wa.me). Bangladesh numbers are normalized to
 * international format: 01XXXXXXXXX -> 8801XXXXXXXXX. Returns null when
 * the phone cannot be a WhatsApp number, so UI hides the button.
 */
export function normalizeWhatsAppPhone(phone?: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^\d]/g, '');
  if (/^01[3-9]\d{8}$/.test(digits)) return `88${digits}`;
  if (/^8801[3-9]\d{8}$/.test(digits)) return digits;
  if (/^\d{10,15}$/.test(digits) && !digits.startsWith('0')) return digits;
  return null;
}

export function whatsAppLink(phone: string | null | undefined, text: string): string | null {
  const normalized = normalizeWhatsAppPhone(phone);
  if (!normalized) return null;
  return `https://wa.me/${normalized}?text=${encodeURIComponent(text)}`;
}
