import { describe, it, expect } from 'vitest';
import { checkOutput } from '../src/check.js';
import { createStreamGuard } from '../src/stream.js';
import { checkTrace } from '../src/agent.js';
import { presets } from '../src/presets.js';
import type { CheckOptions } from '../src/types.js';
import type { AgentTurn } from '../src/agent-types.js';

/**
 * `undefined` means "not set", never "off".
 *
 * Every options merge was `{ ...DEFAULTS, ...options }`, which copies a key
 * that is present with the value `undefined` over its default. So
 * `{ ...presets.chat, maxTailLoop: config.tailLoop }` with the config key
 * missing switched `TAIL_LOOP` off without a word -- the shape of a guard that
 * looks configured and does not run. `null` is the documented way to disable a
 * detector, and it still is.
 */

const LOOP = 'The answer is here. ' + 'I will check again. '.repeat(60);
const ZH_LOOP = '我需要更多的信息才能回答这个问题'.repeat(40);
const SHORT = 'ok';

const codes = (text: string, options: CheckOptions) =>
  checkOutput(text, options).reasons.map((r) => r.code);

describe('checkOutput treats an undefined option as absent', () => {
  const unset: CheckOptions = {
    minLength: undefined,
    maxRepetition: undefined,
    maxTailLoop: undefined,
    maxCharTailLoop: undefined,
    nonSpacedCutoff: undefined,
    maxCompressibility: undefined,
    maxTruncation: undefined,
    finishReason: undefined,
    expectJson: undefined,
    allowJsonFence: undefined,
    requiredKeys: undefined,
    schema: undefined,
    expectScript: undefined,
    maxScriptMismatch: undefined,
    prompt: undefined,
    maxPromptEcho: undefined,
    expectLang: undefined,
    maxLangMismatch: undefined,
    ngram: undefined,
    redundancyScope: undefined,
  };

  it.each([
    ['a word loop', LOOP],
    ['a Chinese loop', ZH_LOOP],
    ['a short reply', SHORT],
  ])('every option undefined gives the same verdict as no options, on %s', (_name, text) => {
    expect(checkOutput(text, unset)).toEqual(checkOutput(text, {}));
  });

  it.each(['maxRepetition', 'maxTailLoop', 'maxCompressibility'] as const)(
    '%s: undefined keeps the detector on, null still turns it off',
    (option) => {
      const code = { maxRepetition: 'REPETITION', maxTailLoop: 'TAIL_LOOP', maxCompressibility: 'LOW_ENTROPY' }[option];
      expect(codes(LOOP, { ...presets.chat, [option]: undefined })).toContain(code);
      expect(codes(LOOP, { ...presets.chat, [option]: null })).not.toContain(code);
    },
  );

  it('maxCharTailLoop: undefined keeps character mode on', () => {
    expect(codes(ZH_LOOP, { ...presets.chat, maxCharTailLoop: undefined })).toContain('TAIL_LOOP');
    expect(codes(ZH_LOOP, { ...presets.chat, maxCharTailLoop: null })).not.toContain('TAIL_LOOP');
  });

  it('minLength: undefined falls back to the default rather than to no minimum', () => {
    expect(checkOutput(SHORT, { minLength: undefined }).scores).toHaveProperty('TOO_SHORT');
  });

  it('ngram: undefined reports the n-gram size actually used', () => {
    const message = checkOutput(LOOP, { ngram: undefined }).reasons.find(
      (r) => r.code === 'REPETITION',
    )?.message;
    expect(message).toContain('3-grams');
    expect(message).not.toContain('undefined');
  });

  it('still accepts null in place of an options object', () => {
    expect(() => checkOutput(LOOP, null as never)).not.toThrow();
    expect(checkOutput(LOOP, null as never)).toEqual(checkOutput(LOOP, {}));
  });

  it('does not mutate the options it was given', () => {
    const options: CheckOptions = { ...presets.chat, maxTailLoop: undefined };
    checkOutput(LOOP, options);
    expect(Object.keys(options)).toContain('maxTailLoop');
  });
});

describe('the stream guard inherits it', () => {
  it('catches a loop mid-stream with maxTailLoop: undefined', () => {
    const guard = createStreamGuard({ ...presets.chat, maxTailLoop: undefined, maxRepetition: undefined });
    let failed = false;
    for (let i = 0; i < LOOP.length && !failed; i += 20) {
      const verdict = guard.push(LOOP.slice(i, i + 20));
      if (verdict && !verdict.ok) failed = true;
    }
    expect(failed).toBe(true);
  });
});

describe('the agent detector treats an undefined option as absent', () => {
  const LOOPING_TRACE: AgentTurn[] = Array.from({ length: 6 }, () => ({
    text: 'Reading the config again.',
    toolCalls: [{ name: 'read_file', arguments: { path: 'src/config.ts' } }],
  }));

  /*
   * The worst of these before the fix: `minRepeats` or `maxPeriod` undefined
   * made the period search's upper bound `NaN`, so it ran zero times and the
   * score was 0.000 on a run that does nothing but repeat itself.
   */
  it.each(['window', 'minTurns', 'minRepeats', 'maxPeriod', 'maxAgentLoop'] as const)(
    '%s: undefined gives the default verdict',
    (option) => {
      const verdict = checkTrace(LOOPING_TRACE, { [option]: undefined });
      expect(verdict).toEqual(checkTrace(LOOPING_TRACE));
      expect(verdict.ok).toBe(false);
    },
  );
});
