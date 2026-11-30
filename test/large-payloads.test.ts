import { describe, it, expect } from 'vitest';
import { checkOutput, DegenerateOutputError } from '../src/check.js';
import { withOutputGuard as guardOpenAI } from '../src/openai.js';
import { presets } from '../src/presets.js';

/**
 * `checkOutput` never throws, including on payloads far larger or deeper than
 * any healthy response.
 *
 * Both of these threw a `RangeError` under `redundancyScope: 'jsonValues'`
 * before 1.13.0: spreading every span's score into `Math.max` exceeded the
 * engine's argument limit (about 125k strings in plain Node, more under a test
 * runner's larger stack, hence the 500k here), and walking an array nested 20k
 * deep recursed past the call stack -- which `JSON.parse` itself handles
 * without complaint. A `RangeError` is not a `DegenerateOutputError`, so it
 * slipped past the retry predicate the README recommends, and with
 * `checkToolArguments: true` the payload is whatever the model decided to send.
 */

const LOOP = 'The answer is here. ' + 'I will check again. '.repeat(60);

const wide = (n: number, at?: number) =>
  JSON.stringify(Array.from({ length: n }, (_, i) => (i === at ? LOOP : `item ${i} is distinct`)));

const deep = (depth: number, leaf: string) =>
  '['.repeat(depth) + JSON.stringify(leaf) + ']'.repeat(depth);

describe("redundancyScope: 'jsonValues' on extreme payloads", () => {
  it('does not throw on an array of 500k strings, and still finds a loop in one', () => {
    const looping = checkOutput(wide(500_000, 400_000), { redundancyScope: 'jsonValues' });
    expect(looping.reasons.map((r) => r.code)).toEqual(
      expect.arrayContaining(['REPETITION', 'TAIL_LOOP']),
    );
  });

  it('does not throw on an array nested 50k deep', () => {
    expect(() => checkOutput(deep(50_000, 'fine'), { redundancyScope: 'jsonValues' })).not.toThrow();
  });

  it('still measures the string at the bottom of it', () => {
    const verdict = checkOutput(deep(50_000, LOOP), { redundancyScope: 'jsonValues' });
    expect(verdict.reasons.map((r) => r.code)).toContain('TAIL_LOOP');
  });
});

describe('checkToolArguments on extreme arguments', () => {
  /*
   * OpenAI sends arguments as a JSON string, which reaches the span walk
   * through `JSON.parse` -- the path that handles any depth -- so this is the
   * one a model can actually drive into the old recursion.
   */
  it('judges arguments nested 50k deep instead of throwing a RangeError', async () => {
    const client = guardOpenAI(
      {
        chat: {
          completions: {
            create: () =>
              Promise.resolve({
                choices: [{
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [{
                      id: 'call_1',
                      type: 'function',
                      function: { name: 'search', arguments: `{"q":${deep(50_000, LOOP)}}` },
                    }],
                  },
                  finish_reason: 'tool_calls',
                }],
              }),
          },
        },
      },
      { ...presets.chat, checkToolArguments: true },
    );

    const error = await client.chat.completions.create().then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DegenerateOutputError);
  });
});
