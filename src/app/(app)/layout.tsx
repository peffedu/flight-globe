import type { ReactNode } from 'react';

// Signed-in app routes: globe, flights, review, settings, admin.
// T5 adds `await requireUser()` here (database sessions, D14); until then this is a pass-through.
export default function AppLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
