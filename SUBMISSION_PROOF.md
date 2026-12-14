# GasGuard Submission Proof

## Track
**Track 1: Custom `willPay` Policy Contract** (`GasGuardPolicy`)

## Deployed Contract (Pharos Atlantic Testnet, Chain ID `688689`)
| Contract | Address | Explorer |
|---|---|---|
| `GasGuardPolicy` | `0x8331E2021FE1E70855A6B58cb0804F45260ad312` | https://atlantic.pharosscan.xyz/address/0x8331E2021FE1E70855A6B58cb0804F45260ad312 |

- **SponsorRegistry lock by the challenge organizers (205.0 PROS, gas-price cap 10 gwei)**: `0xd0a1c6ec7b64f86386a4f778c4c9648984b6cfa1b1b1becd707519ab227266a4` (block `34574553`) — https://atlantic.pharosscan.xyz/tx/0xd0a1c6ec7b64f86386a4f778c4c9648984b6cfa1b1b1becd707519ab227266a4

> Previous deployment `0x619A134D0e659203445B72878FBeAAbFaF2a16A4` used the earlier policy that read
> `SponsorRegistry` inside `willPay`. It is superseded by the redeployed contract above.

## Account B Address
`0xdFCd69Ce9e19Ea799f3e33f8b602b72ABd335C61`

## Live `GasGuardPolicy` Payer Proof (Own Contract)
Reproduced via `npm run verify:live` (`scripts/verify-live-policy.mjs`) against funded `GasGuardPolicy` (`0x8331E2021FE1E70855A6B58cb0804F45260ad312`). Stored in `verification.json` under `liveControlB` and `liveQuotaBoundaryA`.

### Live Control Transaction (Account B, payer = `GasGuardPolicy`)
- **Sponsor**: `GasGuardPolicy` `0x8331E2021FE1E70855A6B58cb0804F45260ad312` -> `ReferenceApp.run(1)`
- **TX Hash**: `0xcb682865d4208e824b5120ec97b81b7fa7222463f7f93bae33b0e0e3244467b4`
- **Explorer**: https://atlantic.pharosscan.xyz/tx/0xcb682865d4208e824b5120ec97b81b7fa7222463f7f93bae33b0e0e3244467b4
- **Result**: receipt type `0x53`, `status = 0x1`, block `34615633`, gas used `115208`. Account B paid `0.0 PROS`, `GasGuardPolicy` emitted 1 `Sponsored` log (topic `0x1cfe666c9bec6e8e7fc1700c4d7dee26ec273fcb4f7d30eab1ea560009c1acb3`), and `usedCount(epoch=0, B)` incremented `0 -> 1`.
- **Pool accounting check**: the policy's locked balance in `SponsorRegistry` was `205.000000000 PROS` before this tx and `204.999884792 PROS` after it. The difference, `115208000000000` wei, equals `gasUsed 115208 x 1 gwei`, so the registry charged the policy (not Account B) for exactly this transaction's gas.

