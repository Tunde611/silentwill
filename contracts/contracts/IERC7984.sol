// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {euint64} from "@fhevm/solidity/lib/FHE.sol";

/**
 * @title IERC7984
 * @notice Minimal OpenZeppelin ERC-7984 confidential fungible token interface
 *         matching Zama's live BSC Testnet cUSDCMock deployment:
 *         0xbD875FBC6048461f703691793049Da082CeF9e78
 */
interface IERC7984 {
    event ConfidentialTransfer(
        address indexed from,
        address indexed to,
        euint64 indexed amount
    );

    event OperatorSet(
        address indexed holder,
        address indexed operator,
        uint48 until
    );

    function confidentialBalanceOf(address account) external view returns (euint64);

    function confidentialTransfer(
        address to,
        euint64 amount
    ) external returns (euint64 transferred);

    function confidentialTransferFrom(
        address from,
        address to,
        euint64 amount
    ) external returns (euint64 transferred);

    function setOperator(address operator, uint48 until) external;

    function isOperator(address holder, address spender) external view returns (bool);
}
