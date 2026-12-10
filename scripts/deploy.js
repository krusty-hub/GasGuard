const { ethers } = require("hardhat");

const SPONSOR_REGISTRY = "0x6971878d08a820dcd2ac83a879752788ade4f6c5";
const REFERENCE_APP = "0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983";

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deploying GasGuardPolicy with:", deployer.address);

  const maxCountPerSender = 5n;
  const maxGasBudgetPerSender = ethers.parseEther("0.01"); // 0.01 PROS
  const globalBucketBudgetCap = ethers.parseEther("0.1");  // 0.1 PROS per shard
  const minimumPoolReserve = ethers.parseEther("0");       // 0 until funded
  const maxGasLimitPerTx = 300000n;

  const Policy = await ethers.getContractFactory("GasGuardPolicy");
  const policy = await Policy.deploy(
    SPONSOR_REGISTRY,
    maxCountPerSender,
    maxGasBudgetPerSender,
    globalBucketBudgetCap,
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
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
