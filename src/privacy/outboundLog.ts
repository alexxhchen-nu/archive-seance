import type { CloudPayload, PayloadKind } from './payload';
import type { RedactionRuleId } from './redact';

/**
 * Persisted outbound metadata entry (R5.5, design 6.3).
 * Intentionally excludes payload text so approved cloud payloads are never written to disk (R5.8).
 */
export interface OutboundLogEntry {
  id: string;
  at: string;
  kind: PayloadKind;
  bytes: number;
  snippetCount: number;
  sha256: string;
  route: 'cloud';
  redactionCounts: Record<RedactionRuleId, number>;
  pseudonymReplacements: number;
}

export interface OutboundLogStorage {
  load(): Promise<OutboundLogEntry[]>;
  save(entries: OutboundLogEntry[]): Promise<void>;
}

export interface OutboundLogHandle {
  /** Records metadata to storage and keeps the approved payload text strictly in memory (R5.5, R5.8). */
  record(payload: CloudPayload): Promise<OutboundLogEntry>;
  list(): Promise<OutboundLogEntry[]>;
  /** Returns the last user-approved cloud payload from memory (null if none or cleared). */
  getLastApprovedPayload(): CloudPayload | null;
  /** Clears both persisted log metadata and the in-memory last approved payload (R5.5, R5.8). */
  clear(): Promise<void>;
}

export interface OutboundLogOptions {
  storage?: OutboundLogStorage;
  now?: () => Date;
  newId?: () => string;
}

function createMemoryStorage(): OutboundLogStorage {
  let rows: OutboundLogEntry[] = [];
  return {
    async load(): Promise<OutboundLogEntry[]> {
      return [...rows];
    },
    async save(entries: OutboundLogEntry[]): Promise<void> {
      rows = [...entries];
    }
  };
}

/**
 * Local outbound log (R5.5, R5.8).
 * Metadata is stored via injected storage (never payload text); last approved payload stays in memory only.
 */
export function createOutboundLog(options: OutboundLogOptions = {}): OutboundLogHandle {
  const storage = options.storage ?? createMemoryStorage();
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? (() => crypto.randomUUID());

  let lastApprovedPayload: CloudPayload | null = null;

  return {
    async record(payload: CloudPayload): Promise<OutboundLogEntry> {
      const entry: OutboundLogEntry = {
        id: newId(),
        at: now().toISOString(),
        kind: payload.kind,
        bytes: payload.bytes,
        snippetCount: payload.snippetCount,
        sha256: payload.sha256,
        route: 'cloud',
        redactionCounts: { ...payload.redactionCounts },
        pseudonymReplacements: payload.pseudonymReplacements
      };
      const existing = await storage.load();
      await storage.save([entry, ...existing]);
      lastApprovedPayload = { ...payload, redactionCounts: { ...payload.redactionCounts } };
      return entry;
    },

    async list(): Promise<OutboundLogEntry[]> {
      return storage.load();
    },

    getLastApprovedPayload(): CloudPayload | null {
      return lastApprovedPayload;
    },

    async clear(): Promise<void> {
      lastApprovedPayload = null;
      await storage.save([]);
    }
  };
}
