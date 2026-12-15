/**
 * Server-Sent Events (SSE) Stream Hub for real-time AI execution and live terminal output.
 *
 * Capabilities:
 * - Event history buffering per streamId (supports reconnect recovery via Last-Event-ID).
 * - Clean subscriber management and periodic keep-alive heartbeats.
 * - Real AbortController cancellation for active AI runs.
 * - Channel metadata inspection for project-ownership checks and abandoned stream cleanup.
 */
import type { Response } from 'express';

export interface SseEventEnvelope {
  id: number;
  event: string;
  data: Record<string, unknown>;
  timestamp: string;
}

interface StreamChannel {
  streamId: string;
  nextId: number;
  events: SseEventEnvelope[];
  subscribers: Set<Response>;
  closed: boolean;
  createdAt: number;
  lastActivityAt: number;
  closedAt: number | null;
  abortController?: AbortController;
  metadata?: Record<string, unknown>;
}

const MAX_BUFFERED_EVENTS = 600;
const CHANNEL_RETENTION_MS = 10 * 60 * 1000;
const ABANDONED_CHANNEL_MAX_IDLE_MS = 30 * 60 * 1000;

const channels = new Map<string, StreamChannel>();

function pruneExpiredChannels(): void {
  const cutoff = Date.now() - CHANNEL_RETENTION_MS;
  for (const [key, ch] of channels.entries()) {
    if (ch.closed && ch.subscribers.size === 0 && (ch.closedAt ?? ch.createdAt) < cutoff) {
      channels.delete(key);
    }
  }
}

export function cleanupAbandonedStreamChannels(maxIdleMs = ABANDONED_CHANNEL_MAX_IDLE_MS): number {
  pruneExpiredChannels();
  const cutoff = Date.now() - maxIdleMs;
  let cleaned = 0;
  for (const [key, ch] of channels.entries()) {
    if (!ch.closed && ch.subscribers.size === 0 && ch.lastActivityAt < cutoff) {
      try {
        if (ch.abortController && !ch.abortController.signal.aborted) {
          ch.abortController.abort();
        }
      } catch {
        // ignore
      }
      ch.closed = true;
      ch.closedAt = Date.now();
      channels.delete(key);
      cleaned += 1;
    }
  }
  return cleaned;
}

function formatSseFrame(envelope: SseEventEnvelope): string {
  return `id: ${envelope.id}\nevent: ${envelope.event}\ndata: ${JSON.stringify(envelope.data)}\n\n`;
}

export function createStreamChannel(
  streamId: string,
  opts?: { abortController?: AbortController; metadata?: Record<string, unknown> },
): StreamChannel {
  pruneExpiredChannels();
  const existing = channels.get(streamId);
  if (existing) {
    existing.lastActivityAt = Date.now();
    if (opts?.abortController) existing.abortController = opts.abortController;
    if (opts?.metadata) existing.metadata = { ...(existing.metadata || {}), ...opts.metadata };
    return existing;
  }

  const now = Date.now();
  const ch: StreamChannel = {
    streamId,
    nextId: 1,
    events: [],
    subscribers: new Set<Response>(),
    closed: false,
    createdAt: now,
    lastActivityAt: now,
    closedAt: null,
    abortController: opts?.abortController,
    metadata: opts?.metadata,
  };
  channels.set(streamId, ch);
  return ch;
}

export function hasStreamChannel(streamId: string): boolean {
  return channels.has(streamId);
}

export function getStreamChannelMetadata(streamId: string): Record<string, unknown> | null {
  const ch = channels.get(streamId);
  if (!ch || !ch.metadata) return null;
  return { ...ch.metadata };
}

export function getStreamEvents(streamId: string, afterEventId = 0): SseEventEnvelope[] {
  const ch = channels.get(streamId);
  if (!ch) return [];
  return ch.events.filter((e) => e.id > afterEventId);
}

export function emitStreamEvent(
  streamId: string,
  event: string,
  data: Record<string, unknown>,
): SseEventEnvelope {
  const ch = channels.get(streamId) || createStreamChannel(streamId);
  ch.lastActivityAt = Date.now();
  const envelope: SseEventEnvelope = {
    id: ch.nextId++,
    event,
    data,
    timestamp: new Date().toISOString(),
  };

  ch.events.push(envelope);
  if (ch.events.length > MAX_BUFFERED_EVENTS) {
    ch.events.splice(0, ch.events.length - MAX_BUFFERED_EVENTS);
  }

  const frame = formatSseFrame(envelope);
  for (const res of Array.from(ch.subscribers)) {
    try {
      if (!res.writableEnded) {
        res.write(frame);
      } else {
        ch.subscribers.delete(res);
      }
    } catch {
      ch.subscribers.delete(res);
    }
  }

  return envelope;
}

export function closeStreamChannel(streamId: string): void {
  const ch = channels.get(streamId);
  if (!ch) return;
  ch.closed = true;
  ch.closedAt = Date.now();
  ch.lastActivityAt = ch.closedAt;
  for (const res of Array.from(ch.subscribers)) {
    try {
      if (!res.writableEnded) {
        res.end();
      }
    } catch {
      // ignore close error
    }
  }
  ch.subscribers.clear();
}

export function cancelStreamRun(streamId: string): boolean {
  const ch = channels.get(streamId);
  if (!ch || !ch.abortController || ch.closed) return false;
  if (!ch.abortController.signal.aborted) {
    ch.abortController.abort();
    return true;
  }
  return false;
}

export function attachSseResponse(
  streamId: string,
  res: Response,
  lastEventId = 0,
): boolean {
  const ch = channels.get(streamId);
  if (!ch) return false;

  ch.lastActivityAt = Date.now();
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  // Suggest client retry interval for automatic reconnection
  res.write('retry: 2000\n\n');

  // Replay all events after Last-Event-ID for seamless connection recovery
  for (const evt of ch.events) {
    if (evt.id > lastEventId) {
      res.write(formatSseFrame(evt));
    }
  }

  if (ch.closed) {
    res.end();
    return true;
  }

  ch.subscribers.add(res);

  const heartbeat = setInterval(() => {
    if (res.writableEnded || ch.closed) {
      clearInterval(heartbeat);
      ch.subscribers.delete(res);
      return;
    }
    try {
      res.write(': heartbeat\n\n');
    } catch {
      clearInterval(heartbeat);
      ch.subscribers.delete(res);
    }
  }, 15000);

  res.on('close', () => {
    clearInterval(heartbeat);
    ch.subscribers.delete(res);
  });

  return true;
}

export function resetStreamHubForTests(): void {
  for (const ch of channels.values()) {
    for (const res of ch.subscribers) {
      try {
        if (!res.writableEnded) res.end();
      } catch {
        // ignore
      }
    }
  }
  channels.clear();
}
