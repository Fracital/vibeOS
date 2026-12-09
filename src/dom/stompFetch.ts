// fetch () semantics over a Stomp transport (powerMouse docs/vibeos.md, "transport.request"):
// browser.ts stompFetch () runs it on the page's controller. The transport answers with the
// origin's status, headers and streamed body, but its worker drops an AbortSignal, so the
// signal is applied here: it rejects a request still waiting for the transport or its answer,
// cancels an answer that arrives after the abort, and errors a body being read, as fetch ()
// does (an aborted body never ends as if it were complete).
import type { StompControllerInstance } from './types';

export type StompTransport = StompControllerInstance['transport'];
export interface StompFetchInit {
	method?: string;
	headers?: Record<string, string>;
	body?: BodyInit | null;
	signal?: AbortSignal;
}

// WORK, or its rejection with the abort reason once SIGNAL aborts; a value that arrives after
// the abort goes to DROP. The listener is removed once WORK settles.
const whileOpen = <T>(work: Promise<T>, signal: AbortSignal | undefined, drop?: (value: T) => void): Promise<T> => {
	if (!signal) return work;
	// an abort event fires once: a signal that already aborted rejects now
	if (signal.aborted) {
		work.then((value) => drop?.(value), () => {});
		return Promise.reject(signal.reason);
	}
	return new Promise<T>((resolve, reject) => {
		const abort = (): void => reject(signal.reason);
		signal.addEventListener('abort', abort, { once: true });
		work.then(
			(value) => {
				signal.removeEventListener('abort', abort);
				if (signal.aborted) drop?.(value);
				else resolve(value);
			},
			(error: unknown) => {
				signal.removeEventListener('abort', abort);
				reject(error);
			}
		);
	});
};

const discard = (body: ReadableStream<Uint8Array> | null, reason?: unknown): void => {
	if (body) void body.cancel(reason).catch(() => {});
};

// SOURCE until SIGNAL aborts, then an error with the abort reason; the source is cancelled
// and the listener goes when the body ends, errors, is cancelled or is aborted
const abortable = (source: ReadableStream<Uint8Array>, signal: AbortSignal): ReadableStream<Uint8Array> => {
	const reader = source.getReader();
	let sink: ReadableStreamDefaultController<Uint8Array> | null = null;
	let open = true;
	const finish = (): void => {
		open = false;
		signal.removeEventListener('abort', abort);
	};
	const abort = (): void => {
		if (!open) return;
		finish();
		sink?.error(signal.reason);
		void reader.cancel(signal.reason).catch(() => {});
	};
	return new ReadableStream<Uint8Array>({
		start(controller) {
			sink = controller;
			signal.addEventListener('abort', abort, { once: true });
		},
		async pull(controller) {
			let part: ReadableStreamReadResult<Uint8Array>;
			try {
				part = await reader.read();
			} catch (error) {
				if (open) {
					finish();
					controller.error(error);
				}
				return;
			}
			if (!open) return;
			if (part.done) {
				finish();
				controller.close();
			} else controller.enqueue(part.value);
		},
		cancel(reason) {
			finish();
			return reader.cancel(reason);
		},
	});
};

const pendingInit = new WeakMap<StompTransport, Promise<void>>();

const ensureTransportReady = (link: StompTransport): Promise<void> => {
	if (link.ready || typeof link.init !== 'function') return Promise.resolve();
	let promise = pendingInit.get(link);
	if (!promise) {
		promise = Promise.resolve(link.init()).finally(() => {
			if (pendingInit.get(link) === promise) pendingInit.delete(link);
		});
		pendingInit.set(link, promise);
	}
	return promise;
};

export async function transportFetch(transport: () => Promise<StompTransport>, url: string, init: StompFetchInit = {}): Promise<Response> {
	const signal = init.signal;
	signal?.throwIfAborted();
	const link = await whileOpen(transport(), signal);
	// When Stomp falls back to hosting the transport in the page instead of its worker,
	// controller.transport is the raw transport wrapper whose init() has not run yet.
	if (!link.ready && typeof link.init === 'function') {
		await whileOpen(ensureTransportReady(link), signal);
	}
	const answer = await whileOpen(
		link.request(new URL(url), (init.method ?? 'GET').toUpperCase(), init.body ?? null, Object.entries(init.headers ?? {}), undefined),
		signal,
		(late) => discard(late.body, signal?.reason)
	);
	// an abort between the answer and this line (a microtask apart)
	if (signal?.aborted) {
		discard(answer.body, signal.reason);
		throw signal.reason;
	}
	// fetch () hands no 1xx answer to script (103 Early Hints are skipped, 101 is a network
	// error), and new Response () throws a RangeError for one
	if (answer.status < 200 || answer.status > 599) {
		discard(answer.body);
		throw new TypeError(`stompFetch: ${url} answered ${answer.status}, which fetch () never returns`);
	}
	const nullBody = answer.status === 204 || answer.status === 205 || answer.status === 304;
	if (nullBody) discard(answer.body);
	const body = nullBody || !answer.body ? null : signal ? abortable(answer.body, signal) : answer.body;
	return new Response(body, { status: answer.status, statusText: answer.statusText, headers: answer.headers });
}
