import fs from "node:fs";

const FILE = process.env.EVIDENCE_FILE || "verification.json";

/** Merge one evidence entry into verification.json without clobbering entries from other scripts. */
export function mergeEvidence(key, value) {
  let current = {};
  if (fs.existsSync(FILE)) {
    try {
      current = JSON.parse(fs.readFileSync(FILE, "utf8"));
    } catch {
      current = {};
    }
  }
  current[key] = value;
  fs.writeFileSync(FILE, JSON.stringify(current, null, 2) + "\n");
  return FILE;
}

/** Summarise a receipt for forensics: type, status, who paid, and which logs the sponsor emitted. */
export function receiptForensics(receipt, sponsorAddress) {
  const logs = receipt.logs || [];
  const sponsorLogs = logs.filter(
    (l) => l.address.toLowerCase() === sponsorAddress.toLowerCase()
  );
  return {
    receiptType: receipt.type,
    receiptStatus: receipt.status,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed?.toString(),
    totalLogs: logs.length,
    sponsorLogCount: sponsorLogs.length,
    sponsorLogTopic0s: sponsorLogs.map((l) => l.topics[0]),
  };
}
