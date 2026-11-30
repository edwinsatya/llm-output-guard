import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import * as v from 'valibot';
import { type } from 'arktype';
import { checkOutput } from '../src/check.js';
import { createStreamGuard, guardStream } from '../src/stream.js';
import { checkTrace, createAgentGuard } from '../src/agent.js';
import { withOutputGuard as guardOpenAI } from '../src/openai.js';
import { withOutputGuard as guardAnthropic } from '../src/anthropic.js';
import { withOutputGuard as guardGoogle } from '../src/google.js';
import { outputGuard } from '../src/ai-sdk.js';
import { presets } from '../src/presets.js';
import { supportedScripts } from '../src/detectors/script.js';
import { supportedLanguages } from '../src/detectors/language.js';
import type { CheckOptions } from '../src/types.js';
import type { AgentCheckOptions, AgentTurn } from '../src/agent-types.js';

/**
 * A value outside an option's range throws once at setup, and is ignored on
 * every call after it.
 *
 * Every one of these used to be accepted without a word. `maxRepetition: 40`
 * is a typo for 0.4, and `score > 40` is never true; `NaN` is what a config
 * value that did not parse becomes, and `score > NaN` is never true either.
 * Both build a guard that looks configured and passes a loop. Others went the
 * other way -- `ngram: 0` and `minRepeats: 1` fail healthy output -- or threw
 * from inside `checkOutput`, which promises never to.
 */

const LOOP = 'The answer is here. ' + 'I will check again. '.repeat(60);
const ZH_LOOP = '我需要更多的信息才能回答这个问题'.repeat(40);
const HEALTHY =
  'Indexes speed up reads by keeping a sorted copy of the columns you filter on. ' +
  'The cost is paid on every write, so a table that is written far more often than ' +
  'it is read can end up slower overall. Start from the slow queries, not the schema.';

const loopingStream = () => {
  const state = { started: false };
  async function* source() {
    state.started = true;
    for (let i = 0; i < LOOP.length; i += 20) yield LOOP.slice(i, i + 20);
  }
  return { state, source: source() };
};

const setups: Array<[string, (options: never) => unknown]> = [
  ['createStreamGuard', (o) => createStreamGuard(o)],
  ['guardStream', (o) => guardStream(loopingStream().source, o)],
  ['openai withOutputGuard', (o) => guardOpenAI({}, o)],
  ['anthropic withOutputGuard', (o) => guardAnthropic({}, o)],
  ['google withOutputGuard', (o) => guardGoogle({}, o)],
  ['ai-sdk outputGuard', (o) => outputGuard(o)],
];

