/**
 * Adapter for the `openai` SDK, and for anything speaking its protocol --
 * Groq, Together, OpenRouter, Fireworks, DeepInfra, vLLM, Ollama, or your own
 * gateway. If it works with an OpenAI-compatible `baseURL`, it works here.
 *
 * Structurally typed against the SDK rather than importing from it, so this
 * subpath adds no dependency, runtime or otherwise -- `openai` stays an
 * optional peer and the main entry point keeps having none. The shapes below
 * are the parts of the chat-completions contract this touches and nothing more.
 */
import type { StreamGuardOptions } from './stream.js';
import type { AdapterGuardOptions, DegenerateAction } from './internal/adapter-options.js';
import type { GuardedPath, Surface } from './internal/proxy-guard.js';
import type { EventReader } from './internal/event-stream-guard.js';
import { guardClient } from './internal/proxy-guard.js';
import { promptFromMessages, withSystem } from './internal/prompt-text.js';
import type { AgentTurn } from './agent-types.js';
import { asArray } from './internal/as-array.js';

export type { DegenerateAction };

/** The parts of an assistant message this reads. */
interface MessageLike {
  content?: string | null;
  tool_calls?: ToolCallLike[] | null;
  /**
   * The camelCase spelling. Mistral's own SDK emits this where the wire
   * protocol -- and every other OpenAI-compatible client -- emits
   * `tool_calls`. See {@link callsOf}.
   */
  toolCalls?: ToolCallLike[] | null;
  /** The pre-`tool_calls` spelling. Still returned by older gateways. */
  function_call?: { name?: string; arguments?: unknown } | null;
}

/**
 * One entry of `tool_calls`. `arguments` is a JSON **string**, not an object:
 * the model generated it token by token, which is exactly why it is worth
 * measuring.
 */
interface ToolCallLike {
  function?: { name?: string; arguments?: unknown } | null;
}

/** One choice of a non-streaming `chat.completions.create`. */
interface CompletionChoice {
  message?: MessageLike | null;
  finish_reason?: string | null;
}

/** One choice of a streamed chunk. */
interface ChunkChoice {
  delta?: MessageLike | null;
  finish_reason?: string | null;
}

interface CompletionLike {
  choices?: CompletionChoice[];
}

interface ChunkLike {
  choices?: ChunkChoice[];
}

/** One item of a Responses API `output` array. */
interface OutputItem {
  type?: string;
  /** Present on tool-call items. Read only by {@link toTurn}. */
  name?: string;
  /** Present on `message` items. */
  content?: Array<{ type?: string; text?: string }> | null;
  /**
   * Present on tool-call items, as a JSON string. Every tool kind in this API
   * spells it `arguments`, so reading the field rather than switching on
   * `type` keeps this working for tool types that do not exist yet.
   */
  arguments?: unknown;
}

/** A finished `responses.create` result. */
interface ResponseLike {
  output?: OutputItem[] | null;
  /** The SDK's convenience concatenation. Used only as a fallback. */
  output_text?: string | null;
  incomplete_details?: { reason?: string | null } | null;
}

/** One event of a streamed `responses.create`. */
interface ResponseEventLike {
  type?: string;
  /** Present on `response.output_text.delta`. */
  delta?: string;
  /** Present on `response.output_item.added`. */
  item?: OutputItem | null;
  /** Present on the terminal `response.completed` / `response.incomplete`. */
  response?: ResponseLike | null;
}

export interface OutputGuardOptions extends StreamGuardOptions, AdapterGuardOptions {}

/**
 * OpenAI reports `'length'` when the model hit `max_tokens`, which is already
 * one of the stop reasons `truncationScore` treats as authoritative. Passing it
 * straight through is the whole mapping.
 */
function finishReasonOf(choices: Array<{ finish_reason?: string | null }> | undefined) {
  return choices?.find((c) => c.finish_reason)?.finish_reason ?? undefined;
}

/**
 * Whether a Responses `output` item is the model calling a tool.
 *
 * Defined by what it is *not*, because the alternative does not scale: the
 * output union is 28 members and all but two of them are tool calls of some
 * kind -- file search, web search, computer use, code interpreter, MCP, shell,
 * apply-patch, and whatever ships next quarter. An allow-list of two is stable;
 * a deny-list of twenty-six is a maintenance promise that would be broken by
 * the first new tool type, and broken in the direction that fails healthy
 * responses.
 */
