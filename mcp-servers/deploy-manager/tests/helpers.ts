// SPDX-License-Identifier: MIT

import { setHttpFetch } from "../src/lib/http.js";

export interface RecordedCall {
  url: string;
  method: string;
  headers: Headers;
  bodyRaw: string | undefined;
  bodyParsed: any;
}

export type MockReply =
  | Response
  | { status: number; json?: unknown; text?: string }
  | Error
  | ((call: RecordedCall) => MockReply | Promise<MockReply>);

export type Responder = MockReply[] | ((call: RecordedCall, index: number) => MockReply | Promise<MockReply>);

export function jsonReply(body: unknown, status = 200): MockReply {
  return { status, json: body };
}

export function mockBrokerFetch(responder: Responder) {
  const calls: RecordedCall[] = [];
  let queueIndex = 0;
  const queue = Array.isArray(responder) ? [...responder] : null;

  setHttpFetch(async (url, init) => {
    const bodyRaw = typeof init?.body === "string" ? init.body : undefined;
    const call: RecordedCall = {
      url,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      bodyRaw,
      bodyParsed: bodyRaw ? JSON.parse(bodyRaw) : undefined,
    };
    const index = calls.length;
    calls.push(call);

    let reply: MockReply;
    if (typeof responder === "function") {
      reply = await responder(call, index);
    } else if (queue && queue.length > 0) {
      const next = queue.shift()!;
      reply = typeof next === "function" ? await next(call) : next;
    } else {
      throw new Error(`Unexpected extra HTTP call #${index + 1} to ${url}`);
    }

    if (reply instanceof Error) throw reply;
    if (reply instanceof Response) return reply;
    const headers = new Headers({ "Content-Type": "application/json" });
    const text = reply.text !== undefined ? reply.text : JSON.stringify(reply.json ?? {});
    return new Response(text, { status: reply.status, headers });
  });

  return calls;
}

export function parseBody(result: { content: Array<{ text: string }>; isError?: boolean }): any {
  return JSON.parse(result.content[0].text);
}
