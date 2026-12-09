import type { NextConfig } from 'next';
import { appUrlFallback, assertDeployEnv } from './src/env';

// Importing src/env validates every var (fails the build loudly on a missing one); then the extra
// rules for Vercel production/preview deploys run.
assertDeployEnv();

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Inline the app URL for client code. Previews fall back to https://$VERCEL_BRANCH_URL.
  env: { NEXT_PUBLIC_APP_URL: appUrlFallback() ?? '' },
};

export default nextConfig;
