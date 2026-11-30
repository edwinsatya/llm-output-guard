import { describe, it, expect } from 'vitest';
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { withOutputGuard as guardOpenAI } from '../src/openai.js';
import { withOutputGuard as guardAnthropic } from '../src/anthropic.js';
import { DegenerateOutputError } from '../src/check.js';
import { presets } from '../src/presets.js';
import type { Verdict } from '../src/types.js';

/**
 * The SDK helpers that do not go through the guarded `create`.
 *
 * OpenAI's `parse()` calls `this._client.chat.completions.create`, and
 * Anthropic's calls `this.create` on the unwrapped resource, so wrapping
 * `create` alone never reached either. Each of these returned a loop as a
 * healthy answer before 1.13.0 -- on `parse`, which is the method structured
 * output is usually written with. Driven through the real SDKs, because the
 * bypass lives in the SDK's own wiring and a stub would not have it.
 */

const LOOPING =
  'Your strongest area is TypeScript. ' + 'You should add tests to this repo. '.repeat(60);
const HEALTHY_JSON = JSON.stringify({
  score: 8,
  notes: 'Clear structure, with tests covering the parser and the retry path.',
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

/** One canned answer for both OpenAI APIs, counting the requests that crossed. */
function openaiWith(text: string) {
  const state = { requests: 0 };
  const fetchImpl = async (url: string | URL | Request): Promise<Response> => {
    state.requests += 1;
    if (String(url).includes('/responses')) {
      return json({
        id: 'resp_test',
        object: 'response',
        created_at: 0,
        status: 'completed',
        model: 'mock',
        output: [
          {
            type: 'message',
            id: 'msg_test',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text, annotations: [] }],
          },
        ],
      });
    }
    return json({
      id: 'chatcmpl_test',
      object: 'chat.completion',
      created: 0,
      model: 'mock',
      choices: [
        { index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text, refusal: null } },
      ],
    });
  };
  const client = new OpenAI({ apiKey: 'test', fetch: fetchImpl as never, maxRetries: 0 });
  return { state, client };
}

function anthropicWith(text: string) {
  const state = { requests: 0 };
  const fetchImpl = async (): Promise<Response> => {
    state.requests += 1;
    return json({
      id: 'msg_test',
      type: 'message',
      role: 'assistant',
      model: 'mock',
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  };
  const client = new Anthropic({ apiKey: 'test', fetch: fetchImpl as never, maxRetries: 0 });
  return { state, client };
}

const chatBody = { model: 'mock', messages: [{ role: 'user' as const, content: 'hi' }] };
const messageBody = {
  model: 'mock',
  max_tokens: 1024,
  messages: [{ role: 'user' as const, content: 'hi' }],
};

const rejection = (promise: PromiseLike<unknown>) =>
  Promise.resolve(promise).then(
    () => null,
    (e: unknown) => e,
  );

describe('the parse() helpers are guarded', () => {
  const degenerate: Array<[string, () => PromiseLike<unknown>]> = [
    ['openai chat.completions.parse', () => guardOpenAI(openaiWith(LOOPING).client, presets.chat).chat.completions.parse(chatBody)],
    ['openai responses.parse', () => guardOpenAI(openaiWith(LOOPING).client, presets.chat).responses.parse({ model: 'mock', input: 'hi' })],
    ['anthropic messages.parse', () => guardAnthropic(anthropicWith(LOOPING).client, presets.chat).messages.parse(messageBody)],
    ['anthropic beta.messages.create', () => guardAnthropic(anthropicWith(LOOPING).client, presets.chat).beta.messages.create(messageBody)],
    ['anthropic beta.messages.parse', () => guardAnthropic(anthropicWith(LOOPING).client, presets.chat).beta.messages.parse(messageBody)],
  ];

  it.each(degenerate)('%s throws on a loop', async (_name, call) => {
    const error = await rejection(call());
    expect(error).toBeInstanceOf(DegenerateOutputError);
    expect((error as DegenerateOutputError).verdict.reasons.map((r) => r.code)).toContain('TAIL_LOOP');
  });

  it('openai parse still returns the parsed payload on a healthy answer', async () => {
    const { client } = openaiWith(HEALTHY_JSON);
    const completion = await guardOpenAI(client, presets.strictJson).chat.completions.parse({
      ...chatBody,
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'review',
          strict: true,
          schema: {
            type: 'object',
            properties: { score: { type: 'number' }, notes: { type: 'string' } },
            required: ['score', 'notes'],
            additionalProperties: false,
          },
        },
      },
    });
    expect(completion.choices[0].message.parsed).toEqual(JSON.parse(HEALTHY_JSON));
  });

  it('keeps .withResponse() working on parse', async () => {
    const { client } = openaiWith(HEALTHY_JSON);
    const { data, response } = await guardOpenAI(client, presets.strictJson)
      .chat.completions.parse(chatBody)
      .withResponse();
    expect(response.status).toBe(200);
    expect(data.choices[0].message.content).toBe(HEALTHY_JSON);
  });

  /*
   * The bypass was the inner `create` running on the unwrapped client. That is
   * also what keeps this from double counting now: the guard sees the `parse`
   * call and nothing beneath it, so one request is one verdict.
   */
  it('checks each call exactly once', async () => {
    const verdicts: Verdict[] = [];
    const onVerdict = (v: Verdict) => void verdicts.push(v);

    const openai = openaiWith(HEALTHY_JSON);
    await guardOpenAI(openai.client, { ...presets.strictJson, onVerdict }).chat.completions.parse(chatBody);
    await guardOpenAI(openai.client, { ...presets.strictJson, onVerdict }).responses.parse({ model: 'mock', input: 'hi' });

    const anthropic = anthropicWith(HEALTHY_JSON);
    await guardAnthropic(anthropic.client, { ...presets.strictJson, onVerdict }).messages.parse(messageBody);
    await guardAnthropic(anthropic.client, { ...presets.strictJson, onVerdict }).beta.messages.parse(messageBody);

    expect(openai.state.requests + anthropic.state.requests).toBe(4);
    expect(verdicts).toHaveLength(4);
    expect(verdicts.every((v) => v.ok)).toBe(true);
  });

  it('leaves the rest of beta untouched', () => {
    const raw = anthropicWith(HEALTHY_JSON).client;
    const client = guardAnthropic(raw, presets.chat);
    expect(typeof client.beta.messages.countTokens).toBe('function');
    expect(client.beta.messages.batches).toBeDefined();
    expect(typeof client.beta.models.list).toBe('function');
  });
});
