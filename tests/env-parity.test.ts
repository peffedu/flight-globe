import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clientSchema, serverSchema } from '@/env';

const root = resolve(import.meta.dirname, '..');
const schemaKeys = [...Object.keys(serverSchema), ...Object.keys(clientSchema)].sort();

/** Keys in a dotenv file; "# KEY=" lines count (optional / platform-provided vars). */
function dotenvKeys(file: string): string[] {
  const keys = readFileSync(resolve(root, file), 'utf8')
    .split('\n')
    .map((line) => /^#?\s*([A-Z][A-Z0-9_]*)=/.exec(line)?.[1])
    .filter((k): k is string => !!k);
  return [...new Set(keys)].sort();
}

describe('env parity', () => {
  it.each(['.env.example', '.env.ci'])('%s lists exactly the src/env.ts keys', (file) => {
    expect(dotenvKeys(file)).toEqual(schemaKeys);
  });
});
