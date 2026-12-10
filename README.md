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

### Deploy and verify

```bash
npm run deploy                 # deploys GasGuardPolicy, allowlists ReferenceApp.run(uint256)
# add GASGUARD_POLICY_ADDRESS=<printed address> to .env, then verify the source on pharosscan
npm run verify:all             # preflight + control + boundaries, merged into verification.json
```

| Script | Network effect | What it proves |
|---|---|---|
| `npm run verify:preflight` | `eth_call` only, no gas | Exact-edge boundaries on **your deployed policy**: gasLimit cap, per-tx gas budget, allowlist |
| `npm run verify:control` | 1 sponsored `0x53` tx | Account B control: succeeds, B's balance unchanged |
| `npm run verify:boundaries` | 2 `0x53` txs | On-chain: zero-budget decline (C) and approved-target-revert quota burn (A) on `ChallengeSponsor` |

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

A self-deployed sponsor must lock PROS in `SponsorRegistry` above the protocol water level (roughly
200 PROS at a 10 gwei cap). Use `setRegistryMaxGasPrice` then `lockToRegistry`, and check `poolStatus()`.
Until the policy is funded, the on-chain evidence runs against the public `ChallengeSponsor`
and the policy's own behaviour is shown by unit tests and `verify:preflight`.

## Known limitations

- Quotas are cumulative per epoch (owner calls `advanceEpoch()`), not a rolling time window, to keep `willPay` deterministic.
- A preview that approves is not a guarantee; another transaction in the same block can consume a tight budget first.
- The owner is a single key (`Ownable2Step`); production sponsors should use a multisig.
- Pool-reserve enforcement is off-chain (`poolStatus()`), by design.
