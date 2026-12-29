/** Public catalog slug rules (/shop/[slug]). */
export const CATALOG_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const RESERVED_CATALOG_SLUGS = new Set([
  'admin',
  'api',
  'app',
  'login',
  'register',
  'onboarding',
  'shop',
  'shops',
  'shopmaster',
  'settings',
  'billing',
  'pos',
  'products',
  'sales',
  'customers',
  'support',
  'help',
  'about',
  'pricing',
  'www',
  'public',
  'catalog',
  'order',
  'orders',
  'checkout',
  'cart',
  'account',
  'dashboard',
]);

export function normalizeCatalogSlug(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidCatalogSlug(slug: string): boolean {
  return (
    slug.length >= 3 &&
    slug.length <= 60 &&
    CATALOG_SLUG_PATTERN.test(slug) &&
    !RESERVED_CATALOG_SLUGS.has(slug)
  );
}
