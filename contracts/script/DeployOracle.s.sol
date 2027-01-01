// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Script, console} from "forge-std/Script.sol";
import {PrecisionMarketFactory} from "../src/PrecisionMarketFactory.sol";
import {AnswerOracle} from "../src/AnswerOracle.sol";

/// @notice Adds an answer oracle to precision markets that are already live.
///         COUNCIL is a comma-separated list of wallets that settle disputes;
///         THRESHOLD of them, more than half, have to agree.
///         COUNCIL=0x…,0x…,0x… THRESHOLD=2 forge script script/DeployOracle.s.sol \
///           --rpc-url bnb_smart_chain_testnet --private-key $PRIVATE_KEY --broadcast
contract DeployOracle is Script {
    address internal constant LIVE = 0x8c6E29b03f6b361Fc72f0a7A6cC12398905E974F;

    function run() external returns (AnswerOracle oracle) {
        address factory = vm.envOr("PRECISION", LIVE);
        address[] memory council = vm.envAddress("COUNCIL", ",");
        uint256 threshold = vm.envUint("THRESHOLD");
        vm.startBroadcast();
        // 100 test USDC, an hour to object, and a day kept for the council.
        oracle = new AnswerOracle(PrecisionMarketFactory(factory), 100e6, 1 hours, 1 days, council, threshold);
        vm.stopBroadcast();
        console.log("Oracle", address(oracle));
    }
}
