/**
 * Do the published types resolve in a consumer's TypeScript?
 *
 *   npm run check:resolution
 *
 * ## The bug this exists to catch, which it did not catch
 *
 * Under `moduleResolution: "node"` -- classic node10, still the default
 * whenever `module` is `commonjs` -- every adapter subpath failed to typecheck
 * with TS2307. `node` resolution ignores the `exports` map entirely: it finds
 * the root through the top-level `types` field and finds *nothing* for a
 * subpath. A consumer on an older tsconfig could import `llm-output-guard` and
 * not one adapter.
 *
 * Nothing here would have noticed. This repo typechecks under `bundler`, and so
 * does `check-peers.mjs`, so both halves of the existing type coverage sat on
 * the side of the fence where it works. The fix -- `typesVersions` -- is
 * currently defended by a unit test that derives the list from `exports`, which
 * catches the list drifting but never asks TypeScript whether it actually
 * resolves. This asks.
 *
 * ## Why this is not folded into `check-peers.mjs`
 *
 * That script answers a different question -- does a declared peer range still
 * work -- and answers it per peer per version. Resolution is a property of
 * *our own* package, identical for every peer, so running it inside that matrix
 * would repeat the same answer seven times.
 *
 * It needs no peer installed at all, which is the design paying off: every
 * adapter subpath is structurally typed against its SDK rather than importing
 * from it, so the types resolve and check with nothing beside them.
 *
 * ## And one runtime question, because the tarball is already installed
 *
 * Does every entry point, in both formats, throw an error that is
 * `instanceof` every exported `DegenerateOutputError`? The CommonJS build
 * bundles each entry whole, so each carries its own class -- and before 1.13 an
 * adapter required from `llm-output-guard/openai` threw an error that was not an
 * instance of `require('llm-output-guard').DegenerateOutputError`. Unit tests
 * import `src/`, where there is one class, so only the packed build can show it.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = fileURLToPath(new URL('..', import.meta.url));

/**
 * Every entry point, exercised for types rather than merely imported.
 *
 * A bare `import` can be elided by the compiler; using the values keeps the
 * declarations genuinely resolved. The adapter clients are stubs because these
 * subpaths are structurally typed -- that is exactly what is being asserted.
 */
const PROBE_TS = `
import {
  checkOutput,
  assertOutput,
  presets,
  DegenerateOutputError,
  type Verdict,
  type ReasonCode,
} from 'llm-output-guard';
import { withOutputGuard as guardOpenAI, toTurn as fromOpenAI } from 'llm-output-guard/openai';
import { withOutputGuard as guardAnthropic, toTurn as fromAnthropic } from 'llm-output-guard/anthropic';
import { withOutputGuard as guardGoogle, toTurn as fromGoogle } from 'llm-output-guard/google';
import { outputGuard, toTurn as fromAiSdk } from 'llm-output-guard/ai-sdk';
import {
  checkTrace,
  assertTrace,
  createAgentGuard,
  agentLoopScore,
  type AgentTurn,
} from 'llm-output-guard/agent';

const verdict: Verdict = checkOutput('some model output', presets.chat);
const codes: ReasonCode[] = verdict.reasons.map((r) => r.code);
const text: string = assertOutput('some model output', presets.lenient);

const turn: AgentTurn = { text: 'Reading.', toolCalls: [{ name: 'read_file', arguments: {} }] };
const runVerdict: Verdict = checkTrace([turn]);
const guard = createAgentGuard({ ignoreTools: ['get_job_status'] });
const size: number = guard.size;
const score: number = agentLoopScore([turn]);

// \`instanceof\` is by brand, through a static \`Symbol.hasInstance\`; it must
// still narrow, or every retry predicate written against it stops compiling.
const retryable = (error: unknown): boolean =>
  error instanceof DegenerateOutputError && error.retryable && !error.verdict.ok;

export const surface = {
  codes,
  text,
  runVerdict,
  size,
  score,
  retryable,
  assertTrace,
  guardOpenAI,
  guardAnthropic,
  guardGoogle,
  outputGuard,
  mappers: [fromOpenAI, fromAnthropic, fromGoogle, fromAiSdk],
};
`;

/**
 * Every entry point's error, from both builds, against every exported class.
 * Stub clients again: what is under test is the package, not an SDK.
 */
