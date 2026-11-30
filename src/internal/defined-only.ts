/**
 * A copy of an options object without the keys whose value is `undefined`.
 *
 * ## This module is INTERNAL. It is not public API, at 1.0 or after.
 *
 * Every options merge here was `{ ...DEFAULTS, ...options }`, and a spread
 * copies a key that is present with the value `undefined` -- so
 * `{ maxTailLoop: undefined }` did not mean "the default", it overwrote the
 * default with nothing. On a threshold that is a detector switched off: the
 * checks read `!= null` as "enabled" and `score > undefined` is never true. On
 * a count it was quieter still: `ngram: undefined` printed "undefined-grams",
 * and `minRepeats: undefined` made `AGENT_LOOP`'s period search run zero times.
 *
 * Nobody writes `undefined` on purpose. They write
 * `{ ...presets.chat, maxTailLoop: config.tailLoop }` with the config key
 * missing, and get a guard that looks configured and does not run, which is
 * the failure this package exists to catch. `null` stays the way to disable a
 * detector; `undefined` now means what an absent key means.
 *
 * Typed as the input so the spread it feeds keeps exactly the type it had.
 * Tolerates `null` for the same reason `checkOutput` tolerates a `null` text:
 * spreading `null` was a no-op, and turning it into a throw would be a
 * regression on the hottest path in the package.
 */
export function definedOnly<T extends object>(options: T | null | undefined): T {
  const out = {} as T;
  if (options == null) return out;
  for (const key of Object.keys(options) as Array<keyof T>) {
    if (options[key] !== undefined) out[key] = options[key];
  }
  return out;
}
