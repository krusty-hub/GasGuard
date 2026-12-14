/**
 * LIVE proof with YOUR GasGuardPolicy as the payer (type 0x53, real transactions).
 *
 *   LIVE_STEP=control   -> Account B sends one sponsored tx paid by GasGuardPolicy
 *   LIVE_STEP=boundary  -> Account A sends sponsored txs until the policy's quota binds, then one declined tx
 *   LIVE_STEP=all       -> both (default)
 *
 * Evidence is merged into verification.json under `liveControlB` and `liveQuotaBoundaryA`.
 * Everything is derived from on-chain policy config, so reviewers can rerun it with fresh accounts.
 *
 * Env: PHAROS_RPC_URL, GASGUARD_POLICY_ADDRESS, PRIVATE_KEY_B (control), PRIVATE_KEY_A (boundary).
 */
import "dotenv/config";
import { ethers } from "ethers";
import { mergeEvidence, receiptForensics } from "./evidence.mjs";
import {
  CHAIN_ID,
  REFERENCE_APP,
  SPONSOR_REGISTRY,
  EXPLORER_TX_BASE,
  signSponsoredTransaction,
  previewWillPay,
} from "./pharos0x53.mjs";

const RPC_URL = process.env.PHAROS_RPC_URL || "https://atlantic.dplabs-internal.com";
const POLICY = process.env.GASGUARD_POLICY_ADDRESS;
const STEP = (process.env.LIVE_STEP || "all").toLowerCase();
if (!POLICY) {
  console.error("Missing GASGUARD_POLICY_ADDRESS in .env");
  process.exit(1);
}
if (!["control", "boundary", "all"].includes(STEP)) {
  console.error("LIVE_STEP must be control, boundary or all");
  process.exit(1);
}

const provider = new ethers.JsonRpcProvider(RPC_URL);
const refApp = new ethers.Interface(["function run(uint256 n)"]);
const CTX =
  "(uint256 chainId, address sender, uint64 nonce, uint64 gasLimit, uint256 maxFeePerGas, uint256 effectivePriorityFeePerGas, (address to, uint256 value, bytes data)[] calls, bytes payerData)";
const policyAbi = new ethers.Interface([
  `function previewWillPay(${CTX} ctx) view returns (bool allowed, string reason)`,
  "function maxCountPerSender() view returns (uint64)",
  "function maxGasLimitPerTx() view returns (uint64)",
  "function currentEpoch() view returns (uint256)",
  "function usedCount(uint256,address) view returns (uint64)",
  "function usedGasBudget(uint256,address) view returns (uint256)",
  "function poolStatus() view returns (bool healthy, uint256 locked, uint256 pendingWithdraw)",
]);
const registryAbi = new ethers.Interface(["function maxGasPriceOf(address) view returns (uint256)"]);

const readPolicy = async (fn, args = []) => {
  const raw = await provider.call({ to: POLICY, data: policyAbi.encodeFunctionData(fn, args) });
  const out = policyAbi.decodeFunctionResult(fn, raw);
  return out.length === 1 ? out[0] : out;
};

function mkTx(wallet, nonce, gasPrice, gasLimit, data) {
  return {
    chainId: CHAIN_ID,
    nonce,
    maxPriorityFeePerGas: 0n,
    maxFeePerGas: gasPrice,
    gasLimit,
    to: REFERENCE_APP,
    value: 0n,
    data,
    accessList: [],
    payer: POLICY,
    payerData: "0x",
  };
}

async function previewReason(sender, tx) {
  const ctx = {
    chainId: tx.chainId,
    sender,
    nonce: tx.nonce,
    gasLimit: tx.gasLimit,
    maxFeePerGas: tx.maxFeePerGas,
    effectivePriorityFeePerGas: 0n,
    calls: [{ to: tx.to, value: 0n, data: tx.data }],
    payerData: "0x",
  };
  const raw = await provider.call({
    from: sender,
    to: POLICY,
    data: policyAbi.encodeFunctionData("previewWillPay", [ctx]),
  });
  const [allowed, reason] = policyAbi.decodeFunctionResult("previewWillPay", raw);
  return { allowed, reason };
}

/** Estimate with the policy's gasLimit cap as the ceiling (a heavier willPay needs more than a 100k ceiling). */
async function estimateGasLimit(wallet, data, cap) {
  const estHex = await provider.send("eth_estimateGas", [
    {
      from: wallet.address,
      to: REFERENCE_APP,
      gas: ethers.toBeHex(cap),
      data,
      payer: POLICY,
      payerData: "0x",
    },
  ]);
  const est = (BigInt(estHex) * 150n) / 100n;
  const withFloor = est < 200000n ? 200000n : est;
  return cap !== 0n && withFloor > cap ? cap : withFloor;
}

