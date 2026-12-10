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
 * @dev Enforces per-sender quotas, per-shard budget caps, target+selector allowlists, blocklist,
 *      call-count bound and emergency pause. Follows the Atlantic policy rules: willPay() is
 *      deterministic (no timestamp/number/blockhash), makes NO external calls, and only writes
 *      per-sender slots plus one of NUM_SHARDS shard slots.
 *
 *      Pool health (SponsorRegistry locked balance vs. a reserve floor) is intentionally NOT checked
 *      inside willPay() because reading another contract is an external call. Use poolStatus() from
 *      off-chain preflight / monitoring instead.
 */
contract GasGuardPolicy is ISponsor, Ownable2Step, ReentrancyGuard {
    uint256 public constant NUM_SHARDS = 16;
    uint256 public constant MAX_CALLS = 8;

    ISponsorRegistry public immutable registry;

    bool public paused;
    uint256 public currentEpoch;

    uint64 public maxCountPerSender;
    uint256 public maxGasBudgetPerSender;
    uint256 public shardBudgetCap;
    uint256 public minimumPoolReserve;
    uint64 public maxGasLimitPerTx;

    mapping(uint256 epoch => mapping(address sender => uint64)) public usedCount;
    mapping(uint256 epoch => mapping(address sender => uint256)) public usedGasBudget;
    mapping(uint256 epoch => mapping(uint256 shard => uint256)) public shardGasBudget;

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
        uint256 shardBudgetCap,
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
     * @param _shardBudgetCap Max worst-case wei per shard (sender address mod NUM_SHARDS) per epoch (0 = unlimited).
     * @param _minimumPoolReserve Reserve floor used by poolStatus() (off-chain health signal; not enforced in willPay).
     * @param _maxGasLimitPerTx Max gasLimit allowed per sponsored tx (0 = unlimited).
     */
    constructor(
        address _registry,
        uint64 _maxCountPerSender,
        uint256 _maxGasBudgetPerSender,
        uint256 _shardBudgetCap,
        uint256 _minimumPoolReserve,
        uint64 _maxGasLimitPerTx
    ) Ownable(msg.sender) {
        if (_registry == address(0)) revert ZeroAddress();
        registry = ISponsorRegistry(_registry);
        maxCountPerSender = _maxCountPerSender;
        maxGasBudgetPerSender = _maxGasBudgetPerSender;
        shardBudgetCap = _shardBudgetCap;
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

        if (shardBudgetCap != 0) {
            uint256 shard = uint256(uint160(msg.sender)) % NUM_SHARDS;
            shardGasBudget[epoch][shard] += worstWei;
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
        if (ctx.calls.length > MAX_CALLS) return (false, "TooManyCalls");

        for (uint256 i = 0; i < ctx.calls.length; i++) {
            bytes4 sel = ctx.calls[i].data.length >= 4
                ? bytes4(ctx.calls[i].data[:4])
                : bytes4(0);
            if (!allowedTargets[ctx.calls[i].to][sel]) {
                return (false, "TargetNotAllowed");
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

        if (shardBudgetCap != 0) {
            uint256 shard = uint256(uint160(msg.sender)) % NUM_SHARDS;
            if (shardGasBudget[epoch][shard] + worstWei > shardBudgetCap) {
                return (false, "ShardBudgetExceeded");
            }
        }

        return (true, "");
    }

    /**
     * @notice Off-chain pool health signal (NOT used by willPay, which must make no external calls).
     * @return healthy True if locked balance >= minimumPoolReserve and no withdrawal is pending.
     * @return locked Locked balance of this contract in SponsorRegistry.
     * @return pendingWithdraw Amount currently exiting (non-zero means sponsorship is stopped).
     */
    function poolStatus()
        external
        view
        returns (bool healthy, uint256 locked, uint256 pendingWithdraw)
    {
        locked = registry.lockedBalanceOf(address(this));
        (pendingWithdraw, ) = registry.withdrawalOf(address(this));
        healthy = locked >= minimumPoolReserve && pendingWithdraw == 0;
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
        uint256 _shardBudgetCap,
        uint256 _minimumPoolReserve,
        uint64 _maxGasLimitPerTx
    ) external onlyOwner {
        maxCountPerSender = _maxCountPerSender;
        maxGasBudgetPerSender = _maxGasBudgetPerSender;
        shardBudgetCap = _shardBudgetCap;
        minimumPoolReserve = _minimumPoolReserve;
        maxGasLimitPerTx = _maxGasLimitPerTx;
        emit QuotaConfigUpdated(
            _maxCountPerSender,
            _maxGasBudgetPerSender,
            _shardBudgetCap,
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