describe('every guard rejects a bad value at setup', () => {
  it.each(setups)('%s throws a TypeError naming the option and the value', (_name, setup) => {
    expect(() => setup({ ...presets.chat, maxRepetition: 40 } as never)).toThrow(TypeError);
    expect(() => setup({ ...presets.chat, maxRepetition: 40 } as never)).toThrow(
      'llm-output-guard: invalid option: maxRepetition must be a number from 0 to 1, or null, got 40.',
    );
  });

  it.each(setups)('%s names every bad option, not just the first', (_name, setup) => {
    let message = '';
    try {
      setup({ maxTailLoop: Number('0,5'), ngram: 0, minLength: -1 } as never);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('invalid options:');
    expect(message).toContain('maxTailLoop must be a number from 0 to 1, or null, got NaN');
    expect(message).toContain('ngram must be a whole number, 1 or more, got 0');
    expect(message).toContain('minLength must be a number, 0 or more, got -1');
  });

  it.each(setups)('%s accepts every preset, null, undefined and the range ends', (_name, setup) => {
    for (const preset of Object.values(presets)) expect(() => setup(preset as never)).not.toThrow();
    const edges: CheckOptions = {
      maxRepetition: null,
      maxTailLoop: 0,
      maxCharTailLoop: 1,
      maxCompressibility: undefined,
      maxTruncation: null,
      nonSpacedCutoff: 1,
      minLength: 0,
      ngram: 1,
      expectScript: ['han', 'kana'],
      expectLang: null,
      prompt: '',
      redundancyScope: 'jsonValues',
      requiredKeys: [],
    };
    expect(() => setup(edges as never)).not.toThrow();
  });

  it.each(setups)('%s leaves keys it does not know alone', (_name, setup) => {
    expect(() => setup({ ...presets.chat, myOwnSetting: 40 } as never)).not.toThrow();
    // Not resolved through the prototype chain and called as a rule.
    expect(() => setup({ constructor: 40, toString: 'x', hasOwnProperty: 1 } as never)).not.toThrow();
  });

  it.each(setups)('%s refuses options that are not an object', (_name, setup) => {
    expect(() => setup('chat' as never)).toThrow(
      'llm-output-guard: options must be an object, got "chat".',
    );
  });

  it.each<[string, CheckOptions, string]>([
    ['a misspelled script', { expectScript: 'klingon' as never }, `expectScript must be one of ${supportedScripts.join(', ')}, or an array of them, got "klingon"`],
    ['one misspelled script of two', { expectScript: ['latin', 'klingon'] as never }, 'expectScript must be one of'],
    ['no scripts at all', { expectScript: [] }, 'expectScript must be one of'],
    ['a language name', { expectLang: 'english' }, `expectLang must be one of ${supportedLanguages.join(', ')}, got "english"`],
    ['a scope in the wrong case', { redundancyScope: 'jsonvalues' as never }, "redundancyScope must be 'document' or 'jsonValues', got \"jsonvalues\""],
    ['one required key as a string', { requiredKeys: 'id' as never }, 'requiredKeys must be an array of strings, got "id"'],
    ['a schema that is not one', { schema: {} as never }, 'schema must be a Standard Schema validator, got an object'],
    ['a function that is not a schema', { schema: (() => true) as never }, 'schema must be a Standard Schema validator, got a function'],
    ['a prompt that is a message list', { prompt: [{ role: 'user' }] as never }, 'prompt must be a string, got an array'],
  ])('rejects %s, which the detector would silently abstain on', (_name, options, message) => {
    expect(() => createStreamGuard(options)).toThrow(message);
  });

  it('accepts a Zod, a Valibot and an ArkType schema', () => {
    for (const schema of [z.object({ a: z.number() }), v.object({ a: v.number() }), type({ a: 'number' })]) {
      expect(() => guardOpenAI({}, { expectJson: true, schema: schema as never })).not.toThrow();
    }
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['a stream window of 0', { window: 0 }, 'window must be a number above 0, got 0'],
    ['a NaN check interval', { checkEvery: NaN }, 'checkEvery must be a number, 0 or more, got NaN'],
    ['a warmup given as a string', { warmup: '240' }, 'warmup must be a number, 0 or more, got "240"'],
  ])('createStreamGuard rejects %s', (_name, options, message) => {
    expect(() => createStreamGuard(options as never)).toThrow(message);
  });

  it('createStreamGuard accepts Infinity to mean never check mid-stream', () => {
    const guard = createStreamGuard({ warmup: Infinity });
    expect(guard.push(LOOP)).toBeNull();
    expect(guard.end().ok).toBe(false);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['an unknown action', { onDegenerate: 'warn' }, "onDegenerate must be 'throw', 'abort' or 'ignore', got \"warn\""],
    ['a callback for the action', { onDegenerate: () => {} }, "onDegenerate must be 'throw', 'abort' or 'ignore', got a function"],
    ['a sink that is not a function', { onVerdict: 'console' }, 'onVerdict must be a function, got "console"'],
  ])('the adapters reject %s', (_name, options, message) => {
    expect(() => guardOpenAI({}, options as never)).toThrow(message);
    expect(() => outputGuard(options as never)).toThrow(message);
  });

  it("guardStream rejects the adapters' onDegenerate spelling when it is called, before reading the source", () => {
    const { state, source } = loopingStream();
    expect(() => guardStream(source, { onDegenerate: 'abort' as never })).toThrow(
      'onDegenerate must be a function, got "abort"',
    );
    expect(() => guardStream(source, { onEnd: true as never })).toThrow('onEnd must be a function, got true');
    expect(() => guardStream(source, { onEnd: true as never, maxTailLoop: 50 })).toThrow(
      'invalid options: onEnd must be a function, got true; maxTailLoop must be a number from 0 to 1, or null, got 50.',
    );
    expect(state.started).toBe(false);
  });

  it('guardStream still guards a stream with valid options', async () => {
    let fired = 0;
    const { source } = loopingStream();
    const out: string[] = [];
    for await (const chunk of guardStream(source, { ...presets.chat, onDegenerate: () => void fired++ })) {
      out.push(chunk);
    }
    expect(fired).toBe(1);
    expect(out.join('').length).toBeLessThan(LOOP.length);
  });
});

describe('checkOutput ignores a bad value and keeps the default', () => {
  // Mostly English, partly not: a script score between 0 and the default bar.
  const MIXED = HEALTHY + ' 我需要更多的信息才能回答';

  /** The option, the bad value, and whatever has to be on for it to matter. */
  const bad: Array<[keyof CheckOptions, unknown, CheckOptions?]> = [
    ['maxRepetition', 40],
    ['maxRepetition', NaN],
    ['maxRepetition', -0.1],
    ['maxTailLoop', 40],
    ['maxTailLoop', '0.5'],
    ['maxCharTailLoop', NaN],
    ['maxCompressibility', 7.5],
    ['maxTruncation', NaN, { finishReason: 'length' }],
    ['nonSpacedCutoff', NaN],
    ['nonSpacedCutoff', 2],
    ['maxScriptMismatch', null, { expectScript: 'latin' }],
    ['maxPromptEcho', 60, { prompt: HEALTHY }],
    ['maxLangMismatch', NaN, { expectLang: 'de' }],
    ['minLength', NaN],
    ['ngram', 0],
    ['ngram', 2.5],
    ['ngram', NaN],
  ];

  it.each(bad)('%s: %s gives the default verdict', (option, value, base = {}) => {
    for (const text of [LOOP, ZH_LOOP, HEALTHY, MIXED]) {
      expect(checkOutput(text, { ...base, [option]: value } as CheckOptions)).toEqual(checkOutput(text, base));
    }
  });

  it('no longer passes a loop because every threshold was NaN', () => {
    const fromBadConfig = { ...presets.chat, maxRepetition: NaN, maxTailLoop: NaN, maxCompressibility: NaN };
    expect(checkOutput(LOOP, fromBadConfig).ok).toBe(false);
  });

  it('no longer passes a loop because every threshold was written as a percentage', () => {
    const percentages = { ...presets.chat, maxRepetition: 40, maxTailLoop: 50, maxCompressibility: 75 };
    expect(checkOutput(LOOP, percentages).ok).toBe(false);
  });

  it('keeps character mode on a CJK loop when nonSpacedCutoff is NaN', () => {
    const codes = checkOutput(ZH_LOOP, { ...presets.chat, nonSpacedCutoff: NaN }).reasons.map((r) => r.code);
    expect(codes).toContain('TAIL_LOOP');
  });

  it('does not fail healthy prose because ngram was 0', () => {
    expect(checkOutput(HEALTHY, { ...presets.chat, ngram: 0 }).ok).toBe(true);
  });

  it('does not throw on requiredKeys given as a string', () => {
    const json = '{"id":1,"name":"x"}';
    expect(() => checkOutput(json, { expectJson: true, requiredKeys: 'id' as never })).not.toThrow();
    expect(checkOutput(json, { expectJson: true, requiredKeys: 'id' as never })).toEqual(
      checkOutput(json, { expectJson: true }),
    );
  });

  it.each([{}, { '~standard': {} }, 'zod', 42])('does not throw on a schema of %j', (schema) => {
    const json = '{"id":1}';
    expect(() => checkOutput(json, { expectJson: true, schema: schema as never })).not.toThrow();
    expect(checkOutput(json, { expectJson: true, schema: schema as never }).ok).toBe(true);
  });

  it('leaves a misspelled script or language to the detector, which abstains', () => {
    expect(checkOutput(HEALTHY, { expectScript: 'klingon' as never }).ok).toBe(true);
    expect(checkOutput(HEALTHY, { expectLang: 'english' }).ok).toBe(true);
    // One known script of two is still checked, as before.
    expect(checkOutput(ZH_LOOP.slice(0, 60), { expectScript: ['latin', 'klingon'] as never }).reasons.map((r) => r.code))
      .toContain('SCRIPT_MISMATCH');
  });

  it('does not mutate the options it was given', () => {
    const options = { ...presets.chat, maxRepetition: 40 };
    checkOutput(LOOP, options);
    expect(options.maxRepetition).toBe(40);
  });
});

describe('the agent detector', () => {
  const read = (path: string): AgentTurn => ({
    text: `Reading ${path}.`,
    toolCalls: [{ name: 'read_file', arguments: { path } }],
  });
  const LOOPING: AgentTurn[] = Array.from({ length: 6 }, () => read('src/config.ts'));
  const HEALTHY_RUN: AgentTurn[] = ['a.ts', 'b.ts', 'c.ts', 'd.ts'].map(read);

  it.each<[keyof AgentCheckOptions, unknown, string]>([
    ['window', 0, 'window must be a whole number, 1 or more, got 0'],
    ['minTurns', -1, 'minTurns must be a whole number, 0 or more, got -1'],
    ['minRepeats', 1, 'minRepeats must be a whole number, 2 or more, got 1'],
    ['maxPeriod', 2.5, 'maxPeriod must be a whole number, 1 or more, got 2.5'],
    ['maxAgentLoop', 40, 'maxAgentLoop must be a number from 0 to 1, or null, got 40'],
    ['ignoreTools', 'get_job_status', 'ignoreTools must be an array of strings, got "get_job_status"'],
  ])('createAgentGuard rejects %s: %s', (option, value, message) => {
    expect(() => createAgentGuard({ [option]: value } as AgentCheckOptions)).toThrow(TypeError);
    expect(() => createAgentGuard({ [option]: value } as AgentCheckOptions)).toThrow(message);
  });

  it('createAgentGuard accepts the defaults, null and undefined', () => {
    expect(() => createAgentGuard()).not.toThrow();
    expect(() => createAgentGuard({ maxAgentLoop: null, ignoreTools: null as never, window: undefined })).not.toThrow();
  });

  it.each<[keyof AgentCheckOptions, unknown]>([
    ['window', NaN],
    ['minRepeats', 1],
    ['minRepeats', 0],
    ['maxPeriod', 0],
    ['maxAgentLoop', 40],
    ['maxAgentLoop', NaN],
    ['minTurns', '4'],
  ])('checkTrace: %s: %s gives the default verdict', (option, value) => {
    for (const trace of [LOOPING, HEALTHY_RUN]) {
      expect(checkTrace(trace, { [option]: value } as AgentCheckOptions)).toEqual(checkTrace(trace));
    }
  });

  it('no longer calls four different reads a loop because minRepeats was 1', () => {
    expect(checkTrace(HEALTHY_RUN, { minRepeats: 1 }).ok).toBe(true);
  });

  it('no longer misses a loop because maxPeriod was 0', () => {
    expect(checkTrace(LOOPING, { maxPeriod: 0 }).ok).toBe(false);
  });

  it('checkTrace accepts null in place of options', () => {
    expect(() => checkTrace(LOOPING, null as never)).not.toThrow();
    expect(checkTrace(LOOPING, null as never)).toEqual(checkTrace(LOOPING));
  });
});
