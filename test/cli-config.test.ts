import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
const BIN = join(ROOT, 'src', 'bin.ts');
const TSX = join(ROOT, 'node_modules', '.bin', 'tsx');

/** Spawned, for the reason `bin.test.ts` gives: test the binary, not the module. */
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

const dir = mkdtempSync(join(tmpdir(), 'lug-config-'));
const file = (name: string, content: string) => {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
};
const config = (name: string, options: unknown) => file(name, JSON.stringify(options));

const HEALTHY = file(
  'healthy.txt',
  'Indexes speed up reads by keeping a sorted copy of the columns you filter on. ' +
    'The cost is paid on every write, so a write-heavy table can end up slower overall.',
);
const LOOPING = file('looping.txt', 'The answer is here. ' + 'I will check again. '.repeat(60));

describe('check --config', () => {
  it('applies a threshold from the file', async () => {
    const strict = config('strict.json', { minLength: 500 });
    expect((await cli(['check', HEALTHY])).code).toBe(0);
    const { code, stdout } = await cli(['check', HEALTHY, '--config', strict]);
    expect(code).toBe(1);
    expect(stdout).toContain('TOO_SHORT');
  }, 30_000);

  it('can switch detectors off with null, and names the file in the summary', async () => {
    const off = config('off.json', { maxRepetition: null, maxTailLoop: null, maxCompressibility: null });
    expect((await cli(['check', LOOPING])).code).toBe(1);
    const { code, stdout } = await cli(['check', LOOPING, '--config', off]);
    expect(code).toBe(0);
    expect(stdout).toContain(`under presets.chat + ${off}`);
  }, 30_000);

  it('layers over --preset rather than replacing it', async () => {
    const keys = config('keys.json', { requiredKeys: ['id'] });
    const missing = file('missing.json.txt', '{"name":"x"}');
    const present = file('present.json.txt', '{"id":1,"name":"x"}');
    const failed = await cli(['check', missing, '--preset', 'strictJson', '--config', keys]);
    expect(failed.code).toBe(1);
    expect(failed.stdout).toContain('INVALID_JSON');
    expect((await cli(['check', present, '--preset', 'strictJson', '--config', keys])).code).toBe(0);
  }, 30_000);

  it('accepts the live-client options, so one file serves the service and CI', async () => {
    const shared = config('shared.json', {
      maxRepetition: 0.4,
      onDegenerate: 'throw',
      checkToolArguments: true,
      window: 2000,
      warmup: 240,
    });
    expect((await cli(['check', HEALTHY, '--config', shared])).code).toBe(0);
  }, 30_000);

  it.each([
    ['a percentage for a share', { maxRepetition: 40 }, 'maxRepetition must be a number from 0 to 1, or null, got 40'],
    ['a misspelt key', { maxRepitition: 0.4 }, 'Unknown option in'],
    ['a switch written as a string', { expectJson: 'false' }, 'expectJson must be true or false, got "false"'],
    ['a live-client value that is wrong', { onDegenerate: 'warn' }, "onDegenerate must be 'throw', 'abort' or 'ignore'"],
    ['a misspelt language', { expectLang: 'english' }, 'expectLang must be one of'],
    ['a schema', { schema: { type: 'object' } }, 'schema cannot come from a JSON file'],
  ])('exits 2 on %s', async (_name, options, message) => {
    const { code, stderr } = await cli(['check', HEALTHY, '--config', config('bad.json', options)]);
    expect(code).toBe(2);
    expect(stderr).toContain(message);
  }, 30_000);

  it('names the misspelt key and what a config can set', async () => {
    const { stderr } = await cli(['check', HEALTHY, '--config', config('typo.json', { maxRepitition: 0.4 })]);
    expect(stderr).toContain('maxRepitition');
    expect(stderr).toContain('maxRepetition');
  }, 30_000);

  it.each([
    ['a missing file', () => join(dir, 'nope.json'), 'Could not read --config'],
    ['a file that is not JSON', () => file('broken.json', '{ maxRepetition: 0.4 }'), 'is not valid JSON'],
    ['a JSON array', () => file('array.json', '[0.4]'), 'must hold a JSON object of options'],
  ])('exits 2 on %s', async (_name, path, message) => {
    const { code, stderr } = await cli(['check', HEALTHY, '--config', path()]);
    expect(code).toBe(2);
    expect(stderr).toContain(message);
  }, 30_000);

  it('exits 2 when the path is missing', async () => {
    const { code, stderr } = await cli(['check', HEALTHY, '--config']);
    expect(code).toBe(2);
    expect(stderr).toContain('--config expects a path');
  }, 30_000);
});

describe('check --trace --config', () => {
  const POLLING = JSON.stringify(
    Array.from({ length: 5 }, () => ({
      text: 'Checking whether it finished.',
      toolCalls: [{ name: 'get_job_status', arguments: { id: 'job_8812' } }],
    })),
  );

  it('reads the run options from the file', async () => {
    const poller = config('poller.json', { ignoreTools: ['get_job_status'] });
    expect((await cli(['check', '--trace'], POLLING + '\n')).code).toBe(1);
    expect((await cli(['check', '--trace', '--config', poller], POLLING + '\n')).code).toBe(0);
  }, 30_000);

  it('lets a flag on the command line beat the file', async () => {
    const lenient = config('lenient-run.json', { maxAgentLoop: 1 });
    expect((await cli(['check', '--trace', '--config', lenient], POLLING + '\n')).code).toBe(0);
    const { code } = await cli(
      ['check', '--trace', '--config', lenient, '--max-agent-loop', '0.9'],
      POLLING + '\n',
    );
    expect(code).toBe(1);
  }, 30_000);

  it('refuses response options under --trace, and run options it cannot use', async () => {
    const response = await cli(
      ['check', '--trace', '--config', config('response.json', { maxRepetition: 0.4 })],
      POLLING + '\n',
    );
    expect(response.code).toBe(2);
    expect(response.stderr).toContain('Under --trace a config sets: window, minTurns');

    const bad = await cli(
      ['check', '--trace', '--config', config('bad-run.json', { minRepeats: 1 })],
      POLLING + '\n',
    );
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('minRepeats must be a whole number, 2 or more, got 1');
  }, 30_000);
});
