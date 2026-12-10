/**
 * Preflight boundary verification against YOUR deployed GasGuardPolicy (no transactions, no gas).
 *
 * Each boundary is an eth_call to previewWillPay() from the sender, using exact-edge inputs derived
 * from the policy's on-chain configuration, so anyone can reproduce it with fresh accounts:
 *   1. gasLimit cap:        gasLimit == maxGasLimitPerTx   -> approve ; cap + 1 -> GasLimitExceeded
 *   2. per-tx gas budget:   worstWei == remaining budget    -> approve ; remaining + 1 -> GasBudgetExceeded
 *   3. allowlist:           allowlisted selector            -> approve ; unknown target -> TargetNotAllowed
 *
 * Output: verification.json (key: preflightBoundaries), inputs + decision + reason + block number.
 *
 * Env: PHAROS_RPC_URL, GASGUARD_POLICY_ADDRESS, and either PRIVATE_KEY_B or PREFLIGHT_SENDER.
 *      PREFLIGHT_TARGET / PREFLIGHT_SELECTOR override the allowlisted call (defaults: ReferenceApp.run(uint256)).
 */
import "dotenv/config";
import { ethers } from "ethers";
import { mergeEvidence } from "./evidence.mjs";
import { CHAIN_ID, REFERENCE_APP } from "./pharos0x53.mjs";

const RPC_URL = process.env.PHAROS_RPC_URL || "https://atlantic.dplabs-internal.com";
const POLICY = process.env.GASGUARD_POLICY_ADDRESS;
if (!POLICY) {
  console.error("Missing GASGUARD_POLICY_ADDRESS in .env (printed by `npm run deploy`)");
  process.exit(1);
}

const sender =
  process.env.PREFLIGHT_SENDER ||
  (process.env.PRIVATE_KEY_B ? new ethers.Wallet(process.env.PRIVATE_KEY_B).address : null);
if (!sender) {
  console.error("Set PREFLIGHT_SENDER or PRIVATE_KEY_B in .env");
  process.exit(1);
}

const CTX =
  "(uint256 chainId, address sender, uint64 nonce, uint64 gasLimit, uint256 maxFeePerGas, uint256 effectivePriorityFeePerGas, (address to, uint256 value, bytes data)[] calls, bytes payerData)";
const abi = new ethers.Interface([
  `function previewWillPay(${CTX} ctx) view returns (bool allowed, string reason)`,
  "function maxGasLimitPerTx() view returns (uint64)",
  "function maxGasBudgetPerSender() view returns (uint256)",
  "function maxCountPerSender() view returns (uint64)",
  "function currentEpoch() view returns (uint256)",
  "function usedCount(uint256,address) view returns (uint64)",
  "function usedGasBudget(uint256,address) view returns (uint256)",
  "function paused() view returns (bool)",
  "function blocked(address) view returns (bool)",
]);

const provider = new ethers.JsonRpcProvider(RPC_URL);
const view = async (fn, args = []) => {
  const raw = await provider.call({ to: POLICY, data: abi.encodeFunctionData(fn, args) });
  const out = abi.decodeFunctionResult(fn, raw);
  return out.length === 1 ? out[0] : out;
};

const target = process.env.PREFLIGHT_TARGET || REFERENCE_APP;
const selector =
  process.env.PREFLIGHT_SELECTOR || ethers.id("run(uint256)").slice(0, 10);
const goodData = ethers.concat([selector, ethers.zeroPadValue("0x01", 32)]);

async function preview(label, { gasLimit, maxFeePerGas, to = target, data = goodData }) {
  const ctx = {
    chainId: CHAIN_ID,
    sender,
    nonce: 0n,
    gasLimit,
    maxFeePerGas,
    effectivePriorityFeePerGas: 0n,
    calls: [{ to, value: 0n, data }],
    payerData: "0x",
  };
  const raw = await provider.call({
    from: sender,
    to: POLICY,
    data: abi.encodeFunctionData("previewWillPay", [ctx]),
  });
  const [allowed, reason] = abi.decodeFunctionResult("previewWillPay", raw);
  const block = await provider.getBlockNumber();
  console.log(`${label.padEnd(34)} -> ${allowed ? "APPROVE" : "DECLINE"}${reason ? ` (${reason})` : ""}`);
  return {
    label,
    inputs: {
      sender,
      gasLimit: gasLimit.toString(),
      maxFeePerGas: maxFeePerGas.toString(),
      worstWei: (gasLimit * maxFeePerGas).toString(),
      to,
      selector: data.slice(0, 10),
    },
    allowed,
    reason,
    block,
  };
}

