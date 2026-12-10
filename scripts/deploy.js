const { ethers } = require("hardhat");
require("dotenv").config();

const SPONSOR_REGISTRY = process.env.SPONSOR_REGISTRY || "0x6971878d08a820dcd2ac83a879752788ade4f6c5";
const REFERENCE_APP = process.env.PHAROS_REFERENCE_APP || "0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983";

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deploying GasGuardPolicy with:", deployer.address);

  // Policy parameters (all configurable later by the owner via setQuotaConfig).
  const maxCountPerSender = 5n;                              // sponsored txs per sender per epoch
  const maxGasBudgetPerSender = ethers.parseEther("0.01");   // worst-case wei per sender per epoch
  const shardBudgetCap = ethers.parseEther("0.1");           // worst-case wei per shard (sender mod 16)
  const minimumPoolReserve = ethers.parseEther(process.env.MIN_POOL_RESERVE_PROS || "0"); // poolStatus() floor
  const maxGasLimitPerTx = 300000n;                          // cap on ctx.gasLimit

  const Policy = await ethers.getContractFactory("GasGuardPolicy");
  const policy = await Policy.deploy(
    SPONSOR_REGISTRY,
    maxCountPerSender,
    maxGasBudgetPerSender,
    shardBudgetCap,
    minimumPoolReserve,
    maxGasLimitPerTx
  );
  await policy.waitForDeployment();
  const addr = await policy.getAddress();
  console.log("GasGuardPolicy deployed to:", addr);

  // Allowlist ReferenceApp.run(uint256)
  const runSelector = ethers.id("run(uint256)").slice(0, 10);
  const tx = await policy.setAllowedTarget(REFERENCE_APP, runSelector, true);
  await tx.wait();
  console.log("Allowlisted ReferenceApp.run(uint256):", runSelector);

  console.log("\nNext steps:");
  console.log(`  1. Add to .env:  GASGUARD_POLICY_ADDRESS=${addr}`);
  console.log("  2. Verify source on https://atlantic.pharosscan.xyz (npx hardhat flatten contracts/GasGuardPolicy.sol)");
  console.log("  3. npm run verify:preflight   # exact-edge boundaries against this deployment (no gas)");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
