import 'server-only';
import { NonRetriableError } from 'inngest';
import { scanConfig } from '../config';
import { createFakeDeps, type FakeScanDeps } from './fakes';
import type { ScanDeps } from './ports';

/**
 * Real adapters, wired by the tasks that implement them:
 * - T7: `lister: new GmailCandidateLister()`;
 * - T7 + T8: `processor` = `loadMessageForProcessing` (T7) -> `processMessage` (T8) -> persist,
 *   inside one `step.run` per message (fetched text never crosses a step boundary);
 * - T9: `reconciler` = reconcile + persist.
 * Until then only fake deps (`SCAN_FAKE_DEPS=1`) or test deps can run a scan.
 */
function realScanDeps(): ScanDeps | null {
  return null;
}

let testDeps: ScanDeps | undefined;
let devFakes: FakeScanDeps | undefined;

export function getScanDeps(): ScanDeps {
  if (testDeps) return testDeps;
  const cfg = scanConfig();
  if (cfg.fakeDeps) return (devFakes ??= createFakeDeps({ failRate: cfg.fakeFailRate }));
  const real = realScanDeps();
  if (real) return real;
  throw new NonRetriableError('scan deps are not wired yet (T7/T8/T9); set SCAN_FAKE_DEPS=1');
}

/** Tests only. Pass `undefined` to restore the env-selected deps. */
export function setScanDepsForTest(deps: ScanDeps | undefined): void {
  testDeps = deps;
}