const isToolCallItem = (item: OutputItem | null | undefined): boolean =>
  item?.type != null && item.type !== 'message' && item.type !== 'reasoning';

/**
 * How to read each of the two APIs.
 *
 * `chat.completions` and `responses` disagree about where the text lives, what
 * a tool call looks like, and how a stop reason is spelled -- but the guarding
 * itself is identical either way, and lives in `internal/proxy-guard.ts`. These
 * are that difference and nothing else.
 */
const CHAT_COMPLETIONS: Surface = {
  text: (value) => ((value as CompletionLike).choices ?? []).map((c) => c.message?.content ?? '').join(''),

  hasToolCalls: (value) =>
    ((value as CompletionLike).choices ?? []).some((c) => hasCall(c.message)),

  finishReason: (value) => finishReasonOf((value as CompletionLike).choices),

  chunk: (value) => {
    const choices = (value as ChunkLike).choices ?? [];
    return {
      delta: choices[0]?.delta?.content ?? '',
      toolCall: choices.some((c) => hasCall(c.delta)),
      finishReason: finishReasonOf(choices),
    };
  },

  promptFrom: (request) =>
    promptFromMessages((request as { messages?: unknown } | undefined)?.messages) || undefined,

  toolArguments: (value) =>
    ((value as CompletionLike).choices ?? []).flatMap((choice) => [
      ...callsOf(choice.message).map((call) => call?.function?.arguments),
      // The legacy spelling carries one call rather than a list.
      ...(choice.message?.function_call ? [choice.message.function_call.arguments] : []),
    ]),
};

/**
 * Every tool call on a message, under either spelling of the list.
 *
 * `tool_calls` is the wire protocol and what Groq, Together, OpenRouter,
 * Fireworks, vLLM and Ollama's compatibility endpoint all send. Mistral's
 * generated SDK renames it to `toolCalls` on the way out.
 *
 * **That rename broke the guard silently and totally.** A tool-calling turn
 * carries no prose, so a message whose calls are not recognised reads as
 * `content: ''` -- and the empty string scores `EMPTY: 1`. Every tool call from
 * a Mistral client aborted, which is `tool-calls.ts`'s founding bug
 * reintroduced by a spelling.
 *
 * Reading both is safe rather than merely convenient: no response in the
 * OpenAI family carries both fields, so there is nothing to disambiguate and
 * no shape where the extra read changes an existing answer.
 */
const callsOf = (message: MessageLike | null | undefined): ToolCallLike[] => [
  ...asArray<ToolCallLike>(message?.tool_calls),
  ...asArray<ToolCallLike>(message?.toolCalls),
];

/** Tool calls on a chat message or a streamed delta, any spelling. */
const hasCall = (message: MessageLike | null | undefined): boolean =>
  callsOf(message).length > 0 || message?.function_call != null;

const RESPONSES: Surface = {
  /*
   * Walked from `output` rather than read off `output_text`, because
   * `output_text` is an SDK convenience rather than a field the API sends --
   * it is absent from a raw envelope, from a gateway that reimplements the
   * protocol, and from a hand-built test double. `output_text` stays as the
   * fallback for the reverse case, where a caller has the concatenation but
   * not the items.
   */
  text: (value) => {
    const response = value as ResponseLike;
    const items = response.output;
    if (!items) return response.output_text ?? '';
    return items
      .filter((item) => item.type === 'message')
      .flatMap((item) => item.content ?? [])
      .filter((part) => part.type === 'output_text')
      .map((part) => part.text ?? '')
      .join('');
  },

  hasToolCalls: (value) => ((value as ResponseLike).output ?? []).some(isToolCallItem),

  /*
   * Filtered by `isToolCallItem` rather than by looking for `arguments`, so
   * this stays consistent with what `hasToolCalls` counted as a tool call. An
   * item that is a tool call but carries no arguments contributes `undefined`,
   * which `argumentsToText` turns into the empty string and the check skips.
   */
  /*
   * This API splits the prompt in two: `instructions` is the system prompt and
   * `input` is the conversation, which may be a bare string rather than a list.
   */
  promptFrom: (request) => {
    const req = request as { instructions?: unknown; input?: unknown } | undefined;
    const input = typeof req?.input === 'string' ? req.input : promptFromMessages(req?.input);
    return withSystem(req?.instructions, input) || undefined;
  },

  toolArguments: (value) =>
    ((value as ResponseLike).output ?? []).filter(isToolCallItem).map((item) => item.arguments),

  /*
   * `incomplete_details.reason` is this API's `finish_reason`, and its
   * `'max_output_tokens'` is already in `truncationScore`'s set of length
   * stops -- so, as with chat, passing it through is the whole mapping. The
   * other value it takes is `'content_filter'`, which is deliberately not a
   * length stop: a filtered response is a different failure from a truncated
   * one and should not be reported as `TRUNCATED`.
   */
  finishReason: (value) => (value as ResponseLike).incomplete_details?.reason ?? undefined,

  chunk: (value) => {
    const event = value as ResponseEventLike;
    return {
      delta: event.type === 'response.output_text.delta' ? (event.delta ?? '') : '',
      toolCall: event.type === 'response.output_item.added' && isToolCallItem(event.item),
      // Carried on the terminal `response.completed` / `response.incomplete`.
      finishReason: event.response
        ? (event.response.incomplete_details?.reason ?? undefined)
        : undefined,
    };
  },
};