async function sendOne(wallet, tx) {
  const balBefore = await provider.getBalance(wallet.address);
  const { raw } = signSponsoredTransaction(wallet, tx);
  const hash = await provider.send("eth_sendRawTransaction", [raw]);
  console.log("  sent:", `${EXPLORER_TX_BASE}${hash}`);
  const receipt = await provider.waitForTransaction(hash);
  if (!receipt) throw new Error(`No receipt for ${hash}`);
  const balAfter = await provider.getBalance(wallet.address);
  return {
    hash,
    receipt,
    balBefore,
    balAfter,
    paid: balBefore - balAfter,
    forensics: receiptForensics(receipt, POLICY),
  };
}

async function preflightChecks(gasPrice, cap) {
  const [healthy, locked, pending] = await readPolicy("poolStatus");
  const regCapRaw = await provider.call({
    to: SPONSOR_REGISTRY,
    data: registryAbi.encodeFunctionData("maxGasPriceOf", [POLICY]),
  });
  const registryCap = registryAbi.decodeFunctionResult("maxGasPriceOf", regCapRaw)[0];
  console.log("Policy pool: healthy =", healthy, "| locked =", ethers.formatEther(locked), "PROS | pending exit =", pending.toString());
  console.log("Registry gas-price cap:", registryCap.toString(), "| current gas price:", gasPrice.toString());
  if (locked === 0n) throw new Error("Policy has no locked balance in SponsorRegistry");
  if (pending !== 0n) throw new Error("Policy has a pending registry exit; sponsorship is stopped");
  if (registryCap < gasPrice) throw new Error("Registry gas-price cap is below the current gas price; the node would reject sponsored txs");
  return { healthy, lockedWei: locked.toString(), registryCapWei: registryCap.toString(), policyGasLimitCap: cap.toString() };
}

async function controlStep(gasPrice, cap, pool) {
  const keyB = process.env.PRIVATE_KEY_B;
  if (!keyB) throw new Error("Missing PRIVATE_KEY_B in .env");
  const wallet = new ethers.Wallet(keyB, provider);
  console.log("\n--- LIVE control: Account B, payer = GasGuardPolicy ---");
  const epoch = await readPolicy("currentEpoch");
  const countBefore = await readPolicy("usedCount", [epoch, wallet.address]);
  const data = refApp.encodeFunctionData("run", [1n]);
  const gasLimit = await estimateGasLimit(wallet, data, cap);
  const nonce = BigInt(await provider.getTransactionCount(wallet.address, "pending"));
  const tx = mkTx(wallet, nonce, gasPrice, gasLimit, data);
  const ok = await previewWillPay(provider, POLICY, wallet.address, tx);
  console.log("  gasLimit:", gasLimit.toString(), "| preflight willPay:", ok);
  if (!ok) throw new Error("GasGuardPolicy declined the control tx in preflight: " + JSON.stringify(await previewReason(wallet.address, tx)));

  const r = await sendOne(wallet, tx);
  const countAfter = await readPolicy("usedCount", [epoch, wallet.address]);
  console.log("  status:", r.receipt.status, "| B paid:", ethers.formatEther(r.paid), "PROS | policy logs:", r.forensics.sponsorLogCount);
  console.log("  usedCount(B):", countBefore.toString(), "->", countAfter.toString());

  const entry = {
    payer: POLICY,
    account: wallet.address,
    target: REFERENCE_APP,
    txHash: r.hash,
    explorer: `${EXPLORER_TX_BASE}${r.hash}`,
    gasLimit: gasLimit.toString(),
    preflightWillPay: ok,
    balanceBeforeWei: r.balBefore.toString(),
    balanceAfterWei: r.balAfter.toString(),
    senderGasPaidWei: r.paid.toString(),
    usedCountBefore: countBefore.toString(),
    usedCountAfter: countAfter.toString(),
    pool,
    ...r.forensics,
  };
  mergeEvidence("liveControlB", entry);
  if (r.receipt.status !== 1) throw new Error("Control tx did not succeed (status != 1). If gasUsed == gasLimit, willPay ran out of gas.");
  if (r.forensics.sponsorLogCount < 1) throw new Error("No log from GasGuardPolicy in the receipt: it was not the payer");
  if (r.paid !== 0n) throw new Error("Account B paid gas: the policy was not the payer");
  console.log("  OK: policy paid, B paid 0, count incremented.");
}

