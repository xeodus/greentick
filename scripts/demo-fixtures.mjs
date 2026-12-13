import { readFileSync } from 'node:fs';

const coinGecko = JSON.parse(readFileSync(new URL('../gate-1-events.json', import.meta.url), 'utf8'));
const solana = JSON.parse(readFileSync(new URL('../gate-1-rpc.json', import.meta.url), 'utf8'));
const alternatePool = solana.meteora.transaction.instruction.accounts[1];
const quoteMint = solana.pump.transaction.post.find((balance) => balance.decimals === 9).mint;
const tokenMint = solana.pump.transaction.post.find((balance) => balance.decimals === 6).mint;

export function syntheticWithdrawal() {
  return { provenance: 'synthetic', kind: 'withdrawal', coinGecko: structuredClone(coinGecko), solana: structuredClone(solana) };
}

export function addSyntheticCoverage(fixture) {
  const { transaction } = fixture.solana.meteora;
  transaction.post.find((balance) => balance.mint === quoteMint).amount = '10000000000';
  fixture.trades = [{
    pool: alternatePool,
    tx_hash: 'synthetic-alternate-trade',
    block_number: transaction.slot,
    block_timestamp: transaction.time,
    volume_in_usd: '12.34',
    from_token_address: quoteMint,
    to_token_address: tokenMint,
    is_anomalous: false,
  }];
}

export function syntheticRecovery() {
  const fixture = syntheticWithdrawal();
  fixture.kind = 'recovery';
  fixture.coinGecko = null;
  const cutoff = Date.parse(fixture.solana.cutoff) / 1000 + 900;
  const seconds = 900;
  const iso = (timestamp) => new Date(timestamp * 1000).toISOString();
  fixture.solana.cutoff = iso(cutoff);
  const pool = fixture.solana.meteora;
  const transaction = pool.transaction;
  transaction.signature = 'synthetic-recovery-reserves';
  transaction.slot += 3000;
  transaction.blockTime += seconds;
  transaction.time = iso(transaction.blockTime);
  for (const history of pool.history) {
    history.closestBefore.blockTime += seconds;
    history.closestBefore.slot += 3000;
    history.closestAfter.blockTime += seconds;
    history.closestAfter.slot += 3000;
    history.window = [{ signature: transaction.signature, slot: transaction.slot, blockTime: transaction.blockTime, err: null }];
  }
  addSyntheticCoverage(fixture);
  fixture.trades[0].tx_hash = 'synthetic-recovery-trade';
  return fixture;
}
