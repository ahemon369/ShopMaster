import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = {
  title: 'ShopMaster — Shop management for Bangladesh',
  description:
    'Multi-tenant SaaS for managing grocery, pharmacy, fashion, electronics and general shops in Bangladesh. POS, inventory, baki ledger and reports — works offline.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
