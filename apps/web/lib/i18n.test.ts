import { describe, expect, it } from 'vitest';
import { DICTIONARY, translate } from './i18n';

describe('i18n dictionary', () => {
  it('bn covers every en key with a non-empty translation', () => {
    for (const key of Object.keys(DICTIONARY.en) as (keyof typeof DICTIONARY.en)[]) {
      expect(DICTIONARY.bn[key], key).toBeTruthy();
    }
    expect(Object.keys(DICTIONARY.bn).length).toBe(Object.keys(DICTIONARY.en).length);
  });

  it('translates nav and pos labels', () => {
    expect(translate('bn', 'nav.dashboard')).toBe('ড্যাশবোর্ড');
    expect(translate('bn', 'pos.total')).toBe('সর্বমোট');
    expect(translate('en', 'pos.total')).toBe('Total');
  });
});
