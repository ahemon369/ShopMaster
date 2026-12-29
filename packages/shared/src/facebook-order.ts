import { banglaDigitsToLatin } from './voice-search';

/**
 * Facebook / Messenger order-message parser (Step 9).
 *
 * There is NO Facebook Graph integration here: BD sellers copy the
 * customer's Messenger/WhatsApp order text and paste it in. This pure
 * parser extracts name, BD phone, address, product lines (qty + price
 * hint), delivery charge and total hints from Bangla, roman-Bangla and
 * English messages. Everything it returns is a HINT for an editable
 * review screen — the server re-prices matched products and never
 * trusts parsed prices for catalog items.
 */

export interface ParsedOrderItem {
  name: string;
  quantity: number;
  /** Price mentioned in the message (taka), if any. Hint only. */
  unitPriceHint: number | null;
}

export interface ParsedFacebookOrder {
  customerName: string | null;
  /** Normalized 01XXXXXXXXX, or null when no BD mobile was found. */
  customerPhone: string | null;
  address: string | null;
  items: ParsedOrderItem[];
  deliveryChargeHint: number | null;
  totalHint: number | null;
}

/** Normalize a BD mobile to 01XXXXXXXXX; null when not a BD mobile. */
export function normalizeBdPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = banglaDigitsToLatin(raw).replace(/[^\d+]/g, '');
  const m = digits.match(/^(?:\+?880|0)(1[3-9]\d{8})$/);
  return m ? `0${m[1]}` : null;
}

const PHONE_RE = /(?:\+?880|0)[\s-]?1[3-9](?:[\s-]?\d){8}/;

const NAME_LABELS = ['customer name', 'name', 'নাম', 'ক্রেতার নাম', 'amar nam', 'আমার নাম'];
const PHONE_LABELS = [
  'phone number',
  'mobile number',
  'phone',
  'mobile',
  'contact',
  'মোবাইল নম্বর',
  'ফোন নম্বর',
  'মোবাইল',
  'ফোন',
  'নম্বর',
  'number',
];
const ADDRESS_LABELS = ['delivery address', 'address', 'ঠিকানা', 'বাসার ঠিকানা', 'thikana'];
const PRODUCT_LABELS = ['product name', 'product', 'item', 'পণ্য', 'প্রোডাক্ট', 'producter nam'];
const QTY_LABELS = ['quantity', 'qty', 'পরিমাণ', 'কয়টা', 'koita'];
const PRICE_LABELS = ['unit price', 'price', 'দাম', 'মূল্য', 'dam'];
const DELIVERY_LABELS = [
  'delivery charge',
  'delivery fee',
  'ডেলিভারি চার্জ',
  'ডেলিভারি খরচ',
  'delivery',
];
const TOTAL_LABELS = ['grand total', 'total amount', 'total', 'সর্বমোট', 'মোট', 'mot'];

function labelValue(line: string, labels: string[]): string | null {
  const lower = line.toLowerCase();
  for (const label of labels) {
    if (lower.startsWith(label)) {
      const rest = line
        .slice(label.length)
        .replace(/^[\s:：\-–—]+/, '')
        .trim();
      // "Name Rahim" without separator is still a label hit for
      // multi-char labels; single-word labels need a separator or the
      // rest would swallow product names starting with e.g. "dam...".
      if (rest && (label.includes(' ') || /^[\s:：\-–—]/.test(line.slice(label.length)))) {
        return rest;
      }
      if (rest && /[^\x00-\x7F]/.test(label)) return rest;
    }
  }
  return null;
}

/** Parse a taka amount: "1,20,000", "120000/-", "৳500", "500 tk/taka/টাকা". */
function parseAmount(text: string): number | null {
  const m = banglaDigitsToLatin(text).match(/([\d][\d,]*\.?\d*)/);
  if (!m) return null;
  const value = Number(m[1]!.replace(/,/g, ''));
  return Number.isFinite(value) && value > 0 ? value : null;
}

const QTY_WORDS: Record<string, number> = {
  এক: 1,
  দুই: 2,
  তিন: 3,
  চার: 4,
  পাঁচ: 5,
  ছয়: 6,
  সাত: 7,
  আট: 8,
  নয়: 9,
  দশ: 10,
  ek: 1,
  dui: 2,
  tin: 3,
  char: 4,
  panch: 5,
  pach: 5,
  choy: 6,
  sat: 7,
  aat: 8,
  noy: 9,
  dosh: 10,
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
};

/**
 * Parse one product line like:
 *  "- Samsung Galaxy A56 x2 - 45000"
 *  "2 pcs iPhone 17 @ 120000"
 *  "iPhone 17 ২টা ১২০০০০ টাকা"
 *  "Product: Rice 5kg, Qty: 2, Price: 450"
 */
