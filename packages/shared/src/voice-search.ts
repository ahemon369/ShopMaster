/**
 * Bangla/English voice-command parsing for POS search.
 *
 * Pure functions only — speech recognition itself lives in the web app
 * (Web Speech API). A transcript like "দুইটা আইফোন যোগ করো",
 * "dui ta iphone add koro" or "add two iphone" becomes
 * { action: 'add', query: 'iphone', quantity: 2 }.
 */

export type VoiceAction = 'search' | 'add' | 'clear';

export interface VoiceCommand {
  action: VoiceAction;
  /** Product search text with command/quantity words removed. */
  query: string;
  /** Spoken quantity, default 1. Decimals allowed (আধা = 0.5, দেড় = 1.5). */
  quantity: number;
  /** Weight unit spoken with the quantity, if any. */
  unit: 'pcs' | 'kg' | 'g' | null;
  raw: string;
}

const BANGLA_DIGITS = '০১২৩৪৫৬৭৮৯';

export function banglaDigitsToLatin(text: string): string {
  return text.replace(/[০-৯]/g, (d) => String(BANGLA_DIGITS.indexOf(d)));
}

export function normalizeVoiceText(text: string): string {
  return banglaDigitsToLatin(text)
    .toLowerCase()
    .replace(/[।,;:!?'"()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Number words: Bangla script, roman Bangla and English, 0.5–100. */
const NUMBER_WORDS: Record<string, number> = {
  // Bangla script
  শূন্য: 0,
  আধা: 0.5,
  অর্ধেক: 0.5,
  এক: 1,
  দেড়: 1.5,
  দুই: 2,
  আড়াই: 2.5,
  তিন: 3,
  চার: 4,
  পাঁচ: 5,
  ছয়: 6,
  সাত: 7,
  আট: 8,
  নয়: 9,
  দশ: 10,
  এগারো: 11,
  বারো: 12,
  তেরো: 13,
  চৌদ্দ: 14,
  পনেরো: 15,
  ষোলো: 16,
  সতেরো: 17,
  আঠারো: 18,
  উনিশ: 19,
  বিশ: 20,
  ত্রিশ: 30,
  চল্লিশ: 40,
  পঞ্চাশ: 50,
  একশো: 100,
  একশ: 100,
  // Roman Bangla
  shunno: 0,
  adha: 0.5,
  ordhek: 0.5,
  ek: 1,
  der: 1.5,
  dui: 2,
  arai: 2.5,
  tin: 3,
  char: 4,
  panch: 5,
  pach: 5,
  choy: 6,
  chhoy: 6,
  sat: 7,
  shat: 7,
  aat: 8,
  at: 8,
  noy: 9,
  dosh: 10,
  dos: 10,
  egaro: 11,
  baro: 12,
  tero: 13,
  chouddo: 14,
  ponero: 15,
  sholo: 16,
  shotero: 17,
  atharo: 18,
  unish: 19,
  bish: 20,
  trish: 30,
  challish: 40,
  ponchash: 50,
  eksho: 100,
  // English
  zero: 0,
  half: 0.5,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  hundred: 100,
};

/** Attached quantity suffixes: দুইটা / ২টা / একটা / 2ta / 2pcs / 500g / 1kg … */
const ATTACHED_QTY =
  /^(\d+(?:\.\d+)?)(টা|টি|খানা|ta|ti|khana|pcs|pc|piece|pieces|kg|কেজি|g|gram|grams|গ্রাম)$/;
/** Bangla number word glued to a counter: দুইটা, তিনটি, একখানা … */
const GLUED_WORD_QTY = /^(.+?)(টা|টি|খানা)$/;

const COUNTER_WORDS = new Set([
  'টা',
  'টি',
  'খানা',
  'ta',
  'ti',
  'khana',
  'pcs',
  'pc',
  'piece',
  'pieces',
  'unit',
  'units',
]);

const WEIGHT_WORDS: Record<string, 'kg' | 'g'> = {
  kg: 'kg',
  কেজি: 'kg',
  kilo: 'kg',
  কিলো: 'kg',
  g: 'g',
  gram: 'g',
  grams: 'g',
  গ্রাম: 'g',
};

const ADD_PHRASES = [
  'যোগ করো',
  'যোগ করুন',
  'যোগ করে দাও',
  'add koro',
  'add korun',
  'add kore dao',
  'add',
  'যোগ',
  'দাও',
  'dao',
  'নাও',
  'nao',
  'দিয়ে দাও',
  'diye dao',
  'রাখো',
  'rakho',
];

const CLEAR_PHRASES = [
  'কার্ট খালি করো',
  'কার্ট খালি',
  'সব মুছে দাও',
  'সব মুছো',
  'cart khali koro',
  'cart khali',
  'clear cart',
  'clear the cart',
  'empty cart',
  'shob muche dao',
];

const SEARCH_PREFIXES = ['খোঁজো', 'খুঁজো', 'search', 'find', 'khojo', 'khujo', 'দেখাও', 'dekhao'];

function stripPhrase(text: string, phrases: string[]): { text: string; found: boolean } {
  for (const phrase of phrases) {
    if (text === phrase) return { text: '', found: true };
    if (text.startsWith(`${phrase} `)) return { text: text.slice(phrase.length + 1), found: true };
    if (text.endsWith(` ${phrase}`))
      return { text: text.slice(0, -(phrase.length + 1)), found: true };
  }
  return { text, found: false };
}

export function parseVoiceCommand(transcript: string): VoiceCommand {
  const raw = transcript;
  let text = normalizeVoiceText(transcript);
  if (!text) return { action: 'search', query: '', quantity: 1, unit: null, raw };

  for (const phrase of CLEAR_PHRASES) {
    if (text === phrase || text.startsWith(`${phrase} `) || text.endsWith(` ${phrase}`)) {
      return { action: 'clear', query: '', quantity: 1, unit: null, raw };
    }
  }

  let action: VoiceAction = 'search';
  const add = stripPhrase(text, ADD_PHRASES);
  if (add.found) {
    action = 'add';
    text = add.text;
  } else {
    text = stripPhrase(text, SEARCH_PREFIXES).text;
  }

  // Extract quantity: first number token (digit, attached, glued or word),
  // plus a following counter/weight word. The rest is the product query.
  const tokens = text.split(' ').filter(Boolean);
  let quantity = 1;
  let unit: VoiceCommand['unit'] = null;
  let qtyIndex = -1;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    let value: number | null = null;
    let tokenUnit: VoiceCommand['unit'] = null;

    const attached = token.match(ATTACHED_QTY);
    if (attached) {
      value = Number(attached[1]);
      const suffix = attached[2]!;
      tokenUnit = WEIGHT_WORDS[suffix] ?? 'pcs';
    } else if (/^\d+(?:\.\d+)?$/.test(token)) {
      value = Number(token);
    } else if (token in NUMBER_WORDS) {
      value = NUMBER_WORDS[token]!;
    } else {
      const glued = token.match(GLUED_WORD_QTY);
      if (glued && glued[1]! in NUMBER_WORDS) {
        value = NUMBER_WORDS[glued[1]!]!;
        tokenUnit = 'pcs';
      }
    }

    if (value === null || value <= 0) continue;
    // A bare number that is part of a model name (e.g. "iphone 17") should
    // stay in the query unless a counter/weight word follows it or the
    // command is an explicit add with the number first/last.
    const next = tokens[i + 1];
    const nextIsCounter = next !== undefined && (COUNTER_WORDS.has(next) || next in WEIGHT_WORDS);
    const isEdge = i === 0 || i === tokens.length - 1;
    if (!tokenUnit && !nextIsCounter && !isEdge) continue;
    if (!tokenUnit && !nextIsCounter && action === 'search' && i === tokens.length - 1 && i > 0) {
      // "iphone 17" search: keep model number in the query.
      continue;
    }

    quantity = value;
    qtyIndex = i;
    unit = tokenUnit;
    if (nextIsCounter) {
      unit = WEIGHT_WORDS[next!] ?? 'pcs';
      tokens.splice(i + 1, 1);
    }
    break;
  }

  if (qtyIndex >= 0) tokens.splice(qtyIndex, 1);
  // Drop stray counter words left behind ("iphone ta").
  const query = tokens
    .filter((t) => !COUNTER_WORDS.has(t))
    .join(' ')
    .trim();

  return { action, query, quantity, unit, raw };
}

export interface VoiceCandidate {
  name: string;
  brand?: string | null;
  sku?: string | null;
  barcode?: string | null;
  genericName?: string | null;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/** 0–100 match score of a spoken query against one product. */
export function scoreVoiceMatch(query: string, candidate: VoiceCandidate): number {
  const q = normalizeVoiceText(query);
  if (!q) return 0;
  const fields = [
    candidate.name,
    candidate.brand,
    candidate.genericName,
    candidate.sku,
    candidate.barcode,
  ]
    .filter((f): f is string => Boolean(f))
    .map(normalizeVoiceText);
  const name = fields[0] ?? '';

  if (fields.some((f) => f === q)) return 100;
  if (name.startsWith(q)) return 92;
  if (fields.some((f) => f.includes(q))) return 85;

  const qTokens = q.split(' ');
  const nameTokens = name.split(' ');
  const allTokens = fields.join(' ').split(' ');
  let tokenScore = 0;
  for (const qt of qTokens) {
    if (allTokens.includes(qt)) tokenScore += 1;
    else if (allTokens.some((t) => t.startsWith(qt) || qt.startsWith(t))) tokenScore += 0.7;
    else if (allTokens.some((t) => levenshtein(t, qt) <= (qt.length > 5 ? 2 : 1)))
      tokenScore += 0.5;
  }
  const coverage = tokenScore / qTokens.length;
  if (coverage === 0) return 0;
  // Prefer shorter names (closer to what was spoken) on equal coverage.
  const brevity = Math.max(0, 1 - Math.max(0, nameTokens.length - qTokens.length) * 0.05);
  return Math.round(coverage * 80 * brevity);
}

export interface RankedVoiceMatch<T> {
  item: T;
  score: number;
  /** Safe to auto-add: strong score and clearly ahead of the runner-up. */
  confident: boolean;
}

export function rankVoiceMatches<T extends VoiceCandidate>(
  query: string,
  candidates: T[],
): RankedVoiceMatch<T>[] {
  const ranked = candidates
    .map((item) => ({ item, score: scoreVoiceMatch(query, item), confident: false }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
  const [best, second] = ranked;
  if (
    best &&
    best.score >= 70 &&
    (best.score >= 95 || !second || best.score - second.score >= 10)
  ) {
    best.confident = true;
  }
  return ranked;
}
