/**
 * Authenticated Server-Sent Events (SSE) fetch stream client.
 *
 * Security & Reliability:
 * - Sends auth bearer token via HTTP Authorization header (never in URL query string).
 * - Parses standard SSE `id:`, `event:`, `data:` frames and ignores keep-alive comments.
 * - Automatically reconnects with `Last-Event-ID` if the connection drops before a terminal event.
 */
import { getAuthToken } from './api';

export type SseConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'closed';

export interface ParsedSseEvent {
  id: number | null;
  event: string;
  data: Record<string, unknown>;
}

export interface StreamSseOptions {
  url: string;
  signal?: AbortSignal;
  terminalEvents?: string[];
  maxReconnects?: number;
  onEvent: (evt: ParsedSseEvent) => void;
  onConnectionStateChange?: (state: SseConnectionState) => void;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true },
    );
  });
}

function parseSseBlock(block: string): ParsedSseEvent | null {
  const lines = block.split(/\r?\n/);
  let id: number | null = null;
  let event = 'message';
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    const colonIdx = line.indexOf(':');
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'id') {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) id = parsed;
    } else if (field === 'event') {
      event = value || 'message';
    } else if (field === 'data') {
      dataLines.push(value);
    }
  }

  if (dataLines.length === 0) return null;

  const rawData = dataLines.join('\n');
  let parsedData: Record<string, unknown>;
  try {
    const json = JSON.parse(rawData) as unknown;
    parsedData =
      json && typeof json === 'object' && !Array.isArray(json)
        ? (json as Record<string, unknown>)
        : { value: json };
  } catch {
    parsedData = { raw: rawData };
  }

  return { id, event, data: parsedData };
}

export async function streamSseEndpoint(options: StreamSseOptions): Promise<void> {
  const terminalSet = new Set(options.terminalEvents || ['done', 'exit', 'cancelled', 'error']);
  const maxReconnects = options.maxReconnects ?? 4;

  let lastEventId = 0;
  let attempts = 0;
  let receivedTerminal = false;

  while (!receivedTerminal && !options.signal?.aborted) {
    options.onConnectionStateChange?.(attempts === 0 ? 'connecting' : 'reconnecting');

    const headers: Record<string, string> = {
      Accept: 'text/event-stream',
    };
    const token = getAuthToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    if (lastEventId > 0) {
      headers['Last-Event-ID'] = String(lastEventId);
    }

    try {
      const resp = await fetch(options.url, {
        method: 'GET',
        headers,
        credentials: 'include',
        signal: options.signal,
      });

      if (!resp.ok) {
        if (resp.status === 404 || resp.status === 401 || resp.status === 403) {
          const payload = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(payload.error || `Stream failed with status ${resp.status}`);
        }
        throw new Error(`Stream connection error (${resp.status})`);
      }

      if (!resp.body) {
        throw new Error('Browser does not support ReadableStream SSE responses.');
      }

      options.onConnectionStateChange?.('connected');
      attempts = 0;

      const reader = resp.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundaryIdx = buffer.indexOf('\n\n');
        while (boundaryIdx !== -1) {
          const rawBlock = buffer.slice(0, boundaryIdx);
          buffer = buffer.slice(boundaryIdx + 2);
          const parsed = parseSseBlock(rawBlock);
          if (parsed) {
            if (parsed.id !== null && parsed.id > lastEventId) {
              lastEventId = parsed.id;
            }
            options.onEvent(parsed);
            if (terminalSet.has(parsed.event)) {
              receivedTerminal = true;
            }
          }
          boundaryIdx = buffer.indexOf('\n\n');
        }
      }

      // Flush any trailing buffered block on stream end
      if (buffer.trim()) {
        const parsed = parseSseBlock(buffer.trim());
        if (parsed) {
          if (parsed.id !== null && parsed.id > lastEventId) {
            lastEventId = parsed.id;
          }
          options.onEvent(parsed);
          if (terminalSet.has(parsed.event)) {
            receivedTerminal = true;
          }
        }
      }

      // Server closed cleanly after terminal event
      if (receivedTerminal) {
        break;
      }

      // Server closed before terminal event (e.g. proxy timeout) — attempt recovery with Last-Event-ID
      attempts += 1;
      if (attempts > maxReconnects) {
        break;
      }
      await sleepWithAbort(Math.min(1000 * attempts, 4000), options.signal);
    } catch (err) {
      if (options.signal?.aborted) {
        break;
      }
      attempts += 1;
      if (attempts > maxReconnects) {
        options.onConnectionStateChange?.('closed');
        throw err;
      }
      await sleepWithAbort(Math.min(1000 * attempts, 4000), options.signal);
    }
  }

  options.onConnectionStateChange?.('closed');
}
