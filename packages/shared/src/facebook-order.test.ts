import { describe, expect, it } from 'vitest';
import { normalizeBdPhone, parseFacebookOrder, parseOrderItemLine } from './facebook-order';

describe('normalizeBdPhone', () => {
  it('normalizes BD formats', () => {
    expect(normalizeBdPhone('01712345678')).toBe('01712345678');
    expect(normalizeBdPhone('+8801712345678')).toBe('01712345678');
    expect(normalizeBdPhone('880 1712-345678')).toBe('01712345678');
    expect(normalizeBdPhone('০১৭১২৩৪৫৬৭৮')).toBe('01712345678');
    expect(normalizeBdPhone('12345')).toBeNull();
    expect(normalizeBdPhone(null)).toBeNull();
  });
});

describe('parseFacebookOrder', () => {
  it('English labelled Messenger order', () => {
    const parsed = parseFacebookOrder(
      [
        'Name: Rahim Uddin',
        'Phone: 01712345678',
        'Address: House 12, Road 5, Dhanmondi, Dhaka',
        'Product: Samsung Galaxy A56',
        'Qty: 2',
        'Price: 45000',
        'Delivery charge: 60',
        'Total: 90060',
      ].join('\n'),
    );
    expect(parsed.customerName).toBe('Rahim Uddin');
    expect(parsed.customerPhone).toBe('01712345678');
    expect(parsed.address).toContain('Dhanmondi');
    expect(parsed.items).toEqual([
      { name: 'Samsung Galaxy A56', quantity: 2, unitPriceHint: 45000 },
    ]);
    expect(parsed.deliveryChargeHint).toBe(60);
    expect(parsed.totalHint).toBe(90060);
  });

  it('Bangla labelled order with Bangla digits', () => {
    const parsed = parseFacebookOrder(
      [
        'আসসালামু আলাইকুম ভাই, অর্ডার করতে চাই',
        'নাম: করিম হোসেন',
        'মোবাইল: ০১৮১২৩৪৫৬৭৮',
        'ঠিকানা: বাসা ৩, রোড ৭, মিরপুর, ঢাকা',
        'পণ্য: আইফোন ১৭',
        'পরিমাণ: ১',
        'দাম: ১২০০০০ টাকা',
      ].join('\n'),
    );
    expect(parsed.customerName).toBe('করিম হোসেন');
    expect(parsed.customerPhone).toBe('01812345678');
    expect(parsed.address).toContain('মিরপুর');
    expect(parsed.items).toEqual([{ name: 'আইফোন 17', quantity: 1, unitPriceHint: 120000 }]);
  });

  it('roman Bangla free-form order', () => {
    const parsed = parseFacebookOrder(
      [
        'Vai order korte chai',
        'Tanvir Hasan',
        '01912345678',
        'House 4, Block C, Bashundhara, Dhaka',
        '2 ta Honor X5c - 16090',
        'Delivery charge 80 tk',
      ].join('\n'),
    );
    expect(parsed.customerName).toBe('Tanvir Hasan');
    expect(parsed.customerPhone).toBe('01912345678');
    expect(parsed.address).toContain('Bashundhara');
    expect(parsed.items).toEqual([{ name: 'Honor X5c', quantity: 2, unitPriceHint: 16090 }]);
    expect(parsed.deliveryChargeHint).toBe(80);
  });

  it('multi-item list with x qty and @ price, +880 phone', () => {
    const parsed = parseFacebookOrder(
      [
        'Name: Nusrat Jahan',
        'Mobile: +880 1612-345678',
        'Address: Agrabad, Chattogram',
        '- Oppo Reno15F x1 @ 38500',
        '- Wireless Earbuds 2 pcs 1500 tk',
      ].join('\n'),
    );
    expect(parsed.customerPhone).toBe('01612345678');
    expect(parsed.items).toEqual([
      { name: 'Oppo Reno15F', quantity: 1, unitPriceHint: 38500 },
      { name: 'Wireless Earbuds', quantity: 2, unitPriceHint: 1500 },
    ]);
  });

  it('empty / greeting only returns nulls', () => {
    expect(parseFacebookOrder('')).toMatchObject({
      customerName: null,
      customerPhone: null,
      items: [],
    });
    expect(parseFacebookOrder('Hello vai, price koto?').items).toEqual([]);
  });
});

describe('parseOrderItemLine', () => {
  it('keeps model numbers, extracts qty and price', () => {
    expect(parseOrderItemLine('iPhone 17 ২টা ১২০০০০ টাকা')).toEqual({
      name: 'iPhone 17',
      quantity: 2,
      unitPriceHint: 120000,
    });
    expect(parseOrderItemLine('Product: Rice 5kg, Qty: 2, Price: 450')).toEqual({
      name: 'Product: Rice 5kg',
      quantity: 2,
      unitPriceHint: 450,
    });
    expect(parseOrderItemLine('01712345678')).toBeNull();
  });
});
