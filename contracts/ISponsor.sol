// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

/**
 * @title ISponsor
 * @notice Official Pharos Atlantic v0.19.0 native sponsored transaction (type 0x53) interface.
 * @dev The selector for willPay(PaymentContext) is fixed at 0x1e0cf379.
 *      Do NOT modify the struct field order or types.
 */
interface ISponsor {
    struct Call {
        address to;
        uint256 value;
        bytes data;
    }

    struct PaymentContext {
        uint256 chainId;
        address sender;
        uint64 nonce;
        uint64 gasLimit;
        uint256 maxFeePerGas;
        uint256 effectivePriorityFeePerGas;
        Call[] calls;
        bytes payerData;
    }

    /**
     * @notice Called by the Pharos node before executing a sponsored transaction.
     * @param ctx The PaymentContext constructed by the node from the signed 0x53 tx.
     * @return True (canonical 32-byte 0x...01) to sponsor gas; false to decline.
     */
    function willPay(PaymentContext calldata ctx) external returns (bool);
}
