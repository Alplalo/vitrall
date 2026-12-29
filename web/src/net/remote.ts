// The server's event stream (GET /api/events, server-sent events): EventParser reads its text into events, and
// subscribeEvents follows it, connecting again whenever it ends, fails or is refused. No DOM here.
import { api } from "./api.ts";

/** An event of the stream: its kind (the 'event:' line, 'message' without one) and its data, parsed as JSON. */
export interface StreamEvent {
  kind: string;
  data: unknown;
}

/**
 * Reads the text of an event stream, in pieces split anywhere, into its events. Lines end with LF or CRLF; a line
 * starting with ':' is a comment; 'event: KIND' names the event's kind, and its 'data:' lines (joined by '\n') its
 * data; a blank line ends the event. One space after a field's colon is dropped. An event whose data is not JSON
 * (or that has no data) is skipped.
 */
export class EventParser {
  /** The text of the line not yet ended. */
  #pending = "";
  /** The event being read: its kind ('' before an 'event:' line) and its data lines. */
  #kind = "";
  #data: string[] = [];
  #comments = 0;

  /** The comment lines read so far (the server's first comment, then its pings). */
  get comments(): number {
    return this.#comments;
  }

  /** Read more of the stream; returns the events it completed, in order (none returned before). */
  push(text: string): StreamEvent[] {
    const events: StreamEvent[] = [];
    this.#pending += text;
    let start = 0;
    for (let end = this.#pending.indexOf("\n"); end >= 0; end = this.#pending.indexOf("\n", start)) {
      let line = this.#pending.slice(start, end);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      start = end + 1;
      const event = this.#line(line);
      if (event) events.push(event);
    }
    this.#pending = this.#pending.slice(start);
    return events;
  }

  /** Read one line, without its end; returns the event a blank line completes, if it has JSON data. */
  #line(line: string): StreamEvent | null {
    if (line === "") {
      const kind = this.#kind || "message";
      const data = this.#data;
      this.#kind = "";
      this.#data = [];
      if (!data.length) return null;
      try {
        return { kind, data: JSON.parse(data.join("\n")) };
      } catch {
        return null; // not JSON: skipped
      }
    }
    if (line.startsWith(":")) {
      this.#comments++;
      return null;
    }
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") this.#kind = value;
    else if (field === "data") this.#data.push(value);
    return null;
  }
}

/** How subscribeEvents connects and waits. */
export interface SubscribeOptions {
  /** Makes the request (api by default, which adds the page's token). */
  fetch?: (path: string, init?: RequestInit) => Promise<Response>;
  /** The waits, in ms, before connecting again: one after another, the last one repeated. */
  delays?: readonly number[];
  /** Resolves after ms milliseconds (a setTimeout by default). */
  wait?: (ms: number) => Promise<void>;
}

/** The waits before connecting again, by default: 1 s, 2 s, 5 s, 10 s, then 30 s. */
export const RECONNECT_DELAYS: readonly number[] = [1000, 2000, 5000, 10000, 30000];

/**
 * Follow the server's event stream: GET /api/events, then onEvent for each of its events, in order. When the stream
 * ends, fails or is refused, connect again after the next delay (the last one repeated); the delays start again
 * from the first once a stream has delivered its first comment. An error thrown by onEvent is logged
 * (console.error) and the stream goes on. Returns stop(), which aborts the request in progress and ends the
 * reconnections.
 */
export function subscribeEvents(onEvent: (event: StreamEvent) => void, options: SubscribeOptions = {}): () => void {
  const fetch = options.fetch ?? api;
  const delays = options.delays ?? RECONNECT_DELAYS;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const controller = new AbortController();
  let stopped = false;
  /** The delay to wait next: delays[attempt], or the last one. */
  let attempt = 0;

  /** Read one stream to its end, or until stopped; throws if it is refused or fails. */
  const follow = async (): Promise<void> => {
    const response = await fetch("/api/events", { signal: controller.signal });
    if (!response.ok || !response.body) throw new Error(`/api/events: ${response.status}`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parser = new EventParser();
    for (;;) {
      const { done, value } = await reader.read();
      if (done || stopped) return;
      const events = parser.push(decoder.decode(value, { stream: true }));
      if (parser.comments > 0) attempt = 0; // the stream answered: the delays start again from the first
      for (const event of events) {
        if (stopped) return;
        try {
          onEvent(event);
        } catch (e) {
          console.error(e);
        }
      }
    }
  };

  const run = async () => {
    while (!stopped) {
      try {
        await follow();
      } catch {
        // ended, failed or refused: connect again after the next delay
      }
      if (stopped) return;
      const ms = delays[Math.min(attempt, delays.length - 1)];
      attempt++;
      await wait(ms);
    }
  };
  run().catch((e) => console.error(e));

  return () => {
    stopped = true;
    controller.abort();
  };
}
