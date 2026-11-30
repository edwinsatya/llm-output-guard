import { describe, it, expect, vi } from 'vitest';
import { DegenerateOutputError, assertOutput, checkOutput } from '../src/check.js';
import { presets } from '../src/presets.js';

/**
 * `instanceof DegenerateOutputError` holds for an error built by any copy of
 * this package, not only the copy the class was imported from.
 *
 * There is always more than one copy. The CommonJS build bundles each entry
 * whole, so `require('llm-output-guard/openai')` threw an error that was not an
 * instance of `require('llm-output-guard').DegenerateOutputError` -- with no
 * ES module anywhere in the app. A second module graph here stands in for that
 * second copy; `scripts/check-resolution.mjs` asserts the same thing against
 * the packed tarball, in both formats, for every entry point.
 */

const LOOP = 'The answer is here. ' + 'I will check again. '.repeat(60);
const verdict = checkOutput(LOOP, presets.chat);

/** A second, independent copy of the package's modules. */
async function secondCopy() {
  vi.resetModules();
  const [check, openai, agent] = await Promise.all([
    import('../src/check.js'),
    import('../src/openai.js'),
    import('../src/agent.js'),
  ]);
  return { ...check, guardOpenAI: openai.withOutputGuard, agent };
}

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (e: unknown) => e,
  );

describe('instanceof DegenerateOutputError across copies of the package', () => {
  it('the second copy really is a different class', async () => {
    const other = await secondCopy();
    expect(other.DegenerateOutputError).not.toBe(DegenerateOutputError);
  });

  it('holds both ways between the two copies', async () => {
    const other = await secondCopy();
    expect(new other.DegenerateOutputError(verdict)).toBeInstanceOf(DegenerateOutputError);
    expect(new DegenerateOutputError(verdict)).toBeInstanceOf(other.DegenerateOutputError);
  });

  it('holds for what an adapter from the other copy throws', async () => {
    const other = await secondCopy();
    const client = other.guardOpenAI(
      {
        chat: {
          completions: {
            create: () =>
              Promise.resolve({
                choices: [{ index: 0, message: { role: 'assistant', content: LOOP }, finish_reason: 'stop' }],
              }),
          },
        },
      },
      presets.chat,
    );
    const error = await rejection(client.chat.completions.create());
    expect(error).toBeInstanceOf(DegenerateOutputError);
    expect((error as DegenerateOutputError).verdict.ok).toBe(false);
  });

  it('holds for assertOutput and assertTrace from the other copy', async () => {
    const other = await secondCopy();
    expect(() => other.assertOutput(LOOP)).toThrow(DegenerateOutputError);
    const run = Array.from({ length: 6 }, () => ({
      text: 'Reading.',
      toolCalls: [{ name: 'read_file', arguments: { path: 'src/config.ts' } }],
    }));
    expect(() => other.agent.assertTrace(run)).toThrow(DegenerateOutputError);
  });

  it('still says no to everything else', () => {
    const lookalike = Object.assign(new Error('Degenerate LLM output: TAIL_LOOP'), {
      name: 'DegenerateOutputError',
      retryable: true,
      verdict,
    });
    for (const value of [lookalike, new Error('x'), { verdict, retryable: true }, null, undefined, 'error', 42]) {
      expect(value instanceof DegenerateOutputError).toBe(false);
    }
  });

  it('gives a subclass ordinary instanceof, not the brand', () => {
    class RateLimited extends DegenerateOutputError {}
    const mine = new RateLimited(verdict);
    expect(mine).toBeInstanceOf(RateLimited);
    expect(mine).toBeInstanceOf(DegenerateOutputError);
    expect(mine).toBeInstanceOf(Error);
    expect(new DegenerateOutputError(verdict)).not.toBeInstanceOf(RateLimited);
  });

  it('adds nothing to the error you log or serialise', () => {
    let error: unknown;
    try {
      assertOutput(LOOP);
    } catch (e) {
      error = e;
    }
    expect(Object.getOwnPropertySymbols(error)).toEqual([]);
    expect(Object.keys(error as object).sort()).toEqual(['name', 'retryable', 'verdict']);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe('DegenerateOutputError');
  });
});
