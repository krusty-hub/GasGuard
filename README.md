# GasGuardPolicy: a programmable `willPay` policy for Pharos sponsored transactions

**Track 1: Custom `willPay` Policy Contract** for the *Build Gasless on Pharos* challenge
(Pharos Atlantic Testnet, Chain ID `688689`, native sponsored transactions, `type 0x53`).

`GasGuardPolicy` is an `ISponsor` contract a sponsor can deploy to decide, per transaction, whether
it will pay the gas, while protecting the sponsor's locked balance from drain.

| Protection | How it works | Decline reason |
|---|---|---|
| Per-sender count quota | `usedCount[epoch][sender] + 1 <= maxCountPerSender` | `CountQuotaExceeded` |
| Per-sender gas budget | worst case `gasLimit * maxFeePerGas` reserved up front; exact limit passes, limit+1 fails | `GasBudgetExceeded` |
| Per-shard budget cap | 16 shards keyed by `sender % 16`, so no single hot slot serialises all senders | `ShardBudgetExceeded` |
| `gasLimit` cap | `ctx.gasLimit <= maxGasLimitPerTx` stops quota burn via inflated limits | `GasLimitExceeded` |
| Target + selector allowlist | every call in `ctx.calls` must be allowlisted (at most `MAX_CALLS = 8` calls) | `TargetNotAllowed`, `TooManyCalls` |
| Blocklist / pause | owner-controlled kill switches | `Blocked`, `Paused` |
| Spoof protection | `ctx.sender == msg.sender` and `ctx.chainId == block.chainid` | `SenderMismatch`, `ChainIdMismatch` |
| O(1) quota reset | `advanceEpoch()` instead of per-sender resets or timestamps | n/a |

## Design rules followed (from the Atlantic policy notes)

- **Deterministic:** no `block.timestamp`, `block.number` or `blockhash` in `willPay`.
- **No external calls in `willPay`.** Pool health (locked balance vs. a reserve floor) is exposed as
  the view `poolStatus()` for preflight and monitoring instead of being enforced inside `willPay`.
- **Decline by returning `false`**, never by reverting, so `eth_call` previews give a clean answer
  (`previewWillPay` also returns the reason string).
- **Parallelism:** `willPay` writes only per-sender slots plus one shard slot. Shards are the
  "buckets" option from the notes: a sender shares a write slot only with the ~1/16 of senders in
  its shard. It is not a single global slot, but it is not zero contention either.
- **Quota is spent on approved-but-reverting calls.** `willPay` commits before the target runs.

See [`docs/DESIGN.md`](docs/DESIGN.md) for the threat model and [`docs/SPEC_NOTES.md`](docs/SPEC_NOTES.md)
for the verified protocol facts and sources.

## Quickstart (about 5 minutes)

```bash
git clone https://github.com/krusty-hub/GasGuard.git
cd GasGuard
npm install
cp .env.example .env     # set PHAROS_RPC_URL (use a ZAN/Alchemy URL) and PRIVATE_KEY_A/B/C
npm test                 # 16 unit tests, no network needed
npm run coverage
```

### Reproduce the evidence (reviewers: start here)

The submitted deployment (`0x8331E2021FE1E70855A6B58cb0804F45260ad312`) is pre-set in `.env.example`, so
no deployment is needed. Add your own A/B/C keys and run:

```bash
npm run verify:all             # preflight + control + boundaries, merged into verification.json
```

### Deploy your own copy

```bash
npm run deploy                 # deploys GasGuardPolicy, allowlists ReferenceApp.run(uint256)
# put the printed address in .env as GASGUARD_POLICY_ADDRESS, then verify the source on pharosscan
```

| Script | Network effect | What it proves |
|---|---|---|
| `npm run verify:preflight` | `eth_call` only, no gas | Exact-edge boundaries on **your deployed policy**: gasLimit cap, per-tx gas budget, allowlist |
| `npm run verify:control` | 1 sponsored `0x53` tx | Account B control: succeeds, B's balance unchanged |
| `npm run verify:boundaries` | 2 `0x53` txs | On-chain: zero-budget decline (C) and approved-target-revert quota burn (A) on `ChallengeSponsor` |
| `npm run verify:live` | `0x53` txs paid by `GasGuardPolicy` | Account B control, then Account A sponsored txs until the policy's quota binds, then one declined tx (`LIVE_STEP=control\|boundary\|all`) |

