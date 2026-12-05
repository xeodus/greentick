# DemoCall

DemoCall lets organizers publish verifiable milestones and gives peers a devnet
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
NO_DNA=1 cargo build-sbf --manifest-path programs/democall/Cargo.toml --sbf-out-dir target/deploy -- --locked
cargo test --locked -p democall -- --nocapture
bash scripts/check-idl.sh
```

The test suite runs the real PREDICT and Metaplex devnet binaries in LiteSVM.
The deployment manifest pins their digests. An upstream change requires an
explicit fixture update and lifecycle re-run. The sample market is read-only.
A live link uses `/?market=<PREDICT market address>`.

## Devnet release

Use an explicitly selected, funded devnet signer and a separately generated
program address. Set `DEMOCALL_PROGRAM_ID` to that program's public address
before building the release SBF. Use the same address as
`NEXT_PUBLIC_DEMOCALL_PROGRAM_ID` in the web and index deployments. Run
`node scripts/release-check.mjs` before deployment. Set `DEMOCALL_DEPLOYER` to
the public payer address to check its balance. The rent estimate excludes
transaction fees and temporary deployment-buffer overhead.

After deploying with the approved devnet signer, run
`node scripts/release-check.mjs --require-deployed`. Deploy the Next.js app and
configure its server environment using [.env.example](.env.example). With
`DATABASE_URL` set, run `npm run index -- --migrate` and `npm run index`.
The scheduled workflow replays finalized activity. Run the browser smoke with
test funds from an organizer wallet, a forecaster wallet, and reviewer wallets.
Keep live writes disabled until genesis, upstream compatibility, and the
deployed resolver are verified.

Roll back a web release independently from the on-chain program. To recover
an index, provision an empty read-model database, run the migration and backfill,
then compare finalized counts before switching the application connection.
Metrics measure distinct wallets, confirmed swap volume, and actual mock fees.
A read-model outage leaves direct market and wallet operations available.

## Acknowledgments

Uses the Solana Foundation Anchor starter conventions, and integrates PREDICT's
MIT-licensed SDK and exact quote helper. See
[src/chain/vendor/SOURCE.md](src/chain/vendor/SOURCE.md).
