# GasGuardPolicy — Architecture & Security Design

## 1. Overview
`GasGuardPolicy` is a modular, forkable `ISponsor` policy contract for Pharos Atlantic (`0x53` native sponsored transactions). It protects a sponsor's `SponsorRegistry` balance from drain, enforces per-sender quotas and target/selector allowlists, supports emergency pause and blocklisting, and preserves Pharos parallel transaction execution.

---

## 2. Core Design Choices

### A. Verified `ISponsor.willPay` Interface (`0x1e0cf379`)
- Implements `willPay(PaymentContext calldata ctx) external returns (bool)`.
- Returns `false` (never reverts) on policy decline so `eth_call` preflight checks receive a clean boolean.
- Enforces `ctx.sender == msg.sender` and `ctx.chainId == block.chainid` (or configured chainId).
- Enforces `0 < ctx.calls.length <= 8` and checks every call `(to, value, data)` against the allowlist.

### B. Per-Address Quota (Parallel-Safe Sharding)
- Each sender has isolated storage slots:
  - `usedCount[sender]` (`uint64`)
  - `usedGasBudget[sender]` (`uint256`)
- **Why no `block.timestamp` rolling window in `willPay`?**
  Per Pharos v0.19.0 spec, reading `block.timestamp` in `willPay` introduces nondeterminism between admission-time and execution-time checks, and writing a global `lastReset` slot serializes all transactions. Instead, `GasGuardPolicy` uses deterministic per-sender cumulative quotas (`maxCountPerSender`, `maxGasBudgetPerSender`) with an optional `epoch` (incremented by owner) or per-sender `resetSenderQuota(address)` so `willPay` remains 100% deterministic and parallel-safe.
- **Worst-case reservation**: `worstWei = uint256(ctx.gasLimit) * ctx.maxFeePerGas`. Checked with `usedGasBudget[sender] + worstWei <= maxGasBudgetPerSender` (exact limit passes; `limit + 1` fails).

### C. Shard Budget Cap & Pool Health
- **Shard budget cap**: To avoid a single hot storage slot serializing all senders, `GasGuardPolicy` uses
  **16 shards** (`NUM_SHARDS = 16`, indexed by `uint256(uint160(msg.sender)) % 16`) with a per-shard cap
  `shardBudgetCap` (`0` disables). This is the "buckets" option from the Atlantic policy notes. It is a
  *per-shard* cap, not one global cap: senders in the same shard share a slot, so contention is reduced
  roughly 16x rather than eliminated.
- **Pool health is NOT checked in `willPay`.** The Atlantic notes say `willPay` must not make external
  calls, and reading `SponsorRegistry.lockedBalanceOf` is one. The reserve floor is exposed as the view
  `poolStatus()` (healthy flag, locked balance, pending withdrawal) for preflight tooling and monitors.
- **Call bound**: `ctx.calls.length <= MAX_CALLS (8)` keeps the allowlist loop bounded.

### D. Allowlist, Blocklist, Pause & Two-Step Ownership
- **Allowlist**: `allowedTargets[target][selector] == true`. If `call.data.length < 4`, selector is `bytes4(0)` (plain value transfer, disallowed unless explicitly enabled).
- **Blocklist**: `blocked[sender] == true` -> returns `false`.
- **Pause**: `paused == true` -> returns `false`.
- **Access Control**: OpenZeppelin `Ownable2Step` + `ReentrancyGuard` on `SponsorRegistry` fund management (`lockToRegistry`, `setMaxGasPrice`, `requestWithdraw`, `claimWithdraw`, `withdrawETH`).

### E. Events & Rollback Semantics
- When `willPay` returns `true`, `Sponsored(sender, nonce, worstWei)` is emitted and persisted in the receipt (even if the target call reverts).
- When `willPay` returns `false`, the node rolls back the `willPay` frame, so any event emitted before `return false` is dropped on-chain. However, `eth_call` / `debug_traceCall` and `previewWillPay(...)` (a view helper returning `(bool allowed, string reason)`) expose the exact decline reason off-chain.

---

## 3. Threat Model

| Threat | Mitigation |
|---|---|
| **Pool-drain attack** | Per-sender `maxGasBudgetPerSender` + `maxCountPerSender`, `allowedTargets` + `maxGasLimitPerTx` cap; reserve floor monitored off-chain via `poolStatus()` |
| **Quota-boundary off-by-one** | Strict `>` check: `spent > maxGasBudgetPerSender` declines, `spent == maxGasBudgetPerSender` approves |
| **Serialization / throughput cliff** | No single global write slot in `willPay`; per-sender mapping + 16-shard budget cap |
| **Griefing via failing target calls** | `willPay` commits before target call; quota is still deducted on target revert |
| **Spoofed `PaymentContext`** | `ctx.sender == msg.sender` enforced on-chain |
| **Reentrancy** | `ReentrancyGuard` on all ETH/registry withdrawal functions; checks-effects-interactions |
| **Admin key risk** | `Ownable2Step` prevents accidental ownership transfer; `paused` halts sponsorship immediately |
| **Gas-estimation mismatch** | `previewWillPay` view helper + `eth_estimateGas` with `payer` field |
