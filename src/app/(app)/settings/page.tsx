import { isGmailConnectEnabled } from '@/env';

export const dynamic = 'force-dynamic';

export default function SettingsPage() {
  const gmailConnect = isGmailConnectEnabled();
  return (
    <main style={{ padding: 24 }}>
      <h1>Settings</h1>
      <p>Placeholder. Built in T5/T6/T17.</p>
      <p data-testid="gmail-connect-status">
        {gmailConnect
          ? 'Connect Gmail: available.'
          : 'Connect Gmail is disabled on preview deployments; scans here use fake data.'}
      </p>
    </main>
  );
}