const PROBE_RUNTIME = `
const LOOP = 'The answer is here. ' + 'I will check again. '.repeat(60);
const answer = (create) => async () => create();
const stubs = {
  'llm-output-guard/openai': (m) => m.withOutputGuard({ chat: { completions: { create: answer(() => ({
    choices: [{ index: 0, message: { role: 'assistant', content: LOOP }, finish_reason: 'stop' }],
  })) } } }).chat.completions.create(),
  'llm-output-guard/anthropic': (m) => m.withOutputGuard({ messages: { create: answer(() => ({
    type: 'message', role: 'assistant', content: [{ type: 'text', text: LOOP }], stop_reason: 'end_turn',
  })) } }).messages.create(),
  'llm-output-guard/google': (m) => m.withOutputGuard({ models: { generateContent: answer(() => ({
    candidates: [{ content: { role: 'model', parts: [{ text: LOOP }] }, finishReason: 'STOP' }],
  })) } }).models.generateContent(),
  'llm-output-guard/ai-sdk': (m) => m.outputGuard().wrapGenerate({
    doGenerate: answer(() => ({ content: [{ type: 'text', text: LOOP }], finishReason: 'stop' })),
  }),
  'llm-output-guard/agent': (m) => m.assertTrace(Array.from({ length: 6 }, () => ({
    text: 'Reading.', toolCalls: [{ name: 'read_file', arguments: { path: 'a' } }],
  }))),
  'llm-output-guard': (m) => m.assertOutput(LOOP),
};

(async () => {
  const throwers = [];
  const classes = [];
  for (const [format, load] of [['cjs', async (id) => require(id)], ['esm', (id) => import(id)]]) {
    for (const [id, call] of Object.entries(stubs)) {
      const mod = await load(id);
      const error = await Promise.resolve().then(() => call(mod)).then(() => null, (e) => e);
      throwers.push([format + ' ' + id, error]);
      if (mod.DegenerateOutputError) classes.push([format + ' ' + id, mod.DegenerateOutputError]);
    }
  }
  let failures = 0;
  for (const [from, error] of throwers) {
    const misses = classes.filter(([, C]) => !(error instanceof C)).map(([name]) => name);
    if (misses.length > 0) {
      failures += 1;
      console.log('  FAIL  ' + from + ' threw ' + (error ? error.name : 'nothing') +
        ', not instanceof ' + misses.join(', '));
    }
  }
  if (failures === 0) {
    console.log('  OK    ' + throwers.length + ' errors, each instanceof all ' + classes.length + ' exported classes');
  }
  process.exit(failures === 0 ? 0 : 1);
})();
`;

/**
 * Which compiler, and which resolutions on it.
 *
 * Two TypeScript majors, because the failing mode does not exist in both.
 * **TypeScript 7 removed `moduleResolution: "node"` outright** -- it errors
 * TS5108 rather than resolving badly -- so node10 can only be expressed on 5.x.
 * That bounds who was ever at risk from the `exports`-only gap: consumers on
 * TypeScript 5 and earlier, which is also the majority of tsconfigs in the wild
 * and the population that inherits `node` as the default under
 * `module: commonjs` rather than choosing it.
 *
 * 7.x is still exercised on the three modern modes, because "new consumers get
 * the newest compiler" is the other half of the question and the repo's own
 * typecheck runs on 5.x.
 */
const MATRIX = [
  {
    typescript: 'typescript@5',
    modes: [
      { moduleResolution: 'node', module: 'commonjs' },
      { moduleResolution: 'node16', module: 'node16' },
      { moduleResolution: 'nodenext', module: 'nodenext' },
      { moduleResolution: 'bundler', module: 'esnext' },
    ],
  },
  {
    typescript: 'typescript@7',
    modes: [
      { moduleResolution: 'node16', module: 'node16' },
      { moduleResolution: 'nodenext', module: 'nodenext' },
      { moduleResolution: 'bundler', module: 'esnext' },
    ],
  },
];

const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const workspace = mkdtempSync(join(tmpdir(), 'lug-resolution-'));
let failures = 0;

try {
  console.log('building and packing the local package...');
  run('npm', ['run', 'build'], root);
  run('npm', ['pack', '--pack-destination', workspace], root);
  const tarball = join(workspace, readdirSync(workspace).find((f) => f.endsWith('.tgz')));

  for (const { typescript, modes } of MATRIX) {
    const dir = join(workspace, typescript.replace(/[^a-z0-9]/gi, '-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'resolution-probe', private: true, version: '0.0.0' }, null, 2),
    );
    writeFileSync(join(dir, 'probe.ts'), PROBE_TS);

    run('npm', ['install', '--no-audit', '--no-fund', tarball, typescript], dir);
    const version = JSON.parse(
      run('node', ['-p', "JSON.stringify(require('typescript/package.json').version)"], dir),
    );
    console.log(`### typescript ${version}`);

    for (const { moduleResolution, module } of modes) {
      writeFileSync(
        join(dir, 'tsconfig.json'),
        JSON.stringify(
          {
            compilerOptions: {
              strict: true,
              target: 'ES2022',
              lib: ['ES2022'],
              module,
              moduleResolution,
              noEmit: true,
              skipLibCheck: true,
              types: [],
            },
            include: ['probe.ts'],
          },
          null,
          2,
        ),
      );

      try {
        run(join(dir, 'node_modules', '.bin', 'tsc'), ['-p', 'tsconfig.json'], dir);
        console.log(`  OK    moduleResolution=${moduleResolution}`);
      } catch (error) {
        failures += 1;
        const output = `${error.stdout ?? ''}${error.stderr ?? ''}`.trim();
        console.log(`  FAIL  moduleResolution=${moduleResolution}`);
        for (const line of output.split('\n').slice(0, 6)) console.log(`          ${line}`);
      }
    }
    console.log('');
  }

  console.log('### runtime: one DegenerateOutputError across both builds');
  const probeDir = join(workspace, MATRIX[0].typescript.replace(/[^a-z0-9]/gi, '-'));
  writeFileSync(join(probeDir, 'identity.cjs'), PROBE_RUNTIME);
  try {
    console.log(run('node', ['identity.cjs'], probeDir).trimEnd());
  } catch (error) {
    failures += 1;
    console.log(`${error.stdout ?? ''}${error.stderr ?? ''}`.trimEnd());
  }
  console.log('');
} finally {
  rmSync(workspace, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(
    `\n${failures} check(s) failed. A resolution mode that cannot see the types ` +
      'needs a `typesVersions` entry beside its `exports` entry; an `instanceof` ' +
      'failure means a build is carrying a DegenerateOutputError the others ' +
      'do not recognise.\n',
  );
  process.exit(1);
}
console.log('every entry point resolves under every supported mode, as one package.\n');
