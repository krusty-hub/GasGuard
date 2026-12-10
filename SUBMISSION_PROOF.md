# GasGuard Submission Proof

## Track
**Track 1: Custom `willPay` Policy Contract** (`GasGuardPolicy`)

## Deployed Contract (Pharos Atlantic Testnet, Chain ID `688689`)
| Contract | Address | Explorer |
|---|---|---|
| `GasGuardPolicy` | `0x8331E2021FE1E70855A6B58cb0804F45260ad312` | https://atlantic.pharosscan.xyz/address/0x8331E2021FE1E70855A6B58cb0804F45260ad312 |

> Previous deployment `0x619A134D0e659203445B72878FBeAAbFaF2a16A4` used the earlier policy that read
> `SponsorRegistry` inside `willPay`. It is superseded by the redeployed contract above.

## Account B Address
`0xdFCd69Ce9e19Ea799f3e33f8b602b72ABd335C61`

## Control Transaction (Account B)
- **TX Hash**: `0x62ad4c3e4e98eeefdf44c020b8924b72daf4628ae45158a72a0191afe8717fee`
- **Explorer**: https://atlantic.pharosscan.xyz/tx/0x62ad4c3e4e98eeefdf44c020b8924b72daf4628ae45158a72a0191afe8717fee
- **Result**: `status = 0x1` (success). Account B balance `0.019979 PROS` before and after (`0` gas paid by B).

## Boundary 1 (on-chain): Approved call whose target reverts still consumes quota (Account A)
- **Sponsor**: `ChallengeSponsor` `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`
- **Target**: `ReferenceApp.run(0)` (reverts with `ZeroInput()`)
- **Preflight `willPay`**: `true`
- **TX Hash**: `0x18b9c15e8582d22d6e14c1efef1462fbcc21a67ac3fcd27dcae70a0c1df00683`
- **Explorer**: https://atlantic.pharosscan.xyz/tx/0x18b9c15e8582d22d6e14c1efef1462fbcc21a67ac3fcd27dcae70a0c1df00683
- **Result**: `status = 0x0`, Account A paid `0` PROS. `remainingBudgetWei` for A went from `20000000000000000` (block `34309327`) to `18800000000000000` (block `34309336`), so the sponsor approved, the target reverted, and quota was still spent.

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
- **TX Hash**: `0xef81a7bfa1a3e81d321b763de6d729993aade59f180f96294d9e90c3b003e189`
- **Explorer**: https://atlantic.pharosscan.xyz/tx/0xef81a7bfa1a3e81d321b763de6d729993aade59f180f96294d9e90c3b003e189
- **Result**: `status = 0x0` (declined), Account C paid `0.000028612 PROS` gas.

## Fee attribution
Attribution comes from each receipt (`type 0x53`, gas used, sender balance delta, sponsor logs), recorded by the
scripts in `verification.json`. Cross-check any hash with the starter kit's `./lab inspect <txHash>`.
