// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

/**
 * @title ISponsorRegistry
 * @notice Minimal interface for Pharos Atlantic SponsorRegistry (0x6971878d08a820dcd2ac83a879752788ade4f6c5).
 */
interface ISponsorRegistry {
    function lock() external payable;
    function lockFor(address payer) external payable;
    function setMaxGasPrice(uint256 maxGasPrice) external;
    function withdraw(uint256 amount) external;
    function claim() external;
    function lockedBalanceOf(address payer) external view returns (uint256);
    function maxGasPriceOf(address payer) external view returns (uint256);
    function withdrawalOf(address payer) external view returns (uint256 amount, uint256 readyBlock);
    function getWithdrawDelayBlocks() external view returns (uint256);
}