All scripts take accounts and addresses from `.env`, so reviewers can rerun them with fresh accounts.
`verification.json` is merged (never overwritten) by each script.

## Evidence layout

- **On-chain boundary:** approved call whose target reverts still spends quota. `ChallengeSponsor.remainingBudgetWei`
  is read at stated block heights before and after, and the receipt shows who paid.
- **Preflight boundary (own policy):** exact-edge decisions from `previewWillPay` with inputs, decision, reason and block.
- **Control:** Account B succeeds with zero sender gas.
- Fee attribution uses the receipt (`type 0x53`, gas used, sender balance delta, sponsor logs), not shared
  registry balance deltas. The starter kit's `./lab inspect <txHash>` gives an independent cross-check.

See [`SUBMISSION_PROOF.md`](SUBMISSION_PROOF.md) for hashes and links.

## Running `GasGuardPolicy` as the live payer

The submitted policy is funded: the challenge organizers locked 205 PROS for it in `SponsorRegistry` at a 10 gwei
gas-price cap. `npm run verify:live` sends real type `0x53` transactions with the policy as payer, reads
`usedCount` before and after each one, and records the receipts (including `Sponsored` logs from the policy) in
`verification.json` under `liveControlB` and `liveQuotaBoundaryA`. It estimates gas with the policy's own
`maxGasLimitPerTx` as the ceiling, because the policy's `willPay` is heavier than the reference sponsor's.

To run your own copy as a payer: `setRegistryMaxGasPrice`, fund the lock (`lockToRegistry` or the registry's
`lockFor`), check `poolStatus()`, then run the live script. Exit with `requestRegistryWithdraw(<full locked amount>)`,
wait for the registry delay, then `claimRegistryWithdraw()` and `withdrawETH(...)`.

## Gas notes for integrators

`willPay` runs on the sender's transaction gas, and this policy's `willPay` writes three storage slots
(`usedCount`, `usedGasBudget` and one shard slot), so it costs more than the reference sponsor. Measured on Atlantic:

| Sponsored tx | `gasUsed` |
|---|---|
| First tx from a sender (cold slots) | `115208` |
| Later txs from the same sender | `63908` |

- `eth_estimateGas` with `payer` set returned about `94.7k` for the first control tx. The kit's default of
  `estimate x 1.2` gave `113,647`, which is below `115,208`: that attempt ran out of gas (`gasUsed == gasLimit`,
  tx `0x6ab488f2eb155d402b58b119120f3e9b7867202a084009b40538000a70953ed2`). The kit notes that a `willPay` that runs out
  of gas looks like a decline on-chain.
- `scripts/verify-live-policy.mjs` therefore uses `max(1.5 x estimate, 200,000)`, capped at `maxGasLimitPerTx` (`300,000`).
- Because quota policies reserve `gasLimit x maxFeePerGas` up front, a `200,000` limit at 10 gwei reserves `0.002 PROS`
  per tx, so five txs use the whole `0.01 PROS` per-sender budget. Integrators who want more txs per sender should
  raise `maxGasBudgetPerSender` or lower their `gasLimit`.

## Design constraints and known limitations

- **Epoch quotas, not rolling windows (by design).** Atlantic requires `willPay` to be deterministic, so it cannot read
  `block.timestamp` or `block.number`. Quotas are cumulative per epoch; the owner calls `advanceEpoch()` (for example
  from a daily job) to reset every sender in O(1).
- **Previews are advisory.** A preview that approves is not a guarantee: another transaction in the same block can
  consume a tight budget first. Treat `previewWillPay` as a pre-check, not a promise.
- **Single owner key.** The owner uses `Ownable2Step`; the testnet deployment runs with an EOA owner. Production
  sponsors should hand ownership to a multisig (the two-step transfer makes this safe).
- **Pool reserve is monitored, not enforced, on-chain.** Reading `SponsorRegistry` inside `willPay` is an external
  call, which the Atlantic policy notes forbid. `poolStatus()` exposes the signal for preflight and monitoring, and
  `setPaused(true)` is the on-chain kill switch.