### Live Boundary (on-chain, Account A): `maxCountPerSender = 5` Exact-Limit & Decline
- **Account A**: `0xc3D5B3C240637E604bfABCa55fbe385ecB569C42`, fresh on this policy (`usedCount = 0`, epoch `0`).
- **Approved TXs (1–5, `usedCount`: `0 -> 5`, Account A paid `0` PROS, each with one `Sponsored` log; gas used `115208` for the first, `63908` for 2–5)**:
  1. `0xf0f3b914087bebb5d6a00c81d498314bd32faf90f73c42751778d97f42d4e042`
  2. `0xd6c82f86ad98f8e07ecaf262d57fddbcee5806e1bfb3126ed346171432620e7d`
  3. `0x7d3f347cd06b1cf41652e8ec279d0d04e452fd40a2867c81a34d43062f8de1d8`
  4. `0xec8e1b3e72e562792a9c58c4dba133b4b5441854ec74ef869c739831843b353a`
  5. `0x5dbee181ed3623a5bf12a3591aead54c235f547f2aed1420c3c67747fd954b34` (exact limit 5/5 — https://atlantic.pharosscan.xyz/tx/0x5dbee181ed3623a5bf12a3591aead54c235f547f2aed1420c3c67747fd954b34)
- **Declined TX (6th, `CountQuotaExceeded`)**:
  - **TX Hash**: `0x8c1fad332dfa9b4372460e987d8b6062d28565932d672b4dd8a0e16e2c90e937`
  - **Explorer**: https://atlantic.pharosscan.xyz/tx/0x8c1fad332dfa9b4372460e987d8b6062d28565932d672b4dd8a0e16e2c90e937
  - **Result**: block `34615728`, `status = 0x0`, `preflight = DECLINE (CountQuotaExceeded)`, no `Sponsored` log, `usedCount` unchanged at `5`. Account A paid `0.000040768 PROS` (`gasUsed 40768 x 1 gwei`), so the decline was charged to the sender, not the policy.
  - **Note**: at this boundary the per-sender gas budget is also fully used (`5 x 0.002 = 0.01 PROS`, because each tx reserves `gasLimit 200000 x 10 gwei`). The policy reports `CountQuotaExceeded` because the count check runs before the budget check.
  - **Gas note**: see "Gas notes for integrators" in the README for why `gasLimit` is 200,000.

## Control Transaction (Account B — `ChallengeSponsor`)
- **Sponsor**: `ChallengeSponsor` `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` -> `ReferenceApp.run(1)`
- **TX Hash**: `0xf05951adfdbf063cecd7f0421fbe74e945abec74b16aa5a5ad37f1abc8c6621e`
- **Explorer**: https://atlantic.pharosscan.xyz/tx/0xf05951adfdbf063cecd7f0421fbe74e945abec74b16aa5a5ad37f1abc8c6621e
- **Result**: receipt type `0x53`, `status = 0x1`, block `34613520`, gas used `34266`. Account B balance `0.019979 PROS` before and after, so B paid `0`. The receipt carries one `ChallengeSponsor` log (`QuotaReserved`).

## Boundary 1 (on-chain): Approved call whose target reverts still consumes quota (Account A)
- **Sponsor**: `ChallengeSponsor` `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`
- **Target**: `ReferenceApp.run(0)` (reverts with `ZeroInput()`)
- **Preflight `willPay`**: `true`
- **TX Hash**: `0xd79277e732d0dd2a6fbeae505f1efb93732a5de59b48391132c46a04e1946759`
- **Explorer**: https://atlantic.pharosscan.xyz/tx/0xd79277e732d0dd2a6fbeae505f1efb93732a5de59b48391132c46a04e1946759
- **Result**: `status = 0x0`, Account A paid `0` PROS. `remainingBudgetWei` for A went from `18800000000000000` (block `34311214`) to `17600000000000000` (block `34311224`), so the sponsor approved, the target reverted, and quota was still spent.

## Boundary 2 (preflight, own policy): exact-edge decisions on GasGuardPolicy
Reproduce with `npm run verify:preflight`. Result is stored in `verification.json` under `preflightBoundaries`.

| Edge | Decision | Reason |
|---|---|---|
| `gasLimit == maxGasLimitPerTx` | approve | |
| `gasLimit == maxGasLimitPerTx + 1` | decline | `GasLimitExceeded` |
| `worstWei == remaining budget` | approve | |
| `worstWei == remaining budget + 1` | decline | `GasBudgetExceeded` |
| allowlisted target + selector | approve | |
| unknown target | decline | `TargetNotAllowed` |

Verified against deployed `GasGuardPolicy` at `0x8331E2021FE1E70855A6B58cb0804F45260ad312` (see `verification.json` under `preflightBoundaries`).

## Supplementary: zero-budget decline (Account C, `ChallengeSponsor`)
- **Account C**: `remainingBudgetWei = 0`
- **Preflight `willPay`**: `false`
- **TX Hash**: `0x514c94ebc7568ad129bc6262666d5f48ce6e238c64ceebd6bcc57880821c8361`
- **Explorer**: https://atlantic.pharosscan.xyz/tx/0x514c94ebc7568ad129bc6262666d5f48ce6e238c64ceebd6bcc57880821c8361
- **Result**: `status = 0x0` (declined), Account C paid `0.000028612 PROS` gas.

## Fee attribution
Attribution comes from each receipt (`type 0x53`, gas used, sender balance delta, sponsor logs), recorded by the
scripts in `verification.json`. Cross-check any hash with the starter kit's `./lab inspect <txHash>`.
