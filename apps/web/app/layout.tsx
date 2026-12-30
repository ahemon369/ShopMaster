import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { ServiceWorkerRegistration } from '@/components/offline/service-worker';
import { Providers } from './providers';

export const metadata: Metadata = {
  title: 'ShopMaster — Shop management for Bangladesh',
  manifest: '/manifest.webmanifest',
  icons: { icon: '/icon.svg', apple: '/icon.svg' },
  appleWebApp: { capable: true, title: 'ShopMaster', statusBarStyle: 'default' },
  description:
    'Multi-tenant SaaS for managing grocery, pharmacy, fashion, electronics and general shops in Bangladesh. POS, inventory, baki ledger and reports — works offline.',
};

export const viewport: Viewport = {
  themeColor: '#0b7a55',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-GB" suppressHydrationWarning>
      <head>
        {/* Apply saved/system theme before paint to avoid a flash (Phase 6). */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "try{var t=localStorage.getItem('shopmaster.theme');if(t==='dark'||(!t&&window.matchMedia('(prefers-color-scheme: dark)').matches)){document.documentElement.classList.add('dark')}}catch(e){}",
          }}
        />
      </head>
      <body>
        <ServiceWorkerRegistration />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
