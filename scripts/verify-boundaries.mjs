import "dotenv/config";
import { ethers } from "ethers";
import { mergeEvidence, receiptForensics } from "./evidence.mjs";
import {
  CHAIN_ID,
  CHALLENGE_SPONSOR,
  REFERENCE_APP,
  EXPLORER_TX_BASE,
  signSponsoredTransaction,
  previewWillPay,
} from "./pharos0x53.mjs";

const RPC_URL = process.env.PHAROS_RPC_URL || "https://atlantic.dplabs-internal.com";
const KEY_A = process.env.PRIVATE_KEY_A;
const KEY_C = process.env.PRIVATE_KEY_C;

if (!KEY_A || !KEY_C) {
  console.error("Missing PRIVATE_KEY_A or PRIVATE_KEY_C in .env");
  process.exit(1);
}

const provider = new ethers.JsonRpcProvider(RPC_URL);
const walletA = new ethers.Wallet(KEY_A, provider);
const walletC = new ethers.Wallet(KEY_C, provider);
const refApp = new ethers.Interface(["function run(uint256 n)"]);
const sponsorAbi = new ethers.Interface([
  "function remainingBudgetWei(address) view returns (uint256)",
]);

async function readRemainingBudget(addr) {
  const res = await provider.call({
    to: CHALLENGE_SPONSOR,
    data: sponsorAbi.encodeFunctionData("remainingBudgetWei", [addr]),
  });
  return sponsorAbi.decodeFunctionResult("remainingBudgetWei", res)[0];
}

async function main() {
  const gasPrice = BigInt(await provider.send("eth_gasPrice", []));
  const results = {};

  // Boundary 1: Account C (0 PROS budget) -> willPay declines -> status 0x0, C pays gas
  console.log("\n--- Boundary 1: Zero-Budget Rejection (Account C) ---");
  const cBudget = await readRemainingBudget(walletC.address);
  console.log("Account C remainingBudgetWei:", cBudget.toString());
  const cData = refApp.encodeFunctionData("run", [1n]);
  const cTx = {
    chainId: CHAIN_ID,
    nonce: BigInt(await provider.getTransactionCount(walletC.address, "pending")),
    maxPriorityFeePerGas: 0n,
    maxFeePerGas: gasPrice,
    gasLimit: 80000n,
    to: REFERENCE_APP,
    value: 0n,
    data: cData,
    accessList: [],
    payer: CHALLENGE_SPONSOR,
    payerData: "0x",
  };
  const cWillPay = await previewWillPay(provider, CHALLENGE_SPONSOR, walletC.address, cTx);
  console.log("Preflight willPay for C:", cWillPay);
  const cBalBefore = await provider.getBalance(walletC.address);
  const { raw: cRaw } = signSponsoredTransaction(walletC, cTx);
  const cHash = await provider.send("eth_sendRawTransaction", [cRaw]);
  const cReceipt = await provider.waitForTransaction(cHash);
  const cBalAfter = await provider.getBalance(walletC.address);
  console.log("TX:", `${EXPLORER_TX_BASE}${cHash}`, "status:", cReceipt.status);
  console.log("Account C paid gas:", ethers.formatEther(cBalBefore - cBalAfter), "PROS");

  results.boundary1_zeroBudgetDecline = {
    account: walletC.address,
    remainingBudgetWei: cBudget.toString(),
    preflightWillPay: cWillPay,
    txHash: cHash,
    explorer: `${EXPLORER_TX_BASE}${cHash}`,
    receiptStatus: cReceipt.status,
    senderGasPaidWei: (cBalBefore - cBalAfter).toString(),
    ...receiptForensics(cReceipt, CHALLENGE_SPONSOR),
    classification:
      "sponsor DECLINED: no sponsor log + budget unchanged + sender paid gas (status 0x0)",
  };

  // Boundary 2: Account A calls ReferenceApp.run(0) -> willPay approves, target reverts, quota still spent
  console.log("\n--- Boundary 2: Approved Call Target Revert Still Consumes Quota (Account A) ---");
  const blockBefore = await provider.getBlockNumber();
  const aBudgetBefore = await readRemainingBudget(walletA.address);
  const aBalBefore = await provider.getBalance(walletA.address);
  const aData = refApp.encodeFunctionData("run", [0n]);
  const aTx = {
    chainId: CHAIN_ID,
    nonce: BigInt(await provider.getTransactionCount(walletA.address, "pending")),
    maxPriorityFeePerGas: 0n,
    maxFeePerGas: gasPrice,
    gasLimit: 120000n,
    to: REFERENCE_APP,
    value: 0n,
    data: aData,
    accessList: [],
    payer: CHALLENGE_SPONSOR,
    payerData: "0x",
  };
  const aWillPay = await previewWillPay(provider, CHALLENGE_SPONSOR, walletA.address, aTx);
  console.log("Preflight willPay for A:", aWillPay);
  const { raw: aRaw } = signSponsoredTransaction(walletA, aTx);
  const aHash = await provider.send("eth_sendRawTransaction", [aRaw]);
  const aReceipt = await provider.waitForTransaction(aHash);
  const blockAfter = await provider.getBlockNumber();
  const aBudgetAfter = await readRemainingBudget(walletA.address);
  const aBalAfter = await provider.getBalance(walletA.address);
  console.log("TX:", `${EXPLORER_TX_BASE}${aHash}`, "status:", aReceipt.status);
  console.log("Account A budget before:", aBudgetBefore.toString(), "at block", blockBefore);
  console.log("Account A budget after :", aBudgetAfter.toString(), "at block", blockAfter);
  console.log("Account A paid gas     :", ethers.formatEther(aBalBefore - aBalAfter), "PROS");

  results.boundary2_approvedTargetRevert = {
    account: walletA.address,
    blockBefore,
    blockAfter,
    remainingBudgetBeforeWei: aBudgetBefore.toString(),
    remainingBudgetAfterWei: aBudgetAfter.toString(),
    preflightWillPay: aWillPay,
    txHash: aHash,
    explorer: `${EXPLORER_TX_BASE}${aHash}`,
    receiptStatus: aReceipt.status,
    senderGasPaidWei: (aBalBefore - aBalAfter).toString(),
    ...receiptForensics(aReceipt, CHALLENGE_SPONSOR),
    classification:
      "sponsor APPROVED, target reverted: sponsor log present + budget reduced + sender paid 0",
  };

  for (const [k, v] of Object.entries(results)) mergeEvidence(k, v);
  console.log("\nMerged boundary evidence into verification.json");
}

main().catch((err) => {
  console.error(err?.error?.message || err.message || err);
  process.exit(1);
});
