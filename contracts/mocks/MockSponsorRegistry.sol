// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {ISponsorRegistry} from "../ISponsorRegistry.sol";

contract MockSponsorRegistry is ISponsorRegistry {
    mapping(address => uint256) public lockedBalanceOf;
    mapping(address => uint256) public maxGasPriceOf;
    mapping(address => uint256) public pendingAmount;
    mapping(address => uint256) public pendingReadyBlock;
    uint256 public withdrawDelayBlocks = 256;

    function lock() external payable override {
        lockedBalanceOf[msg.sender] += msg.value;
    }

    function lockFor(address payer) external payable override {
        lockedBalanceOf[payer] += msg.value;
    }

    function setMaxGasPrice(uint256 maxGasPrice) external override {
        maxGasPriceOf[msg.sender] = maxGasPrice;
    }

    function withdraw(uint256 amount) external override {
        require(amount == lockedBalanceOf[msg.sender], "must withdraw all");
        pendingAmount[msg.sender] = amount;
        pendingReadyBlock[msg.sender] = block.number + withdrawDelayBlocks;
        lockedBalanceOf[msg.sender] = 0;
    }

    function claim() external override {
        uint256 amt = pendingAmount[msg.sender];
        require(amt > 0, "nothing to claim");
        pendingAmount[msg.sender] = 0;
        (bool ok, ) = msg.sender.call{value: amt}("");
        require(ok, "transfer failed");
    }

    function withdrawalOf(address payer) external view override returns (uint256, uint256) {
        return (pendingAmount[payer], pendingReadyBlock[payer]);
    }

    function getWithdrawDelayBlocks() external view override returns (uint256) {
        return withdrawDelayBlocks;
    }
}
