import { describe, expect, it } from 'vitest';
import {
  banglaDigitsToLatin,
  parseVoiceCommand,
  rankVoiceMatches,
  scoreVoiceMatch,
} from './voice-search';

describe('banglaDigitsToLatin', () => {
  it('converts Bangla digits', () => {
    expect(banglaDigitsToLatin('২টা ৫০০')).toBe('2টা 500');
  });
});

describe('parseVoiceCommand', () => {
  it('plain search keeps model number in query', () => {
    expect(parseVoiceCommand('iphone 17')).toMatchObject({
      action: 'search',
      query: 'iphone 17',
      quantity: 1,
    });
    expect(parseVoiceCommand('আইফোন ১৭')).toMatchObject({ query: 'আইফোন 17', quantity: 1 });
  });

  it('Bangla add with glued counter', () => {
    expect(parseVoiceCommand('দুইটা আইফোন যোগ করো')).toMatchObject({
      action: 'add',
      query: 'আইফোন',
      quantity: 2,
      unit: 'pcs',
    });
    expect(parseVoiceCommand('একটা চিনি দাও')).toMatchObject({
      action: 'add',
      query: 'চিনি',
      quantity: 1,
    });
  });

  it('roman Bangla add with quantity word + counter', () => {
    expect(parseVoiceCommand('dui ta iphone add koro')).toMatchObject({
      action: 'add',
      query: 'iphone',
      quantity: 2,
      unit: 'pcs',
    });
    expect(parseVoiceCommand('tin ta samsung dao')).toMatchObject({
      action: 'add',
      query: 'samsung',
      quantity: 3,
    });
  });

  it('English add with number word', () => {
    expect(parseVoiceCommand('add two iphone')).toMatchObject({
      action: 'add',
      query: 'iphone',
      quantity: 2,
    });
    expect(parseVoiceCommand('add 3 pieces of soap')).toMatchObject({
      action: 'add',
      quantity: 3,
      unit: 'pcs',
    });
  });

  it('digit quantity with Bangla digits and counter', () => {
    expect(parseVoiceCommand('৩টা কলম যোগ করো')).toMatchObject({
      action: 'add',
      query: 'কলম',
      quantity: 3,
    });
    expect(parseVoiceCommand('add 2ta pen')).toMatchObject({ quantity: 2, query: 'pen' });
  });

  it('weight quantity in grams and kg', () => {
    expect(parseVoiceCommand('৫০০ গ্রাম চিনি দাও')).toMatchObject({
      action: 'add',
      query: 'চিনি',
      quantity: 500,
      unit: 'g',
    });
    expect(parseVoiceCommand('add 1kg rice')).toMatchObject({
      quantity: 1,
      unit: 'kg',
      query: 'rice',
    });
    expect(parseVoiceCommand('আধা কেজি ডাল দাও')).toMatchObject({
      quantity: 0.5,
      unit: 'kg',
      query: 'ডাল',
    });
    expect(parseVoiceCommand('দেড় কেজি আলু')).toMatchObject({ quantity: 1.5, unit: 'kg' });
  });

  it('quantity at end with add verb', () => {
    expect(parseVoiceCommand('iphone dui ta add koro')).toMatchObject({
      action: 'add',
      query: 'iphone',
      quantity: 2,
    });
  });

  it('search prefix stripped', () => {
    expect(parseVoiceCommand('খোঁজো স্যামসাং')).toMatchObject({
      action: 'search',
      query: 'স্যামসাং',
    });
    expect(parseVoiceCommand('search samsung')).toMatchObject({
      action: 'search',
      query: 'samsung',
    });
  });

  it('clear cart commands', () => {
    expect(parseVoiceCommand('কার্ট খালি করো').action).toBe('clear');
    expect(parseVoiceCommand('clear cart').action).toBe('clear');
    expect(parseVoiceCommand('cart khali').action).toBe('clear');
  });

  it('empty transcript is a no-op search', () => {
    expect(parseVoiceCommand('')).toMatchObject({ action: 'search', query: '', quantity: 1 });
  });
});

describe('scoreVoiceMatch / rankVoiceMatches', () => {
  const products = [
    { name: 'iPhone 17 Pro', brand: 'Apple', sku: 'IP17P' },
    { name: 'iPhone 17', brand: 'Apple', sku: 'IP17' },
    { name: 'Samsung Galaxy A56', brand: 'Samsung', sku: 'SGA56' },
    { name: 'Chini 1kg', brand: null, sku: 'CHN1' },
  ];

  it('exact name scores 100 and is confident', () => {
    expect(scoreVoiceMatch('iphone 17', products[1]!)).toBe(100);
    const ranked = rankVoiceMatches('iphone 17', products);
    expect(ranked[0]!.item.name).toBe('iPhone 17');
    expect(ranked[0]!.confident).toBe(true);
  });

  it('brand-only query is not confident when several match', () => {
    const ranked = rankVoiceMatches('iphone', products);
    expect(ranked.length).toBeGreaterThan(1);
    expect(ranked[0]!.confident).toBe(false);
  });

  it('single brand match is confident', () => {
    const ranked = rankVoiceMatches('samsung', products);
    expect(ranked[0]!.item.name).toBe('Samsung Galaxy A56');
    expect(ranked[0]!.confident).toBe(true);
  });

  it('tolerates small transcription typos', () => {
    expect(scoreVoiceMatch('samsang galaxy', products[2]!)).toBeGreaterThan(50);
    expect(scoreVoiceMatch('iphon', products[1]!)).toBeGreaterThan(50);
  });

  it('no match returns empty ranking', () => {
    expect(rankVoiceMatches('banana', products)).toEqual([]);
    expect(scoreVoiceMatch('', products[0]!)).toBe(0);
  });
});
