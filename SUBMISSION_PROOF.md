# GasGuard Submission Proof

## Track
**Track 1: Custom `willPay` Policy Contract** (`GasGuardPolicy`)

## Deployed Contract (Pharos Atlantic Testnet, Chain ID `688689`)
| Contract | Address | Explorer |
|---|---|---|
| `GasGuardPolicy` | `0x8331E2021FE1E70855A6B58cb0804F45260ad312` | https://atlantic.pharosscan.xyz/address/0x8331E2021FE1E70855A6B58cb0804F45260ad312 |

- **SponsorRegistry Lock TX (205.0 PROS)**: `0xd0a1c6ec7b64f86386a4f778c4c9648984b6cfa1b1b1becd707519ab227266a4` (block `34574553`) — https://atlantic.pharosscan.xyz/tx/0xd0a1c6ec7b64f86386a4f778c4c9648984b6cfa1b1b1becd707519ab227266a4

> Previous deployment `0x619A134D0e659203445B72878FBeAAbFaF2a16A4` used the earlier policy that read
> `SponsorRegistry` inside `willPay`. It is superseded by the redeployed contract above.

## Account B Address
`0xdFCd69Ce9e19Ea799f3e33f8b602b72ABd335C61`

## Control Transaction (Account B — Sponsored by `GasGuardPolicy`)
- **Sponsor**: `GasGuardPolicy` `0x8331E2021FE1E70855A6B58cb0804F45260ad312`
- **TX Hash**: `0xf05951adfdbf063cecd7f0421fbe74e945abec74b16aa5a5ad37f1abc8c6621e`
- **Explorer**: https://atlantic.pharosscan.xyz/tx/0xf05951adfdbf063cecd7f0421fbe74e945abec74b16aa5a5ad37f1abc8c6621e
- **Result**: `status = 0x1` (success). Account B balance `0.019979 PROS` before and after (`0` gas paid by B).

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