/**
 * Every method this adapter intercepts. Nothing else on the client is touched.
 *
 * `responses.create` is here because leaving it out was worse than not
 * supporting the API at all: `withOutputGuard(new OpenAI())` returned a client
 * that looked guarded, and a caller on OpenAI's current default surface got
 * silence. A guard you believe in and do not have is the failure this package
 * was written about.
 *
 * **`responses.stream()` is guarded too, and needed a different mechanism.**
 * It returns a `ResponseStream` -- an `EventStream`, readable six ways
 * (`for await`, `finalResponse()`, `done()`, `on()`, `once()`/`emitted()`,
 * `events()`) -- so replacing its iterator would have guarded one path and left
 * five reading an unchecked stream. That is why it shipped unguarded until
 * 1.12.0: half a guard on the SDK's current default streaming surface looks
 * like coverage and is not.
 *
 * All six are fed by one event pump, so a single listener sees every delta
 * however the caller reads, and `abort()` reaches the transport for all of
 * them. Throwing is the part that cannot be universal: `for await`,
 * `finalResponse()` and `done()` have an error channel, and a caller who only
 * attached `on()` callbacks has nowhere to receive a throw -- they get the
 * `onVerdict` report and a stream that stops. See
 * `internal/event-stream-guard.ts`.
 */
/**
 * How to read a `responses.stream()` event stream.
 *
 * The event names rather than the chunk shapes, because an `EventStream`
 * delivers each kind of event to its own listener -- so there is nothing to
 * discriminate at read time. `internal/event-stream-guard.ts` holds the
 * mechanism; this is the OpenAI half of it.
 */
const RESPONSES_EVENTS: EventReader = {
  delta: {
    event: 'response.output_text.delta',
    read: (payload) => (payload as { delta?: string }).delta ?? '',
  },
  /*
   * A tool call announces itself by the *item* being added, and `isToolCallItem`
   * decides what counts -- the same deny-nothing rule the non-streaming path
   * uses, so a tool type that ships next quarter does not read as prose.
   */
  toolCall: {
    events: ['response.output_item.added'],
    is: (payload) => isToolCallItem((payload as { item?: OutputItem }).item),
  },
  /*
   * `response.incomplete` carries the stop reason that matters:
   * `max_output_tokens` is already in `truncationScore`'s set of length stops.
   * `response.completed` carries none, and passing `undefined` is right -- a
   * completed response was not truncated.
   */
  terminal: {
    events: ['response.completed', 'response.incomplete'],
    finishReason: (payload) =>
      (payload as { response?: ResponseLike }).response?.incomplete_details?.reason ?? undefined,
  },
};

/*
 * **The `parse()` helpers are listed separately, because guarding `create` does
 * not reach them.** `chat.completions.parse` and `responses.parse` call
 * `this._client.chat.completions.create` -- the SDK's own reference to the
 * *unwrapped* client -- so until 1.13.0 a guarded client's `parse` returned a
 * loop as a healthy answer, on the method structured output is usually written
 * with. Each resolves to the same shape as its `create` plus a `parsed` field,
 * so the same surface reads it, and the inner `create` never passes through
 * the guard, so it is checked once. `beta.chat.completions.parse` is the v4
 * spelling; on a major without it the path resolves to `undefined`, as it would
 * unwrapped.
 */
