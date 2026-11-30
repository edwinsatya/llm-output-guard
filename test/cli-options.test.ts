import { describe, it, expect, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli.js';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
const BIN = join(ROOT, 'src', 'bin.ts');
const TSX = join(ROOT, 'node_modules', '.bin', 'tsx');
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version as string;

/** Spawned, like `bin.test.ts`, because that is how the CLI is actually run. */
function cli(args: string[], input?: string) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(TSX, [BIN, ...args], { cwd: ROOT });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d));
    child.stderr.on('data', (d: Buffer) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 0, stdout, stderr }));
    if (input !== undefined) child.stdin.write(input);
    child.stdin.end();
  });
}

const dir = mkdtempSync(join(tmpdir(), 'log-opts-'));
const reply = join(dir, 'reply.txt');
writeFileSync(
  reply,
  'The pool is created once per worker and never shared, which is why the retry budget ' +
    'reads per pool rather than per service.',
);
const scores = join(dir, 'scores.jsonl');
writeFileSync(scores, `${JSON.stringify({ REPETITION: 0.02 })}\n`);

describe('--version', () => {
  it('prints the installed version and exits 0', async () => {
    const { code, stdout } = await cli(['--version']);
    expect(code).toBe(0);
    expect(stdout.trim()).toBe(VERSION);
  }, 30_000);

  it('answers under a subcommand too, and as -v', async () => {
    expect((await cli(['check', '--version'])).stdout.trim()).toBe(VERSION);
    expect((await cli(['-v'])).stdout.trim()).toBe(VERSION);
  }, 30_000);
});

/*
 * Dropped silently before this, so a typo ran with the defaults and looked
 * configured. `--expect-json` is the realistic one: it reads like an option
 * this command ought to have, and the run it produced checked plain chat.
 */
describe('an unknown option is refused, not ignored', () => {
  it.each([['--jsn'], ['--expect-json'], ['-q']])('check %s exits 2 and names it', async (flag) => {
    const { code, stderr, stdout } = await cli(['check', reply, flag]);
    expect(code).toBe(2);
    expect(stderr).toContain(`Unknown option for check: ${flag}`);
    expect(stdout).toBe('');
  }, 30_000);

  it('calibrate exits 2 and names it', async () => {
    const { code, stderr } = await cli(['calibrate', scores, '--jsno']);
    expect(code).toBe(2);
    expect(stderr).toContain('Unknown option for calibrate: --jsno');
  }, 30_000);

  it('still lets a valued option take a value that starts with a dash', async () => {
    const { code, stderr } = await cli(['check', '--trace', '--window', '-1'], '[]\n');
    expect(code).toBe(2);
    expect(stderr).toContain('--window expects a whole number, 1 or more, got: -1');
  }, 30_000);

  it('accepts every documented option', async () => {
    const { code } = await cli(['check', reply, '--preset', 'lenient', '--json', '--quiet']);
    expect(code).toBe(0);
  }, 30_000);
});

describe('calibrate uses the same exit code as check for a run that could not happen', () => {
  it('exits 2 when the input holds no scores', async () => {
    const { code, stderr } = await cli(['calibrate'], 'not a score\n');
    expect(code).toBe(2);
    expect(stderr).toContain('No scores found');
  }, 30_000);
});

/*
 * In-process, because a spawned child's stdin is a pipe, and the case is a
 * terminal. Before this, both reads waited for an end-of-file nobody knew to
 * type, so the test would have hung rather than failed; the race keeps it a
 * failure.
 */
describe('with nothing piped in', () => {
  const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  afterEach(() => {
    if (descriptor) Object.defineProperty(process.stdin, 'isTTY', descriptor);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  });

  const run = async (argv: string[]) => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    const chunks: string[] = [];
    const errWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((s: string) => (chunks.push(s), true)) as typeof process.stderr.write;
    try {
      const code = await Promise.race([
        main(['node', 'cli', ...argv]),
        new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 2000)),
      ]);
      return { code, err: chunks.join('') };
    } finally {
      process.stderr.write = errWrite;
    }
  };

  it.each([[['calibrate']], [['check']], [['check', '--jsonl']]])(
    '%j says so and exits 2 instead of waiting',
    async (argv) => {
      const { code, err } = await run(argv);
      expect(code).toBe(2);
      expect(err).toContain('No input');
    },
  );
});
