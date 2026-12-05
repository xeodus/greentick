# GreenTick

GreenTick lets organizers publish verifiable milestones and gives peers a devnet
prediction market. Three reviewers can attest after trading closes. Anyone can
settle YES after two approvals or NO when the review deadline passes without
two. The on-chain resolver controls the PREDICT market authority.

## Development

Use Node 24, Rust 1.98.1, Solana CLI 4.3.0, and Anchor 1.2.1.

```sh
npm ci
npm run dev
npm test
npm run build
npx playwright install chromium
npm run test:browser
bash scripts/fixtures.sh
NO_DNA=1 cargo build-sbf --manifest-path programs/greentick/Cargo.toml --sbf-out-dir target/deploy -- --locked
cargo test --locked -p greentick -- --nocapture
bash scripts/check-idl.sh
```

The test suite runs the real PREDICT and Metaplex devnet binaries in LiteSVM.
The deployment manifest pins their digests. An upstream change requires an
explicit fixture update and lifecycle re-run. The sample market is read-only.
A live link uses `/?market=<PREDICT market address>`.

## Devnet release

Use an explicitly selected, funded devnet signer and a separately generated
program address. Set `GREENTICK_PROGRAM_ID` to that program's public address
before building the release SBF. Use the same address as
`NEXT_PUBLIC_GREENTICK_PROGRAM_ID` in the web and index deployments. Run
`node scripts/release-check.mjs` before deployment. Set `GREENTICK_DEPLOYER` to
the public payer address to check its balance. The rent estimate excludes
transaction fees and temporary deployment-buffer overhead.

After the approved deployment, run
`node scripts/release-check.mjs --require-deployed` with the deployed program
address. The optional `--simulate-buffer` check simulates the first upload
transaction without a signature or state change.

### Vercel and Neon

1. In Vercel, import [xeodus/greentick](https://github.com/xeodus/greentick).
   Name the project `greentick`, use the repository root, keep the Next.js
   preset and select Node 24. Use the free plan for this devnet pilot.
2. Open [Neon in the Vercel Marketplace](https://vercel.com/marketplace/neon).
   Create a dedicated Neon Free project named `greentick-devnet` and connect
   it to only the Production environment of the Vercel project. Production
   here is the public website. GreenTick's Solana cluster remains devnet.
3. In Vercel project settings, set `NEXT_PUBLIC_GREENTICK_PROGRAM_ID` to the
   deployed program address for Production. Confirm that the Neon connection
   is available as `DATABASE_URL`. Keep this value server-side. If the
   integration uses a different name, set `DATABASE_URL` to the pooled Neon
   connection in Vercel's secret settings.
4. Apply [the database schema](src/server/schema.sql) in the Neon SQL Editor
   for the production branch. Alternatively, with the production secret
   available to the command, run `npm run index -- --migrate`.
5. In the GitHub repo settings under **Secrets and variables → Actions**, set
   the repository variable `NEXT_PUBLIC_GREENTICK_PROGRAM_ID` and repository
   secret `DATABASE_URL`. The index workflow uses this connection to write
   finalized trade receipts. A private RPC URL can optionally be configured in
   both Vercel and GitHub as the secret `SOLANA_DEVNET_RPC_URL`.
6. Redeploy the Vercel production deployment to apply configuration changes.
   Open `/api/health` on the production hostname. Expect HTTP 200 with
   `ready: true` and both checks true. Run **Index finalized devnet markets**
   once from the GitHub Actions tab. Then run the browser smoke test with
   test funds, organizer and forecaster wallets, and two reviewer approvals.

Roll back a web release independently from the on-chain program. To recover
an index, provision an empty read-model database, run the migration and backfill,
then compare finalized counts before switching the application connection.
Metrics measure distinct wallets, confirmed swap volume, and actual mock fees.
A read-model outage leaves direct market and wallet operations available.

## Acknowledgments

Uses the Solana Foundation Anchor starter conventions, and integrates PREDICT's
MIT-licensed SDK and exact quote helper. See
[src/chain/vendor/SOURCE.md](src/chain/vendor/SOURCE.md).
