import { Barlow, Barlow_Condensed } from 'next/font/google';

// Self-hosted at build time by next/font: no runtime Google Fonts request (D22).
// Weights mirror the prototype; T11 owns changes.
export const barlow = Barlow({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  display: 'swap',
  variable: '--font-barlow',
});

export const barlowCondensed = Barlow_Condensed({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  display: 'swap',
  variable: '--font-barlow-condensed',
});

export const fontVariables = `${barlow.variable} ${barlowCondensed.variable}`;
