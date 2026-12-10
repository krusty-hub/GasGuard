import "dotenv/config";
import { ethers } from "ethers";

export const TX_TYPE = 0x53;
export const CHAIN_ID = 688689n;
// Defaults are the public Atlantic challenge contracts; override via .env for other deployments.
export const SPONSOR_REGISTRY =
  process.env.SPONSOR_REGISTRY || "0x6971878d08a820dcd2ac83a879752788ade4f6c5";
export const CHALLENGE_SPONSOR =
  process.env.PHAROS_CHALLENGE_SPONSOR || "0xfa219F1493D5ee63cEbC266327E40F0A299D431B";
export const REFERENCE_APP =
  process.env.PHAROS_REFERENCE_APP || "0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983";
export const EXPLORER_TX_BASE = "https://atlantic.pharosscan.xyz/tx/";

const rlpUint = (v) => (BigInt(v) === 0n ? "0x" : ethers.toBeHex(BigInt(v)));
const rlpAddr = (a) => (a ? ethers.getAddress(a).toLowerCase() : "0x");
const rlpAccessList = (list) =>
  (list || []).map(({ address, storageKeys }) => [
    rlpAddr(address),
    (storageKeys || []).map((k) => ethers.zeroPadValue(k, 32)),
  ]);

export function senderDigest(tx, payerData = "0x") {
  const payload = ethers.encodeRlp([
    rlpUint(tx.chainId),
    rlpUint(tx.nonce),
    rlpUint(tx.maxPriorityFeePerGas),
    rlpUint(tx.maxFeePerGas),
    rlpUint(tx.gasLimit),
    rlpAddr(tx.to),
    rlpUint(tx.value || 0n),
    ethers.hexlify(tx.data || "0x"),
    rlpAccessList(tx.accessList),
    rlpAddr(tx.payer),
    ethers.hexlify(payerData),
  ]);
  return ethers.keccak256(ethers.concat([new Uint8Array([TX_TYPE]), payload]));
}

export function signSponsoredTransaction(senderWallet, tx) {
  const payerData = ethers.getBytes(tx.payerData ?? "0x");
  const digest = senderDigest(tx, payerData);
  const sig = ethers.Signature.from(senderWallet.signingKey.sign(digest));

  const raw = ethers.concat([
    new Uint8Array([TX_TYPE]),
    ethers.encodeRlp([
      rlpUint(tx.chainId),
      rlpUint(tx.nonce),
      rlpUint(tx.maxPriorityFeePerGas),
      rlpUint(tx.maxFeePerGas),
      rlpUint(tx.gasLimit),
      rlpAddr(tx.to),
      rlpUint(tx.value || 0n),
      ethers.hexlify(tx.data || "0x"),
      rlpAccessList(tx.accessList),
      rlpAddr(tx.payer),
      ethers.hexlify(payerData),
      rlpUint(sig.yParity),
      rlpUint(sig.r),
      rlpUint(sig.s),
    ]),
  ]);

  return {
    raw: ethers.hexlify(raw),
    hash: ethers.keccak256(raw),
    sender: senderWallet.address,
    payer: tx.payer,
  };
}

export const WILLPAY_IFACE = new ethers.Interface([
  "function willPay((uint256 chainId, address sender, uint64 nonce, uint64 gasLimit, uint256 maxFeePerGas, uint256 effectivePriorityFeePerGas, (address to, uint256 value, bytes data)[] calls, bytes payerData) ctx) returns (bool)",
]);

export async function previewWillPay(provider, sponsorAddress, senderAddress, tx) {
  const ctx = {
    chainId: tx.chainId,
    sender: senderAddress,
    nonce: tx.nonce,
    gasLimit: tx.gasLimit,
    maxFeePerGas: tx.maxFeePerGas,
    effectivePriorityFeePerGas: tx.maxPriorityFeePerGas ?? 0n,
    calls: [{ to: tx.to, value: tx.value || 0n, data: tx.data || "0x" }],
    payerData: tx.payerData || "0x",
  };
  const ret = await provider.call({
    from: senderAddress,
    to: sponsorAddress,
    data: WILLPAY_IFACE.encodeFunctionData("willPay", [ctx]),
  });
  return WILLPAY_IFACE.decodeFunctionResult("willPay", ret)[0];
}