const GUARDED: readonly GuardedPath[] = [
  { path: ['chat', 'completions', 'create'], surface: CHAT_COMPLETIONS },
  { path: ['chat', 'completions', 'parse'], surface: CHAT_COMPLETIONS },
  { path: ['beta', 'chat', 'completions', 'parse'], surface: CHAT_COMPLETIONS },
  { path: ['responses', 'create'], surface: RESPONSES },
  { path: ['responses', 'parse'], surface: RESPONSES },
  { path: ['responses', 'stream'], surface: RESPONSES, eventStream: RESPONSES_EVENTS },
];

/**
 * Wraps an OpenAI client so every chat completion is checked.
 *
 * ```ts
 * import OpenAI from 'openai';
 * import { withOutputGuard } from 'llm-output-guard/openai';
 * import { presets } from 'llm-output-guard';
 *
 * const client = withOutputGuard(new OpenAI(), {
 *   ...presets.chat,
 *   onDegenerate: 'throw',
 * });
 * ```
 *
 * Both APIs are covered by that one call -- `chat.completions.create` and
 * `responses.create` -- and both of their shapes. On a non-streaming request
 * the tokens are already bought by the time anything can run, so all the guard
 * can do is stop a bad answer being used as a good one. On a stream it cancels
 * the request mid-generation, which is where it pays.
 *
 * A turn where the model calls a tool is not judged as prose: its text, if it
 * has any, is treated as a preamble rather than the answer. Without that, every
 * tool-calling turn fails on `EMPTY` -- see `internal/tool-calls.ts`.
 *
 * Everything else on the client is passed through untouched, including
 * `create`'s own return type -- so `.withResponse()` and friends still work.
 * Only the resolved value is inspected. See {@link GUARDED} for the one method
 * that is deliberately left unguarded, and why.
 */
export function withOutputGuard<T extends object>(client: T, options: OutputGuardOptions = {}): T {
  return guardClient(client, GUARDED, options);
}

/**
 * One response as an {@link AgentTurn}, for `llm-output-guard/agent`.
 *
 * Both APIs are accepted -- a `chat.completions` completion and a `responses`
 * result -- discriminated on `choices`, which only the former has.
 *
 * ## Why this exists rather than a line of user code
 *
 * Building the turn by hand is four lines, and one of them is
 * `call.function.arguments`. Reach into the wrong field and every turn
 * fingerprints differently, so `AGENT_LOOP` scores 0.000 for the life of the
 * process and reports a guard that never ran. That is the same shape of bug as
 * the `.catch()` hole fixed in 1.8.0: not a wrong answer, an absent one, and
 * invisible precisely because nothing fails.
 *
 * ## Only the first choice, unlike the guard beside it
 *
 * `withOutputGuard` joins every choice, because it is asking whether the
 * *response* degenerated. A turn is a different question: `n > 1` asks for
 * alternatives to one question and an agent feeds exactly one of them back into
 * the conversation. Concatenating them would fingerprint a turn that never
 * happened -- and fingerprint it unstably, since which alternatives arrive
 * varies per call. Same reasoning as `./google` reading only the first
 * candidate.
 */
export function toTurn(response: unknown): AgentTurn {
  if (response == null || typeof response !== 'object') return {};

  const choices = (response as CompletionLike).choices;
  if (Array.isArray(choices)) {
    const message = choices[0]?.message;
    return {
      text: message?.content ?? '',
      toolCalls: [
        ...callsOf(message).map((call) => ({
          name: call?.function?.name,
          arguments: call?.function?.arguments,
        })),
        ...(message?.function_call
          ? [{ name: message.function_call.name, arguments: message.function_call.arguments }]
          : []),
      ],
    };
  }

  const output = asArray<OutputItem>((response as ResponseLike).output);
  return {
    text: RESPONSES.text({ ...(response as ResponseLike), output: output.length ? output : null }),
    toolCalls: output
      .filter(isToolCallItem)
      .map((item) => ({ name: item.name, arguments: item.arguments })),
  };
}
