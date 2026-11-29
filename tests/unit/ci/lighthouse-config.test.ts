import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const root = join(__dirname, '../../..');
const tempDirectories: string[] = [];

function loadJson(path: string): unknown {
  return JSON.parse(readFileSync(join(root, path), 'utf8')) as unknown;
}

describe('lighthouserc.json budgets (T10)', () => {
  it('carries no collect.url — URLs come from CLI flags (LHCI does not expand ${} in JSON)', () => {
    const cfg = loadJson('lighthouserc.json') as {
      ci: { collect: { url?: string[] } };
    };
    expect(cfg.ci.collect.url).toBeUndefined();
  });

  it('enforces LCP/CLS/TBT budgets from spec', () => {
    const cfg = loadJson('lighthouserc.json') as {
      ci: { assert: { assertions: Record<string, [string, { maxNumericValue: number }]> } };
    };
    const a = cfg.ci.assert.assertions;
    expect(a['largest-contentful-paint']).toEqual(['error', { maxNumericValue: 2500 }]);
    expect(a['cumulative-layout-shift']).toEqual(['error', { maxNumericValue: 0.1 }]);
    expect(a['total-blocking-time']).toEqual(['error', { maxNumericValue: 300 }]);
  });
});

describe('nightly.yml lighthouse job (T10)', () => {
  const yml = readFileSync(join(root, '.github/workflows/nightly.yml'), 'utf8');

  function collectUrls(baseUrl: string) {
    const directory = mkdtempSync(join(tmpdir(), 'gamedeals-lighthouse-'));
    tempDirectories.push(directory);
    const argumentsFile = join(directory, 'lighthouse-arguments.txt');
    const bunxPath = join(directory, 'bunx');

    writeFileSync(bunxPath, `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "$LHCI_ARGUMENTS_FILE"\n`, {
      mode: 0o755,
    });

    const runBlock = yml.match(
      / {6}- name: Lighthouse CI budgets\n {8}run: >\n((?: {10}.*\n?)+)/
    )?.[1];
    if (!runBlock) throw new Error('Missing Lighthouse CI budgets run block');

    const script = runBlock
      .trim()
      .split('\n')
      .map((line) => line.replace(/^ {10}/, ''))
      .join(' ');
    const result = spawnSync('bash', ['-e', '-c', script], {
      cwd: directory,
      encoding: 'utf8',
      env: {
        ...process.env,
        LHCI_ARGUMENTS_FILE: argumentsFile,
        LHCI_URL: baseUrl,
        PATH: `${directory}${delimiter}${process.env.PATH ?? ''}`,
      },
      timeout: 5_000,
    });

    expect(result.error).toBeUndefined();

    const urls = readFileSync(argumentsFile, 'utf8')
      .split('\n')
      .filter((argument) => argument.startsWith('--collect.url='))
      .map((argument) => argument.slice('--collect.url='.length));

    return { result, urls };
  }

  afterEach(() => {
    for (const directory of tempDirectories.splice(0)) {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it.each([
    ['https://example.com/', 'https://example.com/'],
    ['https://example.com', 'https://example.com/'],
  ])('normalizes the three spec page URLs for %s', (baseUrl, normalizedUrl) => {
    const { result, urls } = collectUrls(baseUrl);

    expect(result.status).toBe(0);
    expect(urls).toEqual([
      normalizedUrl,
      `${normalizedUrl}deals/under-10`,
      `${normalizedUrl}search`,
    ]);
  });

  it('uses VERCEL_APP_URL as the Lighthouse base URL', () => {
    expect(yml).toContain('LHCI_URL: ${{ secrets.VERCEL_APP_URL');
  });
});
