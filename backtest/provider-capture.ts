import { investigate, provider, type Seed } from '../live-evidence.ts';
import { blockOptions, projectBlock } from '../cutoff.ts';
import { at, validReference } from '../evidence.ts';
import { validateConfig, type WatchConfig } from '../watch-config.ts';

export type Capture = {
  config: WatchConfig;
  provenance: 'historical' | 'synthetic';
  seed: Seed;
  responses: Record<string, { status?: number; body?: unknown }>;
};

export function requestKey(url: string, init?: RequestInit) {
  if (init?.method !== 'POST') return url;
  const { method, params } = JSON.parse(String(init.body));
  return JSON.stringify([method, ...params]);
}

export function replayCapture(capture: Capture) {
  const { config, provenance, seed, responses } = capture;
  if ((provenance !== 'historical' && provenance !== 'synthetic') || seed?.kind !== 'remove' ||
      !validReference({ signature: seed.tx_hash, slot: seed.block_number, blockTime: at(seed.block_timestamp) }) ||
      !responses || typeof responses !== 'object' || Array.isArray(responses)) {
    throw new Error('Invalid backtest capture.');
  }
  validateConfig(config);
  const api = provider(async (url, init) => {
    const key = requestKey(url, init);
    const saved = Object.hasOwn(responses, key) ? responses[key] : undefined;
    return Response.json(saved?.body ?? null, { status: saved?.status ?? (saved ? 200 : 404) });
  }, 'offline', config);
  // The capture keeps all writable touches and missing-metadata indexes,
  // omitting unrelated accounts from large finalized blocks.
  api.block = async (slot, vaults) => {
    const result = await api.rpc('getBlock', [slot, blockOptions]);
    return Object.hasOwn(result, 'transactions') ? projectBlock(result, vaults) : result;
  };
  return investigate(api, seed, provenance, config);
}
