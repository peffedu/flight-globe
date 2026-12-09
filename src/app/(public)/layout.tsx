import type { ReactNode } from 'react';

// Public routes, no session required: privacy, terms, goodbye, waitlist, beta.
// Pages are added by T17/T18. Every page path here must be excluded by the src/proxy.ts matcher
// (tests/proxy.test.ts enforces it).
export default function PublicLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