export function parseOrderItemLine(rawLine: string): ParsedOrderItem | null {
  let line = banglaDigitsToLatin(rawLine)
    .replace(/^[\s\-•*·]+/, '')
    .replace(/^\d+[.)]\s*/, '')
    .trim();
  if (!line) return null;

  let quantity: number | null = null;
  let unitPriceHint: number | null = null;

  // Inline labelled segments: Qty: 2 / Price: 450 / পরিমাণ: ২
  line = line.replace(/(?:qty|quantity|পরিমাণ)\s*[:：]?\s*(\d+)/gi, (_m, q: string) => {
    quantity = Number(q);
    return ' ';
  });
  line = line.replace(
    /(?:unit price|price|দাম|মূল্য)\s*[:：]?\s*(?:৳|tk\.?|taka)?\s*([\d][\d,]*)/gi,
    (_m, p: string) => {
      unitPriceHint = parseAmount(p);
      return ' ';
    },
  );

  // "@ 120000" / "- 45000/-" / "= 90000" trailing price.
  if (unitPriceHint == null) {
    const at = line.match(/[@=]\s*(?:৳|tk\.?)?\s*([\d][\d,]*)\s*(?:\/-|tk\.?|taka|টাকা)?\s*$/i);
    if (at) {
      unitPriceHint = parseAmount(at[1]!);
      line = line.slice(0, at.index).trim();
    }
  }
  if (unitPriceHint == null) {
    const dash = line.match(/[-–—]\s*(?:৳|tk\.?)?\s*([\d][\d,]*)\s*(?:\/-|tk\.?|taka|টাকা)?\s*$/i);
    // Only treat as price when it looks like money (>= 10) so model
    // numbers / sizes ("Galaxy A56 - 128GB" has letters, already safe).
    if (dash && (parseAmount(dash[1]!) ?? 0) >= 10) {
      unitPriceHint = parseAmount(dash[1]!);
      line = line.slice(0, dash.index).trim();
    }
  }
  // Trailing "120000 টাকা / 500 tk" without separator.
  if (unitPriceHint == null) {
    const tk = line.match(/\s([\d][\d,]*)\s*(?:tk\.?|taka|টাকা|\/-)\s*$/i);
    if (tk) {
      unitPriceHint = parseAmount(tk[1]!);
      line = line.slice(0, tk.index).trim();
    }
  }

  // Quantity patterns: x2, 2x, 2 pcs/pieces/ta/টা, দুইটা, "2 ta".
  const qtyPatterns: RegExp[] = [
    /\bx\s*(\d+)\b/i,
    /\b(\d+)\s*x\b/i,
    /(\d+)\s*(?:pcs|pieces|piece|units|unit|ta)\b/i,
    /(\d+)\s*(?:টি|টা)/,
    /^(\d+)\s+/,
  ];
  if (quantity == null) {
    for (const re of qtyPatterns) {
      const m = line.match(re);
      if (m) {
        quantity = Number(m[1]);
        line = line.replace(re, ' ').trim();
        break;
      }
    }
  }
  if (quantity == null) {
    for (const [word, value] of Object.entries(QTY_WORDS)) {
      const re = new RegExp(`(?:^|\\s)${word}\\s*(?:ta|টি|টা|pcs)?(?:\\s|$)`, 'i');
      if (re.test(line)) {
        quantity = value;
        line = line.replace(re, ' ').trim();
        break;
      }
    }
  }

  const name = line
    .replace(/[,;|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[-–—:]+|[-–—:]+$/g, '')
    .trim();
  if (!name || name.length < 2) return null;
  // A bare number / phone fragment is not a product.
  if (/^[\d\s,.-]+$/.test(name)) return null;
  return {
    name,
    quantity: quantity && quantity > 0 ? Math.min(999, quantity) : 1,
    unitPriceHint,
  };
}

