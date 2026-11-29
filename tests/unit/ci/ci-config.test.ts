import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const root = join(__dirname, '../../..');
const nightly = readFileSync(join(root, '.github/workflows/nightly.yml'), 'utf8');
const tempDirectories: string[] = [];

function extractRunBlock(stepName: string): string {
  const escapedName = stepName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = nightly.match(
    new RegExp(`      - name: ${escapedName}\\n        run: \\|\\n((?:          .*\\n?)+)`)
  );

  if (!match) throw new Error(`Missing run block for nightly step: ${stepName}`);

  return match[1]
    .split('\n')
    .map((line) => line.replace(/^ {10}/, ''))
    .join('\n');
}

function runNightlyStep(stepName: string, bunExitCode = 0) {
  const directory = mkdtempSync(join(tmpdir(), 'gamedeals-ci-config-'));
  tempDirectories.push(directory);
  const argumentsFile = join(directory, 'bun-arguments.txt');
  const bunPath = join(directory, 'bun');

  writeFileSync(
    bunPath,
    `#!/usr/bin/env bash\nprintf '%s\\n' "$*" > "$BUN_ARGUMENTS_FILE"\nexit "$FAKE_BUN_EXIT_CODE"\n`,
    { mode: 0o755 }
  );

  const result = spawnSync('bash', ['-e', '-c', extractRunBlock(stepName)], {
    cwd: directory,
    encoding: 'utf8',
    env: {
      ...process.env,
      BUN_ARGUMENTS_FILE: argumentsFile,
      FAKE_BUN_EXIT_CODE: String(bunExitCode),
      PATH: `${directory}${delimiter}${process.env.PATH ?? ''}`,
    },
    timeout: 5_000,
  });

  expect(result.error).toBeUndefined();

  return {
    arguments: readFileSync(argumentsFile, 'utf8').trim(),
    result,
  };
}

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

describe('reproducible Bun configuration', () => {
  it('enables frozen lockfile installs', () => {
    const bunfig = readFileSync(join(root, 'bunfig.toml'), 'utf8');
    const installSection = bunfig.split(/^\[install\]\s*$/m)[1]?.split(/^\[/m)[0];

    expect(installSection).toMatch(/^frozenLockfile = true$/m);
  });

  it('exposes the repository audit command', () => {
    const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };

    expect(packageJson.scripts.audit).toBe('bun audit');
  });
});

describe('patched dependency pins', () => {
  it('pins Next to 16.4.6', () => {
    const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };

    expect(packageJson.dependencies.next).toBe('16.4.6');
  });

  it('pins Vitest to 4.1.12', () => {
    const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      devDependencies: Record<string, string>;
    };

    expect(packageJson.devDependencies.vitest).toBe('4.1.12');
  });

  it('pins Vitest coverage integration to 4.1.12', () => {
    const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      devDependencies: Record<string, string>;
    };
    const coverageVersion = packageJson.devDependencies['@vitest/coverage-istanbul'];

    expect(coverageVersion).toBe('4.1.12');
    expect(coverageVersion).toBe(packageJson.devDependencies.vitest);
  });

  it('pins the direct fast-uri dependency to 3.1.9', () => {
    const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };

    expect(packageJson.dependencies['fast-uri']).toBe('3.1.9');
  });

  it('overrides the patched transitive dependencies', () => {
    const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      resolutions: Record<string, string>;
    };

    expect(packageJson.resolutions).toMatchObject({
      'fast-uri': '3.1.9',
      glob: '14.0.6',
      minimatch: '11.0.9',
      'smol-toml': '1.9.1',
    });
  });
});

describe('workflow Bun version parity', () => {
  it('pins every ci.yml and nightly.yml setup-bun step to Bun 1.4.2', () => {
    const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      packageManager: string;
    };
    const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
    const setupBunPins = (workflow: string) =>
      [
        ...workflow.matchAll(/- uses: oven-sh\/setup-bun@v2\n\s+with:\n\s+bun-version:\s*(\S+)/g),
      ].map((match) => match[1]);

    expect(packageJson.packageManager).toBe('bun@1.4.2');
    expect(setupBunPins(ci)).toEqual(['1.4.2', '1.4.2']);
    expect(setupBunPins(nightly)).toEqual(Array<string>(5).fill('1.4.2'));
  });
});

describe('nightly coverage-trend job', () => {
  it('runs the Vitest coverage script', () => {
    const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    const { arguments: capturedArguments, result } = runNightlyStep('Coverage report');

    expect(packageJson.scripts['test:coverage']).toBe('bun --bun vitest run --coverage');
    expect(result.status).toBe(0);
    expect(capturedArguments).toBe('run test:coverage');
  });

  it('propagates a failing coverage command through tee', () => {
    const { result } = runNightlyStep('Coverage report', 42);

    expect(result.status).toBe(42);
  });
});
