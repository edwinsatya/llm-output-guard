/**
 * What each option accepts, and the two answers to a value that is outside it.
 *
 * ## This module is INTERNAL. It is not public API, at 1.0 or after.
 *
 * Every threshold is compared as `score > threshold`, so a value out of range
 * does not fail -- it quietly changes what the guard does. `maxRepetition: 40`
 * is a typo for 0.4 and passes every response; `NaN`, from a config value that
 * did not parse, is above nothing and below nothing and so passes everything
 * too; `ngram: 0` flags healthy prose; `minRepeats: 1` calls every agent run a
 * loop. A `requiredKeys: 'id'` or a `schema` that is not one went further and
 * threw from inside `checkOutput`, which promises never to.
 *
 * So the same rules are applied twice, with different consequences:
 *
 * - **At setup** -- `withOutputGuard`, `outputGuard`, `createStreamGuard`,
 *   `guardStream`, `createAgentGuard` -- a bad value throws a `TypeError`
 *   naming every bad key. Setup runs once, at startup, with the code that wrote
 *   the config on the stack, which is the one moment a throw is cheap and a
 *   silent fallback would only hide the typo.
 * - **Per call** -- `checkOutput`, `checkTrace` -- a bad value is dropped and
 *   the default applies, exactly as if the key were absent. Those two never
 *   throw: they sit on the response path, and an exception there is not a
 *   `DegenerateOutputError` and slips past the retry predicate the README
 *   recommends.
 *
 * Keys a rule set does not name are left alone, so spreading a preset alongside
 * options of your own still works. Lookups go through `Object.hasOwn` for the
 * reason 1.3.1 gave in `requiredKeys`: an option named `constructor` must not
 * resolve to `Object.prototype.constructor` and be called as a rule.
 */
import { definedOnly } from './defined-only.js';
import { supportedScripts } from '../detectors/script.js';
import { supportedLanguages } from '../detectors/language.js';

/**
 * A test, and how to say what it accepts in an error message -- as a function
 * where the answer is built from a list, so it is built only when it is shown.
 */
export type Rule = readonly [test: (value: unknown) => boolean, expected: string | (() => string)];
export type Rules = Readonly<Record<string, Rule>>;

/*
 * Every rule below is a literal -- no helper calls, no spreads, no list joined
 * at load -- and that is load-bearing rather than style. A bundler keeps any top-level call it cannot
 * prove pure, so `rate(true)` here would ship the check rules, and the script
 * and language tables they reach, into `./agent`, which reads none of them.
 * Rule sets are passed side by side for the same reason, instead of merged.
 */

const isRate = (v: unknown) => typeof v === 'number' && v >= 0 && v <= 1;
const isStrings = (v: unknown) => Array.isArray(v) && v.every((s) => typeof s === 'string');
const isScript = (v: unknown) =>
  typeof v === 'string' && (supportedScripts as readonly string[]).includes(v);

/** A share or a threshold: scores live in 0..1, so a threshold outside it means nothing. */
const RATE: Rule = [isRate, 'a number from 0 to 1'];
const THRESHOLD: Rule = [(v) => v === null || isRate(v), 'a number from 0 to 1, or null'];
/** `NaN` fails every comparison, so it fails this too. `Infinity` passes. */
const SIZE: Rule = [(v) => typeof v === 'number' && v >= 0, 'a number, 0 or more'];
const STRINGS: Rule = [isStrings, 'an array of strings'];
const CALLBACK: Rule = [(v) => v === null || typeof v === 'function', 'a function'];

/**
 * Applied to `checkOutput` on every call. Only the values that change a
 * verdict or throw: a misspelled `expectScript`, `expectLang` or
 * `redundancyScope` already abstains per call, by the detectors' own design,
 * so those are judged at setup alone -- see {@link SETUP_RULES}.
 */
export const CHECK_RULES: Rules = {
  minLength: SIZE,
  maxRepetition: THRESHOLD,
  maxTailLoop: THRESHOLD,
  maxCharTailLoop: THRESHOLD,
  maxCompressibility: THRESHOLD,
  maxTruncation: THRESHOLD,
  nonSpacedCutoff: RATE,
  maxScriptMismatch: RATE,
  maxPromptEcho: RATE,
  maxLangMismatch: RATE,
  ngram: [(v) => Number.isInteger(v) && (v as number) >= 1, 'a whole number, 1 or more'],
  requiredKeys: STRINGS,
  schema: [
    (v) => !v || typeof (v as { '~standard'?: { validate?: unknown } })['~standard']?.validate === 'function',
    'a Standard Schema validator',
  ],
};

