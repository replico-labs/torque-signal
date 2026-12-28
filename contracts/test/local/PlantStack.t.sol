// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";

/// @notice Writes Zama's cleartext test stack onto a running anvil node, so the
///         website can be tried locally. Skipped when no node is given.
contract PlantStack is TestFhevm {
    function test_PlantStack() public {
        if (!vm.envOr("PLANT_STACK", false)) vm.skip(true);
        fhevm.createSelectFork(getFhevmChain("anvil"));
    }
}