export function parseFacebookOrder(text: string): ParsedFacebookOrder {
  const result: ParsedFacebookOrder = {
    customerName: null,
    customerPhone: null,
    address: null,
    items: [],
    deliveryChargeHint: null,
    totalHint: null,
  };
  if (!text?.trim()) return result;

  const normalized = banglaDigitsToLatin(text);
  const phoneMatch = normalized.match(PHONE_RE);
  if (phoneMatch) result.customerPhone = normalizeBdPhone(phoneMatch[0]);

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let pendingProduct: string | null = null;
  let pendingQty: number | null = null;
  let pendingPrice: number | null = null;
  const flushPending = () => {
    if (pendingProduct) {
      result.items.push({
        name: pendingProduct,
        quantity: pendingQty ?? 1,
        unitPriceHint: pendingPrice,
      });
    }
    pendingProduct = null;
    pendingQty = null;
    pendingPrice = null;
  };

  let addressContinuation = false;
  for (const rawLine of lines) {
    const line = rawLine.replace(/^[\s\-•*·]+/, '').trim();
    if (!line) continue;

    const name = labelValue(line, NAME_LABELS);
    if (name && !result.customerName) {
      result.customerName = name.replace(PHONE_RE, '').trim() || null;
      addressContinuation = false;
      continue;
    }
    const phoneLabel = labelValue(line, PHONE_LABELS);
    if (phoneLabel) {
      result.customerPhone = normalizeBdPhone(phoneLabel) ?? result.customerPhone;
      addressContinuation = false;
      continue;
    }
    const address = labelValue(line, ADDRESS_LABELS);
    if (address) {
      result.address = address;
      addressContinuation = true;
      continue;
    }
    const delivery = labelValue(line, DELIVERY_LABELS);
    if (delivery && /\d/.test(banglaDigitsToLatin(delivery))) {
      result.deliveryChargeHint = parseAmount(delivery);
      addressContinuation = false;
      continue;
    }
    const total = labelValue(line, TOTAL_LABELS);
    if (total && /\d/.test(banglaDigitsToLatin(total))) {
      result.totalHint = parseAmount(total);
      addressContinuation = false;
      continue;
    }
    const product = labelValue(line, PRODUCT_LABELS);
    if (product) {
      flushPending();
      // Product value may itself carry qty/price ("iPhone 17 x2 @ 120000").
      const parsed = parseOrderItemLine(product);
      if (parsed) {
        pendingProduct = parsed.name;
        pendingQty = parsed.quantity > 1 ? parsed.quantity : null;
        pendingPrice = parsed.unitPriceHint;
      } else {
        pendingProduct = product;
      }
      addressContinuation = false;
      continue;
    }
    const qty = labelValue(line, QTY_LABELS);
    if (qty && /\d/.test(banglaDigitsToLatin(qty))) {
      pendingQty = Number(banglaDigitsToLatin(qty).match(/\d+/)?.[0] ?? 1);
      continue;
    }
    const price = labelValue(line, PRICE_LABELS);
    if (price && /\d/.test(banglaDigitsToLatin(price))) {
      pendingPrice = parseAmount(price);
      continue;
    }

    // Line that is only a phone number.
    if (PHONE_RE.test(banglaDigitsToLatin(line)) && line.replace(/[\d\s+\-()]/g, '').length < 3) {
      continue;
    }

    // Greetings / order intent lines carry no data.
    if (
      /^(assalamu|আসসালামু|hello|hi\b|vai\b|ভাই|apu\b|আপু|order korte|অর্ডার করতে|ami order|আমি অর্ডার|i want to order|please confirm|confirm koren|কনফার্ম)/i.test(
        line,
      )
    ) {
      continue;
    }

    // Address continuation: a following line with house/road/area hints.
    if (
      addressContinuation &&
      /(house|road|block|sector|বাসা|রোড|ব্লক|সেক্টর|dhaka|ঢাকা|chattogram|চট্টগ্রাম|khulna|rajshahi|sylhet|barishal|rangpur|mymensingh|comilla|কুমিল্লা|narayanganj|gazipur)/i.test(
        line,
      )
    ) {
      result.address = `${result.address}, ${line}`;
      continue;
    }
    addressContinuation = false;

    // Unlabelled address line (house/road/area/city hints, no price).
    if (
      !result.address &&
      /(house|road|block|sector|বাসা|রোড|ব্লক|সেক্টর|dhaka|ঢাকা|chattogram|চট্টগ্রাম|khulna|rajshahi|sylhet|barishal|rangpur|mymensingh|comilla|কুমিল্লা|narayanganj|gazipur|bashundhara|mirpur|uttara|dhanmondi|mohammadpur)/i.test(
        line,
      ) &&
      !/[@=]\s*\d|\d+\s*(?:tk|taka|টাকা)/i.test(banglaDigitsToLatin(line))
    ) {
      result.address = line;
      addressContinuation = true;
      continue;
    }

    // Unlabelled line: product line when it has qty/price markers or
    // we already know name+phone; otherwise first short alpha line is
    // probably the customer name.
    const hasMarker =
      /\bx\s*\d|\d+\s*(?:pcs|pieces|ta|টি|টা)\b|@\s*\d|\d+\s*(?:tk|taka|টাকা)|\/-|[-–—]\s*\d{2,}/i.test(
        banglaDigitsToLatin(line),
      );
    if (hasMarker || (result.customerName && result.customerPhone)) {
      flushPending();
      const parsed = parseOrderItemLine(line);
      if (parsed) result.items.push(parsed);
      continue;
    }
    if (!result.customerName && /^[^\d]{2,60}$/.test(line) && line.split(/\s+/).length <= 5) {
      result.customerName = line;
      continue;
    }
    if (!result.address && line.length >= 8) {
      result.address = line;
      addressContinuation = true;
      continue;
    }
    flushPending();
    const parsed = parseOrderItemLine(line);
    if (parsed) result.items.push(parsed);
  }
  flushPending();

  // Merge duplicate product lines (same name, case-insensitive).
  const merged = new Map<string, ParsedOrderItem>();
  for (const item of result.items) {
    const key = item.name.toLowerCase();
    const existing = merged.get(key);
    if (existing) {
      existing.quantity = Math.min(999, existing.quantity + item.quantity);
      existing.unitPriceHint = existing.unitPriceHint ?? item.unitPriceHint;
    } else {
      merged.set(key, { ...item });
    }
  }
  result.items = [...merged.values()];
  return result;
}