/**
 * The options that abstain rather than misbehave. Abstaining is the right
 * per-call answer and the wrong setup answer: an `expectLang: 'english'` that
 * never fires is a check that was never on.
 */
export const SETUP_RULES: Rules = {
  expectScript: [
    (v) => !v || isScript(v) || (Array.isArray(v) && v.length > 0 && v.every(isScript)),
    () => `one of ${supportedScripts.join(', ')}, or an array of them`,
  ],
  expectLang: [
    (v) => !v || (typeof v === 'string' && supportedLanguages.includes(v)),
    () => `one of ${supportedLanguages.join(', ')}`,
  ],
  redundancyScope: [(v) => v === 'document' || v === 'jsonValues', "'document' or 'jsonValues'"],
  prompt: [(v) => !v || typeof v === 'string', 'a string'],
};

/** `createStreamGuard`, alongside the two above. */
export const STREAM_RULES: Rules = {
  checkEvery: SIZE,
  warmup: SIZE,
  window: [(v) => typeof v === 'number' && v > 0, 'a number above 0'],
};

/** `guardStream`'s own callbacks -- which share a name with the adapters' `onDegenerate`. */
export const GUARD_STREAM_RULES: Rules = {
  onDegenerate: CALLBACK,
  onEnd: CALLBACK,
};

/** Every provider adapter and the AI SDK middleware, alongside the three above. */
export const ADAPTER_RULES: Rules = {
  onDegenerate: [
    (v) => v === 'throw' || v === 'abort' || v === 'ignore',
    "'throw', 'abort' or 'ignore'",
  ],
  onVerdict: CALLBACK,
};

/** `checkTrace` per call and `createAgentGuard` at setup. */
export const AGENT_RULES: Rules = {
  window: [(v) => Number.isInteger(v) && (v as number) >= 1, 'a whole number, 1 or more'],
  minTurns: [(v) => Number.isInteger(v) && (v as number) >= 0, 'a whole number, 0 or more'],
  minRepeats: [(v) => Number.isInteger(v) && (v as number) >= 2, 'a whole number, 2 or more'],
  maxPeriod: [(v) => Number.isInteger(v) && (v as number) >= 1, 'a whole number, 1 or more'],
  maxAgentLoop: THRESHOLD,
  ignoreTools: [(v) => v === null || isStrings(v), 'an array of strings'],
};

/** The rule for `key` in the first set that has one. Own keys only. */
const broken = (sets: readonly Rules[], key: string, value: unknown): Rule | undefined => {
  if (value === undefined) return undefined;
  const rule = sets.find((set) => Object.hasOwn(set, key))?.[key];
  return rule && !rule[0](value) ? rule : undefined;
};

/**
 * The per-call answer: a copy holding only the keys that are set and valid,
 * so a spread over the defaults gives the default wherever a value was bad.
 */
export function usable<T extends object>(options: T | null | undefined, ...sets: Rules[]): T {
  const out = definedOnly(options) as Record<string, unknown>;
  for (const key of Object.keys(out)) if (broken(sets, key, out[key])) delete out[key];
  return out as T;
}

/** What a rule accepts, in words. */
export const expectedOf = ([, expected]: Rule): string =>
  typeof expected === 'string' ? expected : expected();

/** What a rejected value was, short enough for a message and never its source. */
const show = (v: unknown): string =>
  typeof v === 'string'
    ? JSON.stringify(v)
    : typeof v === 'function'
      ? 'a function'
      : Array.isArray(v)
        ? 'an array'
        : v !== null && typeof v === 'object'
          ? 'an object'
          : String(v);

/** The setup answer: throw, naming every bad key rather than the first. */
export function assertOptions(options: unknown, ...sets: Rules[]): void {
  if (options == null) return;
  if (typeof options !== 'object') {
    throw new TypeError(`llm-output-guard: options must be an object, got ${show(options)}.`);
  }
  const bad: string[] = [];
  for (const [key, value] of Object.entries(options)) {
    const rule = broken(sets, key, value);
    if (rule) bad.push(`${key} must be ${expectedOf(rule)}, got ${show(value)}`);
  }
  if (bad.length > 0) {
    throw new TypeError(`llm-output-guard: invalid option${bad.length > 1 ? 's' : ''}: ${bad.join('; ')}.`);
  }
}
