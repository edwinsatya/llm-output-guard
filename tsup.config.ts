import { defineConfig, type Options } from 'tsup';

/*
 * `satisfies Options` rather than `as const`: the latter made `format` a
 * readonly tuple, which tsup's own `Format[]` will not accept. This checks the
 * shape against tsup's types while still contextually typing `outExtension`.
 */
const shared = {
  format: ['esm', 'cjs'],
  sourcemap: true,
  treeshake: true,
  target: 'es2022',
  outExtension: ({ format }) => ({ js: format === 'cjs' ? '.cjs' : '.js' }),
  /*
   * Maps without the sources inlined. With them, the maps were 1.6 MB of a
   * 2.2 MB install -- a full second copy of `src/` per format, for a package
   * whose bundle is 6 KB. Without them a stack trace under
   * `--enable-source-maps` still resolves to the `src/` file and line, which
   * is what a map is for here; the output is not minified, so reading
   * `dist/` directly is the other half and needs no map at all.
   */
  esbuildOptions(options) {
    options.sourcesContent = false;
  },
} satisfies Options;

export default defineConfig([
  {
    ...shared,
    entry: [
      'src/index.ts',
      'src/ai-sdk.ts',
      'src/openai.ts',
      'src/anthropic.ts',
      'src/google.ts',
      'src/agent.ts',
    ],
    dts: true,
    clean: true,
  },
  {
    // Separate build purely for the shebang, which tsup applies per config.
    // `clean` is off so this does not delete the library built above.
    ...shared,
    entry: ['src/bin.ts'],
    // ESM only. `bin` points at `dist/bin.js` and nothing can `require` an
    // executable, so the CommonJS copy was 50 KB plus its map that never ran.
    format: ['esm'],
    dts: false,
    clean: false,
    banner: { js: '#!/usr/bin/env node' },
  },
]);
