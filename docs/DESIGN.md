# GasGuardPolicy — Architecture & Security Design

## 1. Overview
`GasGuardPolicy` is a modular, forkable `ISponsor` policy contract for Pharos Atlantic (`0x53` native sponsored transactions). It protects a sponsor's `SponsorRegistry` balance from drain, enforces per-sender quotas and target/selector allowlists, supports emergency pause and blocklisting, and preserves Pharos parallel transaction execution.

---

## 2. Core Design Choices

### A. Verified `ISponsor.willPay` Interface (`0x1e0cf379`)
- Implements `willPay(PaymentContext calldata ctx) external returns (bool)`.
- Returns `false` (never reverts) on policy decline so `eth_call` preflight checks receive a clean boolean.
- Enforces `ctx.sender == msg.sender` and `ctx.chainId == block.chainid` (or configured chainId).
- Enforces `ctx.calls.length > 0` and checks every call `(to, value, data)` against the allowlist.

### B. Per-Address Quota (Parallel-Safe Sharding)
- Each sender has isolated storage slots:
  - `usedCount[sender]` (`uint64`)
  - `usedGasBudget[sender]` (`uint256`)
- **Why no `block.timestamp` rolling window in `willPay`?**
  Per Pharos v0.19.0 spec, reading `block.timestamp` in `willPay` introduces nondeterminism between admission-time and execution-time checks, and writing a global `lastReset` slot serializes all transactions. Instead, `GasGuardPolicy` uses deterministic per-sender cumulative quotas (`maxCountPerSender`, `maxGasBudgetPerSender`) with an optional `epoch` (incremented by owner) or per-sender `resetSenderQuota(address)` so `willPay` remains 100% deterministic and parallel-safe.
- **Worst-case reservation**: `worstWei = uint256(ctx.gasLimit) * ctx.maxFeePerGas`. Checked with `usedGasBudget[sender] + worstWei <= maxGasBudgetPerSender` (exact limit passes; `limit + 1` fails).

### C. Global Cap & Minimum Pool Reserve
- **Minimum Pool Reserve**: Checked read-only against `ISponsorRegistry(registry).lockedBalanceOf(address(this)) >= minimumPoolReserve`. Reading the registry balance does not join a write set and does not serialize transactions.
- **Global Cap**: To avoid a single hot storage slot serializing all senders, `GasGuardPolicy` uses **sharded global buckets** (`NUM_BUCKETS = 16`, indexed by `uint256(uint160(msg.sender)) % 16`) with `bucketBudgetCap = globalBudgetCap / NUM_BUCKETS` (or `0` to disable).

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
| **Pool-drain attack** | Per-sender `maxGasBudgetPerSender` + `maxCountPerSender`, `minimumPoolReserve` floor, `allowedTargets` + `maxGasLimitPerTx` cap |
| **Quota-boundary off-by-one** | Strict `>` check: `spent > maxGasBudgetPerSender` declines, `spent == maxGasBudgetPerSender` approves |
| **Serialization / throughput cliff** | No global write slots in `willPay`; per-sender mapping + 16-bucket global sharding |
| **Griefing via failing target calls** | `willPay` commits before target call; quota is still deducted on target revert |
| **Spoofed `PaymentContext`** | `ctx.sender == msg.sender` enforced on-chain |
| **Reentrancy** | `ReentrancyGuard` on all ETH/registry withdrawal functions; checks-effects-interactions |
| **Admin key risk** | `Ownable2Step` prevents accidental ownership transfer; `paused` halts sponsorship immediately |
| **Gas-estimation mismatch** | `previewWillPay` view helper + `eth_estimateGas` with `payer` field |