async function boundaryStep(gasPrice, cap, pool) {
  const keyA = process.env.PRIVATE_KEY_A;
  if (!keyA) throw new Error("Missing PRIVATE_KEY_A in .env");
  const wallet = new ethers.Wallet(keyA, provider);
  console.log("\n--- LIVE quota boundary: Account A, payer = GasGuardPolicy ---");
  const epoch = await readPolicy("currentEpoch");
  const maxCount = await readPolicy("maxCountPerSender");
  const data = refApp.encodeFunctionData("run", [1n]);
  const gasLimit = await estimateGasLimit(wallet, data, cap);
  const approved = [];

  // Fund check: the final declined tx is paid by the sender.
  const bal = await provider.getBalance(wallet.address);
  const need = gasLimit * gasPrice;
  if (bal < need) throw new Error(`Account A needs at least ${ethers.formatEther(need)} PROS for the declined tx; has ${ethers.formatEther(bal)}`);

  const maxLoops = Number(maxCount) + 2; // hard stop: never loop forever
  let boundary = null;
  for (let i = 0; i < maxLoops; i++) {
    const used = await readPolicy("usedCount", [epoch, wallet.address]);
    const usedBudget = await readPolicy("usedGasBudget", [epoch, wallet.address]);
    const nonce = BigInt(await provider.getTransactionCount(wallet.address, "pending"));
    const tx = mkTx(wallet, nonce, gasPrice, gasLimit, data);
    const { allowed, reason } = await previewReason(wallet.address, tx);
    console.log(`  attempt ${i + 1}: usedCount=${used} usedBudgetWei=${usedBudget} preview=${allowed ? "APPROVE" : "DECLINE (" + reason + ")"}`);

    if (allowed) {
      const r = await sendOne(wallet, tx);
      const after = await readPolicy("usedCount", [epoch, wallet.address]);
      const block = await provider.getBlockNumber();
      approved.push({
        txHash: r.hash,
        explorer: `${EXPLORER_TX_BASE}${r.hash}`,
        status: r.receipt.status,
        senderGasPaidWei: r.paid.toString(),
        usedCountBefore: used.toString(),
        usedCountAfter: after.toString(),
        readBlock: block,
        ...r.forensics,
      });
      if (r.receipt.status !== 1 || r.paid !== 0n || r.forensics.sponsorLogCount < 1) {
        throw new Error(`Approved tx ${r.hash} did not behave as sponsored (status ${r.receipt.status}, paid ${r.paid}); stop and inspect`);
      }
      continue;
    }

    // The policy now declines: this is the quota boundary. Send it for on-chain proof.
    console.log("  boundary reached; sending the declined tx (sender pays gas, status 0x0)");
    const usedBlock = await provider.getBlockNumber();
    const r = await sendOne(wallet, tx);
    const usedAfter = await readPolicy("usedCount", [epoch, wallet.address]);
    const afterBlock = await provider.getBlockNumber();
    boundary = {
      declineReason: reason,
      txHash: r.hash,
      explorer: `${EXPLORER_TX_BASE}${r.hash}`,
      status: r.receipt.status,
      senderGasPaidWei: r.paid.toString(),
      usedCountAtBoundary: used.toString(),
      usedCountAfterDeclinedTx: usedAfter.toString(),
      usedBudgetAtBoundaryWei: usedBudget.toString(),
      readBlockBefore: usedBlock,
      readBlockAfter: afterBlock,
      ...r.forensics,
      classification:
        "policy DECLINED: no policy log + usedCount unchanged + sender paid gas (status 0x0)",
    };
    if (r.forensics.sponsorLogCount !== 0 || usedAfter !== used) {
      throw new Error("Declined tx changed policy state or emitted a policy log; inspect before submitting");
    }
    break;
  }
  if (!boundary) throw new Error("Boundary not reached within the loop limit; check policy config");

  mergeEvidence("liveQuotaBoundaryA", {
    payer: POLICY,
    account: wallet.address,
    epoch: epoch.toString(),
    maxCountPerSender: maxCount.toString(),
    gasLimitUsedPerTx: gasLimit.toString(),
    approvedTxs: approved,
    declinedTx: boundary,
    pool,
  });
  console.log(`  OK: ${approved.length} approved txs, then declined (${boundary.declineReason}).`);
}

async function main() {
  const gasPrice = BigInt(await provider.send("eth_gasPrice", []));
  const cap = await readPolicy("maxGasLimitPerTx");
  const pool = await preflightChecks(gasPrice, cap);
  if (STEP === "control" || STEP === "all") await controlStep(gasPrice, cap, pool);
  if (STEP === "boundary" || STEP === "all") await boundaryStep(gasPrice, cap, pool);
  console.log("\nDone. Evidence merged into verification.json");
}

main().catch((err) => {
  console.error("\nFAILED:", err?.error?.message || err.message || err);
  process.exit(1);
});
