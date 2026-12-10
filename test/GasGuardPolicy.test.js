const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("GasGuardPolicy", function () {
  const CHAIN_ID = 688689n;
  const SELECTOR_RUN = "0xa1b2c3d4";
  const MAX_COUNT = 2n;
  const MAX_GAS_BUDGET = ethers.parseEther("0.01"); // 0.01 PROS
  const SHARD_CAP = ethers.parseEther("0.015");
  const MIN_RESERVE = ethers.parseEther("1");
  const MAX_GAS_LIMIT = 200000n;

  let owner, userB, userC, target, other;
  let registry, policy;

  function makeCtx(sender, overrides = {}) {
    return {
      chainId: CHAIN_ID,
      sender,
      nonce: 0n,
      gasLimit: 50000n,
      maxFeePerGas: ethers.parseUnits("10", "gwei"), // 50000 * 10 gwei = 0.0005 PROS
      effectivePriorityFeePerGas: 0n,
      calls: [
        {
          to: target.address,
          value: 0n,
          data: SELECTOR_RUN + "0000000000000000000000000000000000000000000000000000000000000001",
        },
      ],
      payerData: "0x",
      ...overrides,
    };
  }

  beforeEach(async function () {
    [owner, userB, userC, target, other] = await ethers.getSigners();

    const Registry = await ethers.getContractFactory("MockSponsorRegistry");
    registry = await Registry.deploy();

    const Policy = await ethers.getContractFactory("GasGuardPolicy");
    policy = await Policy.deploy(
      await registry.getAddress(),
      MAX_COUNT,
      MAX_GAS_BUDGET,
      SHARD_CAP,
      MIN_RESERVE,
      MAX_GAS_LIMIT
    );

    await policy.setAllowedTarget(target.address, SELECTOR_RUN, true);
    await policy.lockToRegistry({ value: ethers.parseEther("2") });
  });

  it("matches the exact Pharos willPay selector 0x1e0cf379", async function () {
    const fragment = policy.interface.getFunction("willPay");
    expect(fragment.selector).to.equal("0x1e0cf379");
  });

  it("approves valid sponsored tx and emits Sponsored", async function () {
    const ctx = makeCtx(userB.address);
    const [allowed, reason] = await policy.connect(userB).previewWillPay(ctx);
    expect(allowed).to.equal(true);
    expect(reason).to.equal("");

    const worstWei = ctx.gasLimit * ctx.maxFeePerGas;
    await expect(policy.connect(userB).willPay(ctx))
      .to.emit(policy, "Sponsored")
      .withArgs(userB.address, 0n, worstWei, 1n, worstWei);

    expect(await policy.usedCount(0n, userB.address)).to.equal(1n);
    expect(await policy.usedGasBudget(0n, userB.address)).to.equal(worstWei);
  });

  it("enforces exact per-sender count limit and rejects limit+1", async function () {
    const ctx = makeCtx(userB.address);
    await policy.connect(userB).willPay(ctx);
    await policy.connect(userB).willPay(ctx);

    const [allowed, reason] = await policy.connect(userB).previewWillPay(ctx);
    expect(allowed).to.equal(false);
    expect(reason).to.equal("CountQuotaExceeded");
    expect(await policy.connect(userB).willPay.staticCall(ctx)).to.equal(false);
  });

  it("enforces exact per-sender gas budget and rejects limit+1", async function () {
    await policy.setQuotaConfig(0n, MAX_GAS_BUDGET, 0n, MIN_RESERVE, MAX_GAS_LIMIT);
    const exactCtx = makeCtx(userB.address, {
      gasLimit: 100000n,
      maxFeePerGas: ethers.parseUnits("100", "gwei"), // 0.01 PROS exact
    });
    expect(await policy.connect(userB).willPay.staticCall(exactCtx)).to.equal(true);
    await policy.connect(userB).willPay(exactCtx);

    const overCtx = makeCtx(userB.address, {
      gasLimit: 1n,
      maxFeePerGas: 1n,
    });
    const [allowed, reason] = await policy.connect(userB).previewWillPay(overCtx);
    expect(allowed).to.equal(false);
    expect(reason).to.equal("GasBudgetExceeded");
  });

  it("resets quotas on advanceEpoch", async function () {
    const ctx = makeCtx(userB.address);
    await policy.connect(userB).willPay(ctx);
    await policy.connect(userB).willPay(ctx);
    expect(await policy.connect(userB).willPay.staticCall(ctx)).to.equal(false);

    await policy.advanceEpoch();
    expect(await policy.currentEpoch()).to.equal(1n);
    expect(await policy.connect(userB).willPay.staticCall(ctx)).to.equal(true);
  });

  it("enforces per-shard budget cap", async function () {
    await policy.setQuotaConfig(0n, 0n, ethers.parseEther("0.0005"), MIN_RESERVE, MAX_GAS_LIMIT);
    const ctx = makeCtx(userB.address);
    await policy.connect(userB).willPay(ctx);

    const [allowed, reason] = await policy.connect(userB).previewWillPay(ctx);
    expect(allowed).to.equal(false);
    expect(reason).to.equal("ShardBudgetExceeded");
  });

  it("does not depend on pool reserve inside willPay (no external call)", async function () {
    // Reserve floor is an off-chain signal only: even with an unreachable floor, willPay still approves.
    await policy.setQuotaConfig(MAX_COUNT, MAX_GAS_BUDGET, SHARD_CAP, ethers.parseEther("5"), MAX_GAS_LIMIT);
    const ctx = makeCtx(userB.address);
    const [allowed, reason] = await policy.connect(userB).previewWillPay(ctx);
    expect(allowed).to.equal(true);
    expect(reason).to.equal("");
  });

  it("poolStatus reports reserve health and pending withdrawals", async function () {
    let [healthy, locked, pending] = await policy.poolStatus();
    expect(healthy).to.equal(true); // 2 PROS locked >= 1 PROS floor
    expect(locked).to.equal(ethers.parseEther("2"));
    expect(pending).to.equal(0n);

    await policy.setQuotaConfig(MAX_COUNT, MAX_GAS_BUDGET, SHARD_CAP, ethers.parseEther("5"), MAX_GAS_LIMIT);
    [healthy] = await policy.poolStatus();
    expect(healthy).to.equal(false); // below floor

    await policy.setQuotaConfig(MAX_COUNT, MAX_GAS_BUDGET, SHARD_CAP, MIN_RESERVE, MAX_GAS_LIMIT);
    await policy.requestRegistryWithdraw(ethers.parseEther("2"));
    [healthy, locked, pending] = await policy.poolStatus();
    expect(healthy).to.equal(false); // exiting
    expect(pending).to.equal(ethers.parseEther("2"));
  });

  it("enforces target and selector allowlist", async function () {
    const badTargetCtx = makeCtx(userB.address, {
      calls: [{ to: other.address, value: 0n, data: SELECTOR_RUN }],
    });
    let [allowed, reason] = await policy.connect(userB).previewWillPay(badTargetCtx);
    expect(allowed).to.equal(false);
    expect(reason).to.equal("TargetNotAllowed");

    const emptyDataCtx = makeCtx(userB.address, {
      calls: [{ to: target.address, value: 0n, data: "0x" }],
    });
    [allowed, reason] = await policy.connect(userB).previewWillPay(emptyDataCtx);
    expect(allowed).to.equal(false);
    expect(reason).to.equal("TargetNotAllowed");
  });

  it("enforces pause, blocklist, sender match, chainId, and gasLimit", async function () {
    const ctx = makeCtx(userB.address);

    await policy.setPaused(true);
    expect((await policy.connect(userB).previewWillPay(ctx))[1]).to.equal("Paused");
    await policy.setPaused(false);

    await policy.setBlocked(userB.address, true);
    expect((await policy.connect(userB).previewWillPay(ctx))[1]).to.equal("Blocked");
    await policy.setBlocked(userB.address, false);

    const spoofCtx = makeCtx(userB.address);
    expect((await policy.connect(userC).previewWillPay(spoofCtx))[1]).to.equal("SenderMismatch");

    const badChain = makeCtx(userB.address, { chainId: 1n });
    expect((await policy.connect(userB).previewWillPay(badChain))[1]).to.equal("ChainIdMismatch");

    const overGas = makeCtx(userB.address, { gasLimit: MAX_GAS_LIMIT + 1n });
    expect((await policy.connect(userB).previewWillPay(overGas))[1]).to.equal("GasLimitExceeded");
  });

  it("enforces exact gasLimit cap: cap passes, cap+1 fails", async function () {
    const atCap = makeCtx(userB.address, { gasLimit: MAX_GAS_LIMIT, maxFeePerGas: 1n });
    expect((await policy.connect(userB).previewWillPay(atCap))[0]).to.equal(true);
    const overCap = makeCtx(userB.address, { gasLimit: MAX_GAS_LIMIT + 1n, maxFeePerGas: 1n });
    expect((await policy.connect(userB).previewWillPay(overCap))[1]).to.equal("GasLimitExceeded");
  });

  it("enforces exact single-tx gas budget: budget passes, budget+1 fails", async function () {
    // worstWei == MAX_GAS_BUDGET exactly (100000 * 100 gwei = 0.01 PROS)
    const exact = makeCtx(userB.address, { gasLimit: 100000n, maxFeePerGas: ethers.parseUnits("100", "gwei") });
    expect((await policy.connect(userB).previewWillPay(exact))[0]).to.equal(true);
    const plusOne = makeCtx(userB.address, { gasLimit: 100000n, maxFeePerGas: ethers.parseUnits("100", "gwei") + 1n });
    expect((await policy.connect(userB).previewWillPay(plusOne))[1]).to.equal("GasBudgetExceeded");
  });

  it("declines a multi-call tx if any call is not allowlisted, and bounds call count", async function () {
    const good = { to: target.address, value: 0n, data: SELECTOR_RUN + "00".repeat(32) };
    const bad = { to: other.address, value: 0n, data: SELECTOR_RUN };

    const mixed = makeCtx(userB.address, { calls: [good, bad] });
    expect((await policy.connect(userB).previewWillPay(mixed))[1]).to.equal("TargetNotAllowed");

    const allGood = makeCtx(userB.address, { calls: [good, good] });
    expect((await policy.connect(userB).previewWillPay(allGood))[0]).to.equal(true);

    const atMax = makeCtx(userB.address, { calls: Array(8).fill(good) });
    expect((await policy.connect(userB).previewWillPay(atMax))[0]).to.equal(true);
    const overMax = makeCtx(userB.address, { calls: Array(9).fill(good) });
    expect((await policy.connect(userB).previewWillPay(overMax))[1]).to.equal("TooManyCalls");
    expect(await policy.connect(userB).willPay.staticCall(overMax)).to.equal(false);
  });

  it("returns false (never reverts) for an empty call list", async function () {
    const ctx = makeCtx(userB.address, { calls: [] });
    expect(await policy.connect(userB).willPay.staticCall(ctx)).to.equal(false);
    expect((await policy.connect(userB).previewWillPay(ctx))[1]).to.equal("NoCalls");
  });

  it("keeps per-sender quotas independent", async function () {
    const ctxB = makeCtx(userB.address);
    const ctxC = makeCtx(userC.address);
    await policy.connect(userB).willPay(ctxB);
    await policy.connect(userB).willPay(ctxB);
    expect(await policy.connect(userB).willPay.staticCall(ctxB)).to.equal(false);
    expect(await policy.connect(userC).willPay.staticCall(ctxC)).to.equal(true);
  });

  it("enforces Ownable2Step and admin-only functions", async function () {
    await expect(policy.connect(userB).setPaused(true)).to.be.reverted;
    await policy.transferOwnership(other.address);
    expect(await policy.owner()).to.equal(owner.address);
    await policy.connect(other).acceptOwnership();
    expect(await policy.owner()).to.equal(other.address);
  });
});
