# Pharos Atlantic Sponsored Transactions (`0x53`) — Spec Notes

> **Baseline**: Pharos Atlantic Testnet **v0.19.0** (Chain ID `688689`, gas token `PROS`).  
> **Sources**:
> - Starter kit `skills/pharos-sponsored-tx/SKILL.md` ([code-tsao/pharos-sponsored-tx-challenge-starter-kit](https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit))
> - Step 2 Guide ([pharos-step2-guide.md](https://gist.github.com/code-tsao/92d422995552b995c03150009f3c9249))
> - Network RPC: `https://atlantic.dplabs-internal.com` | Explorer: `https://atlantic.pharosscan.xyz`

---

## 1. `willPay` Function Signature, Arguments, Return Values & Revert Semantics

- **Interface (`ISponsor`)**:
  ```solidity
  interface ISponsor {
      struct Call {
          address to;
          uint256 value;
          bytes data;
      }

      struct PaymentContext {
          uint256 chainId;
          address sender;
          uint64  nonce;
          uint64  gasLimit;
          uint256 maxFeePerGas;
          uint256 effectivePriorityFeePerGas;
          Call[]  calls;
          bytes   payerData;
      }

      function willPay(PaymentContext calldata ctx) external returns (bool);
  }
  ```
- **Exact Signature**: `willPay((uint256,address,uint64,uint64,uint256,uint256,(address,uint256,bytes)[],bytes))`
- **Fixed Selector**: `0x1e0cf379` (changing any field's order or type changes the selector and the node will not call it).
- **Caller & Value**: `msg.sender` is the real transaction sender (trusted; must check `ctx.sender == msg.sender`). `msg.value` is always `0`.
- **Return Semantics**:
  - **Approve**: Must return canonical 32-byte `true` (31 zero bytes followed by `0x01`).
  - **Decline**: Returning `false`, reverting, running out of gas, or returning malformed bytes all count as a decline. **Best practice**: decline by returning `false` (not reverting) so `eth_call` preflight previews get a clean boolean answer.
- **State & Rollback**:
  - `willPay` runs in its own frame **before** the target call.
  - If `willPay` returns canonical `true`: its state writes and events are **kept**, even if the target call later reverts.
  - If `willPay` returns `false`, reverts, or runs out of gas: the entire `willPay` frame is **rolled back** (writes discarded, events dropped).

---

## 2. The 8 `PaymentContext` Fields

| # | Name | Type | Meaning |
|---|---|---|---|
| 1 | `chainId` | `uint256` | Chain ID (`688689` on Pharos Atlantic) |
| 2 | `sender` | `address` | Transaction sender address (must equal `msg.sender`) |
| 3 | `nonce` | `uint64` | Sender's transaction nonce |
| 4 | `gasLimit` | `uint64` | Transaction gas limit |
| 5 | `maxFeePerGas` | `uint256` | Sender's max fee per gas |
| 6 | `effectivePriorityFeePerGas` | `uint256` | Effective priority fee per gas |
| 7 | `calls` | `Call[]` | Array of `{to, value, data}` calls in the transaction |
| 8 | `payerData` | `bytes` | Opaque bytes from the `0x53` transaction (usually `0x` for contract payers; 65-byte `r‖s‖yParity` for EOA payers) |

---

## 3. Building, Signing, and Submitting a `0x53` Transaction

- Standard libraries (`ethers`, `web3.js`, `viem`) do not natively support type `0x53`. Transactions must be RLP-encoded manually and submitted via `eth_sendRawTransaction`.
- **Envelope**:
  ```
  0x53 ‖ rlp([chain_id, nonce, max_priority_fee_per_gas, max_fee_per_gas,
              gas_limit, to, value, data, access_list,
              payer, payer_data,
              y_parity, r, s])
  ```
- **Sender Digest**:
  ```
  keccak256(0x53 ‖ rlp([chain_id, nonce, max_priority_fee_per_gas,
                        max_fee_per_gas, gas_limit, to, value, data,
                        access_list, payer, payer_data]))
  ```
- **Encoding Rules**:
  - `r` and `s` in the outer envelope must be **minimal RLP integers** (leading zero bytes stripped; `0` is `0x`), otherwise ~1 in 128 txs fail with `TX_DECODE_FAILED`.
  - `y_parity` is `0` or `1` (not `27`/`28`).
  - Contract creation `to` is `0x` (empty), not 20 zero bytes.
- **Preflight**: `eth_call`, `eth_estimateGas`, `eth_createAccessList`, and `debug_traceCall` accept `payer` and `payerData` in the call object.

---

## 4. Activation & Warmup Procedure

- On Atlantic v0.19.0, a sender address must exist on-chain before sending sponsored transactions. Receiving funds once (e.g., from faucet or pre-funding) activates it, even at nonce `0`.
- **Payer Setup (`SponsorRegistry` at `0x6971878d08a820dcd2ac83a879752788ade4f6c5`)**:
  1. `setMaxGasPrice(uint256)` — sets the payer's gas-price cap.
  2. `lock()` / `lockFor(address payer)` — locks `PROS` above the **water level** (`max_tx_per_block × max_gas_limit_per_tx × maxGasPrice`). On Atlantic, ~200 PROS at 10 gwei cap, ~400 PROS at 20 gwei cap.
  3. Exit is all-or-nothing via `withdraw(totalLocked)` followed by `claim()` after `getWithdrawDelayBlocks()` (256 blocks, ~6 minutes).

---

## 5. Fee Rules & Attribution

| Outcome | `willPay` Writes & Events | Target State | Who Pays Gas |
|---|---|---|---|
| **RPC Reject** (e.g., `TX_SPONSOR_BELOW_WATER_LEVEL`, `TX_SPONSOR_GASPRICE_TOO_HIGH`, `TX_SPONSOR_WITHDRAW_PENDING`) | N/A (not included) | N/A | Nobody (no nonce used) |
| **`willPay` Declines** (`false` / revert / OOG / malformed) | Rolled back & dropped | Target not run | **Sender** pays gas used up to decline (`status = 0x0`, nonce consumed) |
| **Approved, Target Succeeds** | Kept & in receipt | Kept | **Payer** (deducted from `SponsorRegistry` locked balance: `gasUsed × effectiveGasPrice`) |
| **Approved, Target Reverts** | **Kept & in receipt** | Rolled back | **Payer** (`gasUsed × effectiveGasPrice`) |

---

## 6. Quota & Parallelism Rules

- Quota is enforced inside `willPay` (e.g., reserving `uint256(ctx.gasLimit) * ctx.maxFeePerGas` per call, or counting calls per sender).
- **Parallelism Constraint (Critical)**: Pharos executes transactions in parallel and tracks storage slot read/write sets.
  - Writing to a shared global slot (e.g. `totalSponsored`, `remainingBudget`, `lastSponsoredBlock`) in `willPay` **serializes all transactions** for that sponsor.
  - **Best Practice**: Shard state by `msg.sender` (`mapping(address => ...)`), or use `view` checks + events (events do not join the read/write set), or bucketed counters.
- **Determinism**: `willPay` should not read `block.timestamp`, `block.number`, or `blockhash` if avoidable, and must not make external calls, because nodes run `willPay` at admission and execution and nondeterminism causes unexpected declines.

---

## 7. Roles of Accounts A, B, C & Deployed Challenge Contracts

- **Deployed Challenge Contracts (Atlantic v0.19.0)**:
  - `SponsorRegistry`: `0x6971878d08a820dcd2ac83a879752788ade4f6c5`
  - `FaucetSponsor`: `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` (Step 1 warmup)
  - `ChallengeSponsor`: `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` (Step 2 quota exercises)
  - `TargetedSponsor`: `0x78e4F60a08118F57b63f063bAC296cC38a4adA66` (allowlisted app sponsoring)
  - `ReferenceApp`: `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983` (`run(n)` succeeds for `n > 0`, `run(0)` reverts)
- **Account Roles**:
  - **Account A**: `0.02 PROS` budget on `ChallengeSponsor` — used for experiments, tampering, reverts, and edge cases.
  - **Account B**: `0.01 PROS` budget on `ChallengeSponsor` — clean success control transaction.
  - **Account C**: `0 PROS` budget on `ChallengeSponsor` — rejection checks (same call that succeeds for B is declined for C).

---

## 8. Submission Evidence Rules (Starter Kit README)

Source: [starter kit README](https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit) and
[`docs/SPONSOR_POLICY_NOTES.md`](https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit/blob/main/docs/SPONSOR_POLICY_NOTES.md).

- Required: Account B clean control tx **plus at least 2 boundaries**. B's control does not count as a boundary.
- **At least one boundary needs on-chain evidence**: a receipt, or `ChallengeSponsor.remainingBudgetWei` readings at stated block heights before and after. The other may be a **reproducible preflight decision** (inputs, decision, reason).
- Boundaries should be relevant to what you built and may run against `ChallengeSponsor` **or your own sponsor**.
- Fee attribution must come from the receipt (`type 0x53`, `gasUsed * effectiveGasPrice`, sender balance delta, payer logs). Shared `SponsorRegistry` balance deltas alone are **not** valid proof.
- An unchanged copy of a reference sponsor is an example, not a submission.
- `willPay` must be deterministic and must not make external calls; avoid shared global write slots.
- A self-deployed payer needs a locked registry balance above the water level (about 200 PROS at a 10 gwei cap). Funding is requested from the organizer with a public source repo; until then, test locally and meet the on-chain requirement against `ChallengeSponsor`.
- Public RPC is limited to 500 req / 5 min; use a ZAN or Alchemy URL.
