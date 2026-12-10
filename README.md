# GasGuard — Programmable `willPay` Policy Contract for Pharos

`GasGuardPolicy` is a modular, parallel-safe `ISponsor` policy contract for **Pharos Atlantic Testnet (v0.19.0, Chain ID `688689`)** native sponsored transactions (`type 0x53`).

It protects a sponsor's `SponsorRegistry` balance from drain while preserving Pharos's parallel execution model:
- **Per-sender quotas**: `maxCountPerSender` and `maxGasBudgetPerSender` sharded by `msg.sender`
- **Sharded global budget cap**: 16-bucket sharding (`NUM_BUCKETS = 16`) so global caps never serialize transactions
- **Minimum pool reserve**: Read-only check against `SponsorRegistry.lockedBalanceOf(address(this))`
- **Target + selector allowlist**: `allowedTargets[target][selector]`
- **Emergency controls**: `paused`, `blocked[sender]`, `advanceEpoch()` O(1) quota reset, and `Ownable2Step`

---

## Architecture

```
Sender (0x53 tx) ──▶ Pharos Node ──▶ GasGuardPolicy.willPay(PaymentContext)
                                         │
                        ┌────────────────┴────────────────┐
                        ▼                                 ▼
                 Returns true                      Returns false
         (writes + Sponsored event kept)      (frame rolled back; sender pays gas)
                        │
                        ▼
               Target Contract Call
         (payer pays gas even if target reverts)
```

---

## Quickstart (< 5 minutes)

```bash
git clone <repo-url>
cd GasGuard-Pharos
npm install
cp .env.example .env
# Edit .env with PHAROS_RPC_URL and PRIVATE_KEY_A / PRIVATE_KEY_B / PRIVATE_KEY_C
```

### Run Unit & Boundary Tests
```bash
npm test
npm run coverage
```

### Deploy `GasGuardPolicy` to Pharos Atlantic
```bash
npm run deploy
```

### Run On-Chain Verification (Fresh or Challenge Accounts)
```bash
# 1. Account B control transaction (0x53 sponsored tx; B pays 0 PROS)
npm run verify:control

# 2. Boundary checks (zero-budget decline + approved target revert)
npm run verify:boundaries
```

---

## Security Notes & Known Limitations
- **Determinism & Parallelism**: `willPay()` avoids `block.timestamp` and global write slots; all quota writes are sharded by `msg.sender` or `uint160(msg.sender) % 16`.
- **Decline Semantics**: `willPay()` returns `false` rather than reverting so `eth_call` preflight checks receive a clean boolean. On-chain declines still consume the sender's nonce and charge the sender gas (`status = 0x0`).
- **Target Reverts**: Because `willPay()` commits before the target call, a reverting target call still consumes the sender's quota and charges the sponsor.
