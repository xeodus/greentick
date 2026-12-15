import { readFileSync } from 'node:fs';

const adapters = {
  pumpswap: { program: 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA', poolIndex: 0 },
  'meteora-damm-v2': { program: 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG', poolIndex: 1 },
};
type Adapter = keyof typeof adapters;
export type WatchPool = { address: string; name: string; owner: string; quoteVault: string; tokenVault: string; adapter: Adapter };
export type WatchConfig = { version: 1; name: string; mint: string; tokenDecimals: number; pools: WatchPool[] };

const address = (value: unknown): value is string => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
const label = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 80 && !/[\x00-\x1f]/.test(value);

export function loadConfig(path: string | URL): WatchConfig {
  return validateConfig(JSON.parse(readFileSync(path, 'utf8')));
}

export function validateConfig(config: WatchConfig): WatchConfig {
  if (config?.version !== 1 || !label(config.name) || !address(config.mint) ||
      !Number.isInteger(config.tokenDecimals) || config.tokenDecimals < 0 || config.tokenDecimals > 19 ||
      !Array.isArray(config.pools) || config.pools.length < 1 || config.pools.length > 4 ||
      config.pools[0]?.adapter !== 'pumpswap') {
    throw new Error('Invalid watchlist. The first pool must be the PumpSwap withdrawal trigger.');
  }
  const seen = new Set([config.mint]);
  for (const pool of config.pools) {
    if (!pool || !Object.hasOwn(adapters, pool.adapter) || !label(pool.name) || !address(pool.owner) ||
        (pool.adapter === 'pumpswap' && pool.owner !== pool.address)) {
      throw new Error('Invalid pool adapter, owner or name.');
    }
    for (const identity of [pool.address, pool.quoteVault, pool.tokenVault]) {
      if (!address(identity) || seen.has(identity)) throw new Error('Pool, mint and vault identities must be valid and unique.');
      seen.add(identity);
    }
  }
  return config;
}

export const irene = loadConfig(new URL('./config/irene.json', import.meta.url));
export function identities(config: WatchConfig) {
  return config.pools.map(({adapter, ...pool}) => ({ ...pool, ...adapters[adapter], mint: config.mint, tokenDecimals: config.tokenDecimals }));
}
export function watchlistOf(config: WatchConfig) {
  return { name: config.name, mint: config.mint, pools: config.pools.map(({ address, name }) => ({ address, name })) };
}
