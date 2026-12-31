// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Script, console} from "forge-std/Script.sol";
import {PrecisionMarket} from "../src/PrecisionMarket.sol";
import {PrecisionMarketFactory} from "../src/PrecisionMarketFactory.sol";
import {OpportunityMarketV2Factory} from "../src/OpportunityMarketV2Factory.sol";

/// @notice Adds precision markets next to an opportunity market factory that's
///         already live; that one isn't changed.
///         forge script script/DeployPrecision.s.sol --rpc-url bnb_smart_chain_testnet \
///           --private-key $PRIVATE_KEY --broadcast
///         SIGNAL_FACTORY overrides the default, our live testnet factory.
contract DeployPrecision is Script {
    address internal constant LIVE = 0xaaD39C488C1ffAdc31f76E061a84ac05a0a74875;

    function run() external returns (PrecisionMarketFactory factory) {
        address signals = vm.envOr("SIGNAL_FACTORY", LIVE);
        require(signals.code.length > 0, "no opportunity market factory at this address on this chain");
        vm.startBroadcast();
        factory = new PrecisionMarketFactory(address(new PrecisionMarket()), OpportunityMarketV2Factory(signals));
        vm.stopBroadcast();
        console.log("Implementation", factory.implementation());
        console.log("Factory       ", address(factory));
        console.log("Token         ", address(factory.token()));
    }
}
