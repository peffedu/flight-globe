import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { beforeAll, describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');

// Lint snippets against the real eslint.config.mjs, with type-aware rules off: the fixture paths
// do not exist on disk, and the boundary rules are purely syntactic.
let eslint: ESLint;
beforeAll(() => {
  eslint = new ESLint({
    cwd: root,
    overrideConfig: [tseslint.configs.disableTypeChecked],
  });
});

async function ruleIds(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: resolve(root, filePath) });
  if (!result) throw new Error('no lint result');
  const fatal = result.messages.filter((m) => m.fatal);
  if (fatal.length > 0) throw new Error(`parse error: ${fatal.map((m) => m.message).join('; ')}`);
  return result.messages.map((m) => m.ruleId ?? 'unknown');
}

const DOMAIN_FILE = 'src/domain/__fixture__.ts';

describe('domain purity (src/domain)', () => {
  it('domain_imports_server_fails', async () => {
    expect(
      await ruleIds("import { db } from '@/server/db/client';\nvoid db;\n", DOMAIN_FILE),
    ).toContain('no-restricted-imports');
    expect(await ruleIds("import { x } from '../server/x';\nvoid x;\n", DOMAIN_FILE)).toContain(
      'no-restricted-imports',
    );
  });

  it('domain_imports_react_fails', async () => {
    expect(
      await ruleIds("import { useState } from 'react';\nvoid useState;\n", DOMAIN_FILE),
    ).toContain('no-restricted-imports');
    expect(
      await ruleIds("import { headers } from 'next/headers';\nvoid headers;\n", DOMAIN_FILE),
    ).toContain('no-restricted-imports');
  });

  it('domain_imports_node_fs_fails', async () => {
    for (const mod of [
      'node:fs',
      'fs',
      'crypto',
      'drizzle-orm',
      '@neondatabase/serverless',
      '@/env',
    ]) {
      expect(await ruleIds(`import * as m from '${mod}';\nvoid m;\n`, DOMAIN_FILE), mod).toContain(
        'no-restricted-imports',
      );
    }
  });

  it('domain_uses_fetch_fails', async () => {
    expect(await ruleIds("export const f = () => fetch('https://x');\n", DOMAIN_FILE)).toContain(
      'no-restricted-globals',
    );
    expect(await ruleIds('export const e = process.env;\n', DOMAIN_FILE)).toContain(
      'no-restricted-globals',
    );
  });

  it('domain_imports_zod_ok', async () => {
    expect(
      await ruleIds("import { z } from 'zod';\nexport const s = z.string();\n", DOMAIN_FILE),
    ).toEqual([]);
  });

  it('server_imports_domain_ok', async () => {
    const code =
      "import 'server-only';\nimport { assertNever } from '@/domain/assert';\nexport { assertNever };\n";
    expect(await ruleIds(code, 'src/server/__fixture__.ts')).toEqual([]);
  });

  it('component_imports_db_fails', async () => {
    const code = "import { db } from '@/server/db/client';\nexport const x = db;\n";
    expect(await ruleIds(code, 'src/components/__Fixture__.tsx')).toContain(
      'no-restricted-imports',
    );
    expect(await ruleIds(code, 'src/app/(app)/globe/page.tsx')).toContain('no-restricted-imports');
    const crypto =
      "import { encrypt } from '@/server/crypto/envelope';\nexport const x = encrypt;\n";
    expect(await ruleIds(crypto, 'src/components/__Fixture__.tsx')).toContain(
      'no-restricted-imports',
    );
  });
});

describe('src/** hygiene', () => {
  it('inner_html_assignment_fails', async () => {
    const file = 'src/components/__Fixture__.ts';
    expect(
      await ruleIds(
        "export const f = (el: HTMLElement) => { el.innerHTML = '<b>x</b>'; };\n",
        file,
      ),
    ).toContain('no-restricted-syntax');
    expect(
      await ruleIds("export const f = (el: HTMLElement) => { el.outerHTML = 'x'; };\n", file),
    ).toContain('no-restricted-syntax');
    expect(
      await ruleIds(
        "export const f = (el: HTMLElement) => el.insertAdjacentHTML('beforeend', 'x');\n",
        file,
      ),
    ).toContain('no-restricted-syntax');
  });

  it('dangerously_set_inner_html_fails', async () => {
    const code = "export const C = () => <div dangerouslySetInnerHTML={{ __html: 'x' }} />;\n";
    expect(await ruleIds(code, 'src/components/__Fixture__.tsx')).toContain('no-restricted-syntax');
  });

  it('process_env_outside_env_ts_fails', async () => {
    const code = 'export const k = process.env.AUTH_SECRET;\n';
    expect(await ruleIds(code, 'src/server/__fixture__.ts')).toContain('no-restricted-properties');
    expect(await ruleIds(code, 'src/env.ts')).not.toContain('no-restricted-properties');
  });
});

describe('repo structure', () => {
  it('every_server_module_imports_server_only', () => {
    const files = globSync('src/server/**/*.{ts,tsx}', { cwd: root }).filter(
      (f) => !/\.test\.tsx?$/.test(f),
    );
    const missing = files.filter((f) => {
      const firstStatement = readFileSync(resolve(root, f), 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l !== '' && !l.startsWith('//') && !l.startsWith('/*') && !l.startsWith('*'));
      return !/^import ['"]server-only['"];?$/.test(firstStatement ?? '');
    });
    expect(missing).toEqual([]);
  });

  it('no_tsx_in_domain', () => {
    expect(globSync('src/domain/**/*.tsx', { cwd: root })).toEqual([]);
  });
});
