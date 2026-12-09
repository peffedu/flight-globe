import 'server-only';
import { promoteDepartedCron } from './cron';
import { processScanBatch } from './scan/batch';
import { onScanCancelled } from './scan/cancelled';
import { scanPipeline } from './scan/pipeline';

/** Every Inngest function the app serves at `/api/inngest`. */
export const functions = [scanPipeline, processScanBatch, onScanCancelled, promoteDepartedCron];