async function main() {
  const code = await provider.getCode(POLICY);
  if (code === "0x") throw new Error(`No contract at ${POLICY}`);

  const [maxGasLimit, maxBudget, maxCount, epoch, paused, isBlocked] = await Promise.all([
    view("maxGasLimitPerTx"),
    view("maxGasBudgetPerSender"),
    view("maxCountPerSender"),
    view("currentEpoch"),
    view("paused"),
    view("blocked", [sender]),
  ]);
  const used = await view("usedCount", [epoch, sender]);
  const usedBudget = await view("usedGasBudget", [epoch, sender]);

  const config = {
    policy: POLICY,
    sender,
    epoch: epoch.toString(),
    maxGasLimitPerTx: maxGasLimit.toString(),
    maxGasBudgetPerSender: maxBudget.toString(),
    maxCountPerSender: maxCount.toString(),
    senderUsedCount: used.toString(),
    senderUsedGasBudgetWei: usedBudget.toString(),
    paused,
    senderBlocked: isBlocked,
  };
  console.log("Policy config:", config);
  if (paused || isBlocked) throw new Error("Policy is paused or sender is blocked; unpause/unblock first");
  if (maxCount !== 0n && used >= maxCount)
    throw new Error("Sender already at count quota; use a fresh sender or advanceEpoch() so edges are observable");

  const feeOk = 1n; // tiny fee so worstWei stays far below any budget in the gasLimit test
  const results = [];

  // 1) gasLimit cap
  if (maxGasLimit !== 0n) {
    results.push(await preview("gasLimit == cap", { gasLimit: maxGasLimit, maxFeePerGas: feeOk }));
    results.push(await preview("gasLimit == cap + 1", { gasLimit: maxGasLimit + 1n, maxFeePerGas: feeOk }));
  }

  // 2) per-tx gas budget (gasLimit = 1 so worstWei == maxFeePerGas exactly)
  if (maxBudget !== 0n) {
    const remaining = maxBudget - usedBudget;
    results.push(await preview("worstWei == remaining budget", { gasLimit: 1n, maxFeePerGas: remaining }));
    results.push(await preview("worstWei == remaining + 1", { gasLimit: 1n, maxFeePerGas: remaining + 1n }));
  }

  // 3) allowlist
  results.push(await preview("allowlisted target+selector", { gasLimit: 1n, maxFeePerGas: feeOk }));
  results.push(
    await preview("unknown target", {
      gasLimit: 1n,
      maxFeePerGas: feeOk,
      to: ethers.getAddress("0x000000000000000000000000000000000000dEaD"),
    })
  );

  // Self-check: every approve/decline pair must flip exactly at the edge.
  const byLabel = Object.fromEntries(results.map((r) => [r.label, r]));
  const expect = (label, allowed, reason = "") => {
    const r = byLabel[label];
    if (!r) return;
    if (r.allowed !== allowed || (!allowed && r.reason !== reason)) {
      throw new Error(`Boundary mismatch for "${label}": got ${r.allowed}/${r.reason}`);
    }
  };
  expect("gasLimit == cap", true);
  expect("gasLimit == cap + 1", false, "GasLimitExceeded");
  expect("worstWei == remaining budget", true);
  expect("worstWei == remaining + 1", false, "GasBudgetExceeded");
  expect("allowlisted target+selector", true);
  expect("unknown target", false, "TargetNotAllowed");

  const file = mergeEvidence("preflightBoundaries", { config, results });
  console.log(`\nAll boundaries flip exactly at the edge. Wrote ${file} (key: preflightBoundaries)`);
}

main().catch((err) => {
  console.error(err?.error?.message || err.message || err);
  process.exit(1);
});
