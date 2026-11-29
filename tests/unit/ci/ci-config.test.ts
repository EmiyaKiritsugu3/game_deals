import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  });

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
    const installSection = bunfig.match(/^\[install\]\n([\s\S]*?)(?=^\[|$)/m)?.[1];

    expect(installSection).toMatch(/^frozenLockfile = true$/m);
  });

  it('exposes the repository audit command', () => {
    const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };

    expect(packageJson.scripts.audit).toBe('bun audit');
  });
});

describe('nightly Bun version parity', () => {
  it('pins all five nightly jobs and the other workflows to Bun 1.4.2', () => {
    const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      packageManager: string;
    };
    const workflowDirectory = join(root, '.github/workflows');
    const workflows = readdirSync(workflowDirectory)
      .filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'))
      .map((file) => readFileSync(join(workflowDirectory, file), 'utf8'));
    const nightlyPins = [...nightly.matchAll(/bun-version:\s*(\S+)/g)].map((match) => match[1]);
    const allPins = workflows.flatMap((workflow) =>
      [...workflow.matchAll(/bun-version:\s*(\S+)/g)].map((match) => match[1])
    );

    expect(packageJson.packageManager).toBe('bun@1.4.2');
    expect(nightlyPins).toHaveLength(5);
    expect(nightlyPins).toEqual(Array<string>(5).fill('1.4.2'));
    expect(allPins.every((version) => version === '1.4.2')).toBe(true);
  });
});

describe('nightly coverage-trend job', () => {
  it('runs the Vitest coverage script', () => {
    const { arguments: capturedArguments, result } = runNightlyStep('Coverage report');

    expect(result.status).toBe(0);
    expect(capturedArguments).toBe('run test:coverage');
  });

  it('propagates a failing coverage command through tee', () => {
    const { result } = runNightlyStep('Coverage report', 42);

    expect(result.status).toBe(42);
  });
});
