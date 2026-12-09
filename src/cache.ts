/**
 * The reply cache: a folder of model replies, each filed under the digest of the request that got it.
 *
 * A simulation is deterministic until something changes, so a second run sends the same requests as the first up to the day your
 * change first matters. Those requests are answered from this folder at no cost, and only what follows is paid for. Change the
 * prompt and everything after its first use is fresh; change a rule on day 12 and days 1 to 11 are free.
 *
 * A cached reply is the same reply every time. To see how much the model varies on its own, run with the cache off.
 * The folder holds whatever the agent sent and received: keep it where you keep the runs.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from 'fennec-evals';

export interface ReplyCache {
  get(request: unknown): unknown | undefined;
  put(request: unknown, reply: unknown): void;
}

export function folderCache(dir: string): ReplyCache {
  const file = (request: unknown): string => { const d = digest(request); return join(dir, d.slice(0, 2), d + '.json'); };
  return {
    get(request) {
      const f = file(request);
      return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as { reply: unknown }).reply : undefined;
    },
    put(request, reply) {
      const f = file(request);
      mkdirSync(join(f, '..'), { recursive: true });
      writeFileSync(f, JSON.stringify({ reply }));
    },
  };
}

/** a cache that lives only as long as the process: for tests, and for two runs compared in one script */
export function memoryCache(): ReplyCache & { size(): number } {
  const m = new Map<string, string>();
  return { get: request => { const s = m.get(digest(request)); return s === undefined ? undefined : JSON.parse(s); }, put: (request, reply) => { m.set(digest(request), JSON.stringify(reply)); }, size: () => m.size };
}
