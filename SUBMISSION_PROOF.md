# GasGuard Submission Proof

## Track
**Track 1: Custom `willPay` Policy Contract**

## Deployed Contract (Pharos Atlantic Testnet, Chain ID `688689`)
| Contract | Address | Explorer |
|---|---|---|
| `GasGuardPolicy` | `0x619A134D0e659203445B72878FBeAAbFaF2a16A4` | https://atlantic.pharosscan.xyz/address/0x619A134D0e659203445B72878FBeAAbFaF2a16A4 |

## Account B Address
`0xdFCd69Ce9e19Ea799f3e33f8b602b72ABd335C61`

## Control Transaction (Account B)
- **TX Hash**: `0x62ad4c3e4e98eeefdf44c020b8924b72daf4628ae45158a72a0191afe8717fee`
- **Explorer**: https://atlantic.pharosscan.xyz/tx/0x62ad4c3e4e98eeefdf44c020b8924b72daf4628ae45158a72a0191afe8717fee
- **Result**: `status = 0x1` (Success) — Account B balance `0.019979 PROS` before & after (`0.0 PROS` gas paid).

## Boundary Check 1 — Zero-Budget Rejection (Account C)
- **Account C**: `remainingBudgetWei = 0` on `ChallengeSponsor`
- **Preflight `willPay`**: `false`
- **TX Hash**: `0xef81a7bfa1a3e81d321b763de6d729993aade59f180f96294d9e90c3b003e189`
- **Explorer**: https://atlantic.pharosscan.xyz/tx/0xef81a7bfa1a3e81d321b763de6d729993aade59f180f96294d9e90c3b003e189
- **Result**: `status = 0x0` (Declined) — Account C paid `0.000028612 PROS` gas.

## Boundary Check 2 — Approved Call Target Revert Still Consumes Quota (Account A)
- **Target**: `ReferenceApp.run(0)` (reverts)
- **Preflight `willPay`**: `true`
- **TX Hash**: `0x18b9c15e8582d22d6e14c1efef1462fbcc21a67ac3fcd27dcae70a0c1df00683`
- **Explorer**: https://atlantic.pharosscan.xyz/tx/0x18b9c15e8582d22d6e14c1efef1462fbcc21a67ac3fcd27dcae70a0c1df00683
- **Result**: `status = 0x0` (Target reverted) — Account A paid `0.0 PROS`; `ChallengeSponsor.remainingBudgetWei` decreased from `20000000000000000` (block `34309327`) to `18800000000000000` (block `34309336`).
