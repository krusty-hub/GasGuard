// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ISponsor} from "./ISponsor.sol";
import {ISponsorRegistry} from "./ISponsorRegistry.sol";

/**
 * @title GasGuardPolicy
 * @notice Programmable, parallel-safe ISponsor policy contract for Pharos Atlantic (type 0x53).
 * @dev Enforces per-sender quotas, sharded global budget caps, minimum SponsorRegistry reserve,
 *      target+selector allowlists, blocklist, and emergency pause without serializing willPay().
 */
contract GasGuardPolicy is ISponsor, Ownable2Step, ReentrancyGuard {
    uint256 public constant NUM_BUCKETS = 16;

    ISponsorRegistry public immutable registry;

    bool public paused;
    uint256 public currentEpoch;

    uint64 public maxCountPerSender;
    uint256 public maxGasBudgetPerSender;
    uint256 public globalBucketBudgetCap;
    uint256 public minimumPoolReserve;
    uint64 public maxGasLimitPerTx;

    mapping(uint256 epoch => mapping(address sender => uint64)) public usedCount;
    mapping(uint256 epoch => mapping(address sender => uint256)) public usedGasBudget;
    mapping(uint256 epoch => mapping(uint256 bucket => uint256)) public bucketGasBudget;

    mapping(address target => mapping(bytes4 selector => bool)) public allowedTargets;
    mapping(address sender => bool) public blocked;

    event Sponsored(
        address indexed sender,
        uint64 indexed nonce,
        uint256 reservedWei,
        uint64 senderTxCount,
        uint256 senderGasBudgetUsed
    );
    event PausedUpdated(bool paused);
    event EpochAdvanced(uint256 indexed newEpoch);
    event QuotaConfigUpdated(
        uint64 maxCountPerSender,
        uint256 maxGasBudgetPerSender,
        uint256 globalBucketBudgetCap,
        uint256 minimumPoolReserve,
        uint64 maxGasLimitPerTx
    );
    event TargetAllowlistUpdated(address indexed target, bytes4 indexed selector, bool allowed);
    event SenderBlocklistUpdated(address indexed sender, bool isBlocked);
    event RegistryLocked(uint256 amount);
    event RegistryMaxGasPriceSet(uint256 maxGasPrice);
    event RegistryWithdrawRequested(uint256 amount);
    event RegistryWithdrawClaimed();
    event EthWithdrawn(address indexed to, uint256 amount);

    error ZeroAddress();
    error TransferFailed();

    /**
     * @param _registry Address of Pharos SponsorRegistry.
     * @param _maxCountPerSender Max sponsored txs per sender per epoch (0 = unlimited).
     * @param _maxGasBudgetPerSender Max worst-case wei per sender per epoch (0 = unlimited).
     * @param _globalBucketBudgetCap Max worst-case wei per shard bucket per epoch (0 = unlimited).
     * @param _minimumPoolReserve Minimum locked balance required in SponsorRegistry (0 = no floor).
     * @param _maxGasLimitPerTx Max gasLimit allowed per sponsored tx (0 = unlimited).
     */
    constructor(
        address _registry,
        uint64 _maxCountPerSender,
        uint256 _maxGasBudgetPerSender,
        uint256 _globalBucketBudgetCap,
        uint256 _minimumPoolReserve,
        uint64 _maxGasLimitPerTx
    ) Ownable(msg.sender) {
        if (_registry == address(0)) revert ZeroAddress();
        registry = ISponsorRegistry(_registry);
        maxCountPerSender = _maxCountPerSender;
        maxGasBudgetPerSender = _maxGasBudgetPerSender;
        globalBucketBudgetCap = _globalBucketBudgetCap;
        minimumPoolReserve = _minimumPoolReserve;
        maxGasLimitPerTx = _maxGasLimitPerTx;
    }

    receive() external payable {}

    /**
     * @inheritdoc ISponsor
     * @dev Declines by returning false (never reverts) so eth_call previews get a clean boolean.
     *      State writes and events are kept only when returning true.
     */
    function willPay(PaymentContext calldata ctx) external override returns (bool) {
        (bool ok, ) = _checkPolicy(ctx);
        if (!ok) return false;

        uint256 epoch = currentEpoch;
        uint256 worstWei = uint256(ctx.gasLimit) * ctx.maxFeePerGas;

        uint64 newCount = usedCount[epoch][msg.sender] + 1;
        uint256 newBudget = usedGasBudget[epoch][msg.sender] + worstWei;
        usedCount[epoch][msg.sender] = newCount;
        usedGasBudget[epoch][msg.sender] = newBudget;

        if (globalBucketBudgetCap != 0) {
            uint256 bucket = uint256(uint160(msg.sender)) % NUM_BUCKETS;
            bucketGasBudget[epoch][bucket] += worstWei;
        }

        emit Sponsored(msg.sender, ctx.nonce, worstWei, newCount, newBudget);
        return true;
    }

    /**
     * @notice Read-only preflight helper returning both approval status and decline reason.
     * @param ctx PaymentContext to evaluate.
     * @return allowed True if willPay would approve for msg.sender.
     * @return reason Empty string if allowed, otherwise short machine-readable reason.
     */
    function previewWillPay(PaymentContext calldata ctx)
        external
        view
        returns (bool allowed, string memory reason)
    {
        return _checkPolicy(ctx);
    }

    function _checkPolicy(PaymentContext calldata ctx)
        internal
        view
        returns (bool, string memory)
    {
        if (paused) return (false, "Paused");
        if (ctx.sender != msg.sender) return (false, "SenderMismatch");
        if (ctx.chainId != block.chainid) return (false, "ChainIdMismatch");
        if (blocked[msg.sender]) return (false, "Blocked");
        if (maxGasLimitPerTx != 0 && ctx.gasLimit > maxGasLimitPerTx) {
            return (false, "GasLimitExceeded");
        }
        if (ctx.calls.length == 0) return (false, "NoCalls");

        for (uint256 i = 0; i < ctx.calls.length; i++) {
            bytes4 sel = ctx.calls[i].data.length >= 4
                ? bytes4(ctx.calls[i].data[:4])
                : bytes4(0);
            if (!allowedTargets[ctx.calls[i].to][sel]) {
                return (false, "TargetNotAllowed");
            }
        }

        if (minimumPoolReserve != 0) {
            if (registry.lockedBalanceOf(address(this)) < minimumPoolReserve) {
                return (false, "PoolBelowReserve");
            }
        }

        uint256 epoch = currentEpoch;
        if (maxCountPerSender != 0 && usedCount[epoch][msg.sender] + 1 > maxCountPerSender) {
            return (false, "CountQuotaExceeded");
        }

        uint256 worstWei = uint256(ctx.gasLimit) * ctx.maxFeePerGas;
        if (
            maxGasBudgetPerSender != 0
                && usedGasBudget[epoch][msg.sender] + worstWei > maxGasBudgetPerSender
        ) {
            return (false, "GasBudgetExceeded");
        }

        if (globalBucketBudgetCap != 0) {
            uint256 bucket = uint256(uint160(msg.sender)) % NUM_BUCKETS;
            if (bucketGasBudget[epoch][bucket] + worstWei > globalBucketBudgetCap) {
                return (false, "GlobalBucketExceeded");
            }
        }

        return (true, "");
    }

    // -------------------------------------------------------------------------
    // Admin / Policy Configuration
    // -------------------------------------------------------------------------

    function setPaused(bool _paused) external onlyOwner {
        paused = _paused;
        emit PausedUpdated(_paused);
    }

    function advanceEpoch() external onlyOwner {
        currentEpoch += 1;
        emit EpochAdvanced(currentEpoch);
    }

    function setQuotaConfig(
        uint64 _maxCountPerSender,
        uint256 _maxGasBudgetPerSender,
        uint256 _globalBucketBudgetCap,
        uint256 _minimumPoolReserve,
        uint64 _maxGasLimitPerTx
    ) external onlyOwner {
        maxCountPerSender = _maxCountPerSender;
        maxGasBudgetPerSender = _maxGasBudgetPerSender;
        globalBucketBudgetCap = _globalBucketBudgetCap;
        minimumPoolReserve = _minimumPoolReserve;
        maxGasLimitPerTx = _maxGasLimitPerTx;
        emit QuotaConfigUpdated(
            _maxCountPerSender,
            _maxGasBudgetPerSender,
            _globalBucketBudgetCap,
            _minimumPoolReserve,
            _maxGasLimitPerTx
        );
    }

    function setAllowedTarget(address target, bytes4 selector, bool allowed) external onlyOwner {
        allowedTargets[target][selector] = allowed;
        emit TargetAllowlistUpdated(target, selector, allowed);
    }

    function setBlocked(address sender, bool isBlocked) external onlyOwner {
        blocked[sender] = isBlocked;
        emit SenderBlocklistUpdated(sender, isBlocked);
    }

    // -------------------------------------------------------------------------
    // SponsorRegistry Management
    // -------------------------------------------------------------------------

    function lockToRegistry() external payable onlyOwner nonReentrant {
        registry.lock{value: msg.value}();
        emit RegistryLocked(msg.value);
    }

    function setRegistryMaxGasPrice(uint256 maxGasPrice) external onlyOwner {
        registry.setMaxGasPrice(maxGasPrice);
        emit RegistryMaxGasPriceSet(maxGasPrice);
    }

    function requestRegistryWithdraw(uint256 amount) external onlyOwner nonReentrant {
        registry.withdraw(amount);
        emit RegistryWithdrawRequested(amount);
    }

    function claimRegistryWithdraw() external onlyOwner nonReentrant {
        registry.claim();
        emit RegistryWithdrawClaimed();
    }

    function withdrawETH(address payable to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit EthWithdrawn(to, amount);
    }
}
