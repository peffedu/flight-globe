import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { fontVariables } from './fonts';
import '@/styles/tokens.css';

export const metadata: Metadata = {
  title: 'Flight Globe',
  description: 'Your flights from Gmail, on a globe.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={fontVariables}>
      <body>{children}</body>
    </html>
  );
}
