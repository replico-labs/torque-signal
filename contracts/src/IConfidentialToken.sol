// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {euint64} from "@fhevm/solidity/lib/FHE.sol";

/// @notice The parts of an ERC-7984 ERC-20 wrapper (e.g. Zama's cUSDC) that
///         the market uses.
interface IConfidentialToken {
    function underlying() external view returns (address);
    /// @notice Underlying units per confidential unit (1 for a 6-decimal
    ///         token, 1e12 for an 18-decimal one wrapped to 6).
    function rate() external view returns (uint256);
    function wrap(address to, uint256 amount) external returns (euint64);
    function confidentialTransfer(address to, euint64 amount) external returns (euint64);
    function confidentialTransferFrom(address from, address to, euint64 amount) external returns (euint64);
}
