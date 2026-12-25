'use client';

import { useEffect, useState } from 'react';

/**
 * Lightweight EN/BN language toggle. Preference persists in localStorage
 * (shopmaster.lang) and broadcasts via a window event so every mounted
 * component re-renders. Coverage: app shell navigation/header, dashboard
 * and POS core labels; deeper pages fall back to English until translated
 * (add keys here + t('...') in the page — no other wiring needed).
 */
export type Lang = 'en' | 'bn';

const STORAGE_KEY = 'shopmaster.lang';
const EVENT = 'shopmaster-lang-change';

export const DICTIONARY = {
  en: {
    'nav.dashboard': 'Dashboard',
    'nav.pos': 'POS',
    'nav.sales': 'Sales',
    'nav.customers': 'Customers & baki',
    'nav.purchases': 'Purchases',
    'nav.suppliers': 'Suppliers',
    'nav.accounting': 'Accounting',
    'nav.reports': 'Reports',
    'nav.notifications': 'Notifications',
    'nav.products': 'Products',
    'nav.inventory': 'Inventory',
    'nav.categories': 'Categories',
    'nav.restaurant': 'Restaurant',
    'nav.pharmacy': 'Batches & expiry',
    'nav.electronics': 'Serials & warranty',
    'nav.branches': 'Branches',
    'nav.employees': 'Employees',
    'nav.members': 'Members',
    'nav.settings': 'Settings',
    'nav.billing': 'Billing',
    'nav.sessions': 'Sessions',
    'common.allBranches': 'All branches',
    'common.notifications': 'Notifications',
    'common.markAllRead': 'Mark all read',
    'common.language': 'Language',
    'dash.title': 'Dashboard',
    'dash.totalSales': 'Total Sales',
    'dash.totalRevenue': 'Total Revenue',
    'dash.totalExpenses': 'Total Expenses',
    'dash.netProfit': 'Net Profit',
    'dash.totalOrders': 'Total Orders',
    'dash.totalProducts': 'Total Products',
    'dash.salesAnalytics': 'Sales Analytics',
    'dash.paymentStats': 'Payment Statistics',
    'dash.topProducts': 'Top Selling Products',
    'dash.lowStock': 'Low Stock Alerts',
    'dash.recentTx': 'Recent Transactions',
    'pos.customer': 'Customer (required for due/baki)',
    'pos.subtotal': 'Subtotal',
    'pos.discount': 'Discount',
    'pos.total': 'Total',
    'pos.change': 'Change',
    'pos.due': 'Due (baki)',
    'pos.invoiceDiscount': 'Invoice discount (৳)',
    'pos.vat': 'VAT / tax %',
    'pos.loyalty': 'Loyalty points',
    'common.name': 'Name',
    'common.phone': 'Phone',
    'common.address': 'Address',
    'common.area': 'Area',
    'common.city': 'City',
    'common.date': 'Date',
    'common.status': 'Status',
    'common.customer': 'Customer',
    'common.group': 'Group',
    'common.noGroup': 'No group',
    'common.allGroups': 'All groups',
    'common.cash': 'Cash',
    'common.card': 'Card',
    'common.bank': 'Bank',
    'common.actions': 'Actions',
    'common.category': 'Category',
    'common.brand': 'Brand',
    'common.stock': 'Stock',
    'common.product': 'Product',
    'common.barcode': 'Barcode',
    'common.salePrice': 'Sale price',
    'common.costPrice': 'Cost price',
    'common.search': 'Search',
    'products.title': 'Products & stock',
    'products.add': 'Add product',
    'products.searchPh': 'Search name, SKU or barcode',
    'products.allCategories': 'All categories',
    'products.allBrands': 'All brands',
    'products.noCategory': 'No category',
    'products.noBrand': 'No brand',
    'products.openingStock': 'Opening stock (selected branch)',
    'products.lowStockLevel': 'Low-stock level',
    'products.importCsv': 'Import CSV',
    'customers.title': 'Customers & baki',
    'customers.searchPh': 'Search name / phone…',
    'customers.ledger': 'Customer ledger',
    'customers.purchaseHistory': 'Purchase history',
    'customers.balanceDue': 'Balance due',
    'customers.collect': 'Collect',
    'customers.dueOnly': 'Due only',
    'sales.title': 'Sales history',
    'sales.searchPh': 'Search invoice no…',
    'sales.allStatuses': 'All statuses',
    'sales.completed': 'Completed',
    'sales.cancelled': 'Cancelled / voided',
    'sales.partiallyReturned': 'Partially returned',
    'sales.invoice': 'Invoice',
    'sales.paid': 'Paid',
    'sales.due': 'Due',
    'sales.payments': 'Payments',
    'sales.returns': 'Returns',
    'sales.returned': 'Returned',
    'pos.payment': 'Payment (split / partial allowed)',
    'pos.tendered': 'Tendered',
    'pos.completeSale': 'Complete sale',
    'pos.addCustomer': 'Add customer',
    'pos.cart': 'Cart',
    'pos.searchPh': 'Search or scan barcode…',
  },
  bn: {
    'nav.dashboard': 'ড্যাশবোর্ড',
    'nav.pos': 'পিওএস (বিক্রি)',
    'nav.sales': 'বিক্রি',
    'nav.customers': 'ক্রেতা ও বাকি',
    'nav.purchases': 'ক্রয়',
    'nav.suppliers': 'সরবরাহকারী',
    'nav.accounting': 'হিসাব',
    'nav.reports': 'রিপোর্ট',
    'nav.notifications': 'নোটিফিকেশন',
    'nav.products': 'পণ্য',
    'nav.inventory': 'মজুদ',
    'nav.categories': 'ক্যাটাগরি',
    'nav.restaurant': 'রেস্টুরেন্ট',
    'nav.pharmacy': 'ব্যাচ ও মেয়াদ',
    'nav.electronics': 'সিরিয়াল ও ওয়ারেন্টি',
    'nav.branches': 'শাখা',
    'nav.employees': 'কর্মচারী',
    'nav.members': 'সদস্য',
    'nav.settings': 'সেটিংস',
    'nav.billing': 'বিলিং',
    'nav.sessions': 'সেশন',
    'common.allBranches': 'সব শাখা',
    'common.notifications': 'নোটিফিকেশন',
    'common.markAllRead': 'সব পড়া হয়েছে',
    'common.language': 'ভাষা',
    'dash.title': 'ড্যাশবোর্ড',
    'dash.totalSales': 'মোট বিক্রি',
    'dash.totalRevenue': 'মোট আয়',
    'dash.totalExpenses': 'মোট খরচ',
    'dash.netProfit': 'নিট লাভ',
    'dash.totalOrders': 'মোট অর্ডার',
    'dash.totalProducts': 'মোট পণ্য',
    'dash.salesAnalytics': 'বিক্রির বিশ্লেষণ',
    'dash.paymentStats': 'পেমেন্টের পরিসংখ্যান',
    'dash.topProducts': 'সবচেয়ে বেশি বিক্রিত পণ্য',
    'dash.lowStock': 'কম মজুদের সতর্কতা',
    'dash.recentTx': 'সাম্প্রতিক লেনদেন',
    'pos.customer': 'ক্রেতা (বাকির জন্য আবশ্যক)',
    'pos.subtotal': 'উপমোট',
    'pos.discount': 'ছাড়',
    'pos.total': 'সর্বমোট',
    'pos.change': 'ফেরত',
    'pos.due': 'বাকি',
    'pos.invoiceDiscount': 'ইনভয়েস ছাড় (৳)',
    'pos.vat': 'ভ্যাট / কর %',
    'pos.loyalty': 'লয়ালটি পয়েন্ট',
    'common.name': 'নাম',
    'common.phone': 'ফোন',
    'common.address': 'ঠিকানা',
    'common.area': 'এলাকা',
    'common.city': 'শহর',
    'common.date': 'তারিখ',
    'common.status': 'অবস্থা',
    'common.customer': 'ক্রেতা',
    'common.group': 'গ্রুপ',
    'common.noGroup': 'গ্রুপ নেই',
    'common.allGroups': 'সব গ্রুপ',
    'common.cash': 'নগদ',
    'common.card': 'কার্ড',
    'common.bank': 'ব্যাংক',
    'common.actions': 'অ্যাকশন',
    'common.category': 'ক্যাটাগরি',
    'common.brand': 'ব্র্যান্ড',
    'common.stock': 'মজুদ',
    'common.product': 'পণ্য',
    'common.barcode': 'বারকোড',
    'common.salePrice': 'বিক্রয় মূল্য',
    'common.costPrice': 'ক্রয় মূল্য',
    'common.search': 'খুঁজুন',
    'products.title': 'পণ্য ও মজুদ',
    'products.add': 'পণ্য যোগ করুন',
    'products.searchPh': 'নাম, SKU বা বারকোড খুঁজুন',
    'products.allCategories': 'সব ক্যাটাগরি',
    'products.allBrands': 'সব ব্র্যান্ড',
    'products.noCategory': 'ক্যাটাগরি নেই',
    'products.noBrand': 'ব্র্যান্ড নেই',
    'products.openingStock': 'প্রারম্ভিক মজুদ (নির্বাচিত শাখা)',
    'products.lowStockLevel': 'কম মজুদের সীমা',
    'products.importCsv': 'CSV আমদানি',
    'customers.title': 'ক্রেতা ও বাকি',
    'customers.searchPh': 'নাম / ফোন খুঁজুন…',
    'customers.ledger': 'ক্রেতার খাতা',
    'customers.purchaseHistory': 'ক্রয়ের ইতিহাস',
    'customers.balanceDue': 'বকেয়া বাকি',
    'customers.collect': 'আদায়',
    'customers.dueOnly': 'শুধু বাকি',
    'sales.title': 'বিক্রির ইতিহাস',
    'sales.searchPh': 'ইনভয়েস নম্বর খুঁজুন…',
    'sales.allStatuses': 'সব অবস্থা',
    'sales.completed': 'সম্পন্ন',
    'sales.cancelled': 'বাতিল',
    'sales.partiallyReturned': 'আংশিক ফেরত',
    'sales.invoice': 'ইনভয়েস',
    'sales.paid': 'পরিশোধিত',
    'sales.due': 'বাকি',
    'sales.payments': 'পেমেন্ট',
    'sales.returns': 'ফেরত',
    'sales.returned': 'ফেরত দেওয়া',
    'pos.payment': 'পেমেন্ট (ভাগে / আংশিক চলবে)',
    'pos.tendered': 'দেওয়া হয়েছে',
    'pos.completeSale': 'বিক্রি সম্পন্ন করুন',
    'pos.addCustomer': 'ক্রেতা যোগ করুন',
    'pos.cart': 'কার্ট',
    'pos.searchPh': 'খুঁজুন বা বারকোড স্ক্যান করুন…',
  },
} as const;

export type I18nKey = keyof (typeof DICTIONARY)['en'];

export function translate(lang: Lang, key: I18nKey): string {
  return DICTIONARY[lang][key] ?? DICTIONARY.en[key] ?? key;
}

function readLang(): Lang {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'bn' ? 'bn' : 'en';
  } catch {
    return 'en';
  }
}

export function setLang(lang: Lang): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // storage unavailable — language still applies for this session
  }
  window.dispatchEvent(new CustomEvent<Lang>(EVENT, { detail: lang }));
  document.documentElement.lang = lang === 'bn' ? 'bn' : 'en';
}

export function useLang(): { lang: Lang; setLang: (lang: Lang) => void; t: (key: I18nKey) => string } {
  const [lang, setLangState] = useState<Lang>('en');
  useEffect(() => {
    setLangState(readLang());
    const onChange = (e: Event) => setLangState((e as CustomEvent<Lang>).detail);
    window.addEventListener(EVENT, onChange);
    return () => window.removeEventListener(EVENT, onChange);
  }, []);
  return { lang, setLang, t: (key) => translate(lang, key) };
}
