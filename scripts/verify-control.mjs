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
const KEY_B = process.env.PRIVATE_KEY_B;

if (!KEY_B) {
  console.error("Missing PRIVATE_KEY_B in .env");
  process.exit(1);
}

const provider = new ethers.JsonRpcProvider(RPC_URL);
const walletB = new ethers.Wallet(KEY_B, provider);
const refApp = new ethers.Interface(["function run(uint256 n)"]);

async function main() {
  const balBefore = await provider.getBalance(walletB.address);
  const gasPrice = BigInt(await provider.send("eth_gasPrice", []));
  const nonce = BigInt(await provider.getTransactionCount(walletB.address, "pending"));
  const data = refApp.encodeFunctionData("run", [1n]);

  const estHex = await provider.send("eth_estimateGas", [
    {
      from: walletB.address,
      to: REFERENCE_APP,
      gas: "0x186a0",
      data,
      payer: CHALLENGE_SPONSOR,
      payerData: "0x",
    },
  ]);
  const gasLimit = (BigInt(estHex) * 120n) / 100n;

  const tx = {
    chainId: CHAIN_ID,
    nonce,
    maxPriorityFeePerGas: 0n,
    maxFeePerGas: gasPrice,
    gasLimit,
    to: REFERENCE_APP,
    value: 0n,
    data,
    accessList: [],
    payer: CHALLENGE_SPONSOR,
    payerData: "0x",
  };

  const willPayOk = await previewWillPay(provider, CHALLENGE_SPONSOR, walletB.address, tx);
  console.log("Account B:", walletB.address);
  console.log("Preflight willPay:", willPayOk);
  if (!willPayOk) {
    throw new Error("ChallengeSponsor declined Account B control tx in preflight");
  }

  const { raw, hash } = signSponsoredTransaction(walletB, tx);
  const sentHash = await provider.send("eth_sendRawTransaction", [raw]);
  console.log("Control TX sent:", sentHash);
  console.log("Explorer:", `${EXPLORER_TX_BASE}${sentHash}`);

  const receipt = await provider.waitForTransaction(sentHash);
  const balAfter = await provider.getBalance(walletB.address);
  console.log("Status:", receipt.status === 1 ? "0x1 (SUCCESS)" : "0x0 (FAILED)");
  console.log("Account B balance before:", ethers.formatEther(balBefore), "PROS");
  console.log("Account B balance after :", ethers.formatEther(balAfter), "PROS");
  console.log("Account B gas paid      :", ethers.formatEther(balBefore - balAfter), "PROS");

  const file = mergeEvidence("controlB", {
    account: walletB.address,
    sponsor: CHALLENGE_SPONSOR,
    target: REFERENCE_APP,
    preflightWillPay: willPayOk,
    txHash: sentHash,
    explorer: `${EXPLORER_TX_BASE}${sentHash}`,
    balanceBeforeWei: balBefore.toString(),
    balanceAfterWei: balAfter.toString(),
    senderGasPaidWei: (balBefore - balAfter).toString(),
    ...receiptForensics(receipt, CHALLENGE_SPONSOR),
  });
  console.log("Wrote", file, "(key: controlB)");
}

main().catch((err) => {
  console.error(err?.error?.message || err.message || err);
  process.exit(1);
});
