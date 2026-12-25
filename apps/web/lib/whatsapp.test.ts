import { describe, expect, it } from 'vitest';
import { normalizeWhatsAppPhone, whatsAppLink } from './whatsapp';

describe('normalizeWhatsAppPhone', () => {
  it('normalizes Bangladesh local numbers', () => {
    expect(normalizeWhatsAppPhone('01712345678')).toBe('8801712345678');
    expect(normalizeWhatsAppPhone('+880 1712-345678')).toBe('8801712345678');
    expect(normalizeWhatsAppPhone('8801712345678')).toBe('8801712345678');
  });

  it('rejects invalid numbers', () => {
    expect(normalizeWhatsAppPhone('')).toBeNull();
    expect(normalizeWhatsAppPhone(null)).toBeNull();
    expect(normalizeWhatsAppPhone('12345')).toBeNull();
    expect(normalizeWhatsAppPhone('0212345678')).toBeNull();
  });
});

describe('whatsAppLink', () => {
  it('builds encoded wa.me link', () => {
    expect(whatsAppLink('01712345678', 'Baki ৳500')).toBe(
      'https://wa.me/8801712345678?text=Baki%20%E0%A7%B3500',
    );
    expect(whatsAppLink('bad', 'hi')).toBeNull();
  });
});
