import type { MergeDecision } from '../types';

const KEY_PREFIX = 'seance_merge_decisions_v1:';

export interface DecisionBackend {
  get(docId: string): Promise<MergeDecision[]>;
  set(docId: string, rows: MergeDecision[]): Promise<void>;
  clear(docId: string): Promise<void>;
}

export function createChromeDecisionBackend(): DecisionBackend {
  const memory = new Map<string, MergeDecision[]>();
  return {
    async get(docId: string): Promise<MergeDecision[]> {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          const key = `${KEY_PREFIX}${docId}`;
          const res = await chrome.storage.local.get(key);
          const v = res[key];
          if (Array.isArray(v)) return v as MergeDecision[];
          return [];
        }
      } catch {
        // fallback to memory
      }
      return [...(memory.get(docId) ?? [])];
    },
    async set(docId: string, rows: MergeDecision[]): Promise<void> {
      memory.set(docId, [...rows]);
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          await chrome.storage.local.set({ [`${KEY_PREFIX}${docId}`]: rows });
        }
      } catch {
        // fallback updated
      }
    },
    async clear(docId: string): Promise<void> {
      memory.delete(docId);
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
          await chrome.storage.local.remove(`${KEY_PREFIX}${docId}`);
        }
      } catch {
        // fallback updated
      }
    }
  };
}

export interface DecisionStoreHandle {
  getDecisions(docId: string): Promise<MergeDecision[]>;
  saveDecision(decision: MergeDecision): Promise<MergeDecision[]>;
  clearDecisions(docId: string): Promise<void>;
}

function normPair(a: string, b: string): string {
  return a <= b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

/**
 * Persists user Confirm / Split merge decisions keyed by PDF SHA-256 hash (R7.7).
 */
export function createDecisionStore(backend: DecisionBackend = createChromeDecisionBackend()): DecisionStoreHandle {
  return {
    getDecisions(docId: string): Promise<MergeDecision[]> {
      return backend.get(docId);
    },
    async saveDecision(decision: MergeDecision): Promise<MergeDecision[]> {
      const existing = await backend.get(decision.docId);
      const targetKey = normPair(decision.aMentionKey, decision.bMentionKey);
      const filtered = existing.filter((d) => normPair(d.aMentionKey, d.bMentionKey) !== targetKey);
      const next = [...filtered, decision];
      await backend.set(decision.docId, next);
      return next;
    },
    clearDecisions(docId: string): Promise<void> {
      return backend.clear(docId);
    }
  };
}
