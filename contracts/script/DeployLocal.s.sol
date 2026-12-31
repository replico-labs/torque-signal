// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Script, console} from "forge-std/Script.sol";
import {MockUSD, MockConfidentialUSD} from "../test/Base.t.sol";
import {OpportunityMarketV2} from "../src/OpportunityMarketV2.sol";
import {MarketAnalytics} from "../src/MarketAnalytics.sol";
import {OpportunityMarketV2Factory} from "../src/OpportunityMarketV2Factory.sol";
import {PrecisionMarket} from "../src/PrecisionMarket.sol";
import {PrecisionMarketFactory} from "../src/PrecisionMarketFactory.sol";
import {IConfidentialToken} from "../src/IConfidentialToken.sol";

/// @notice Mock tokens plus the factory, for a local anvil node only.
contract DeployLocal is Script {
    function run() external {
        require(block.chainid == 31337, "local only");
        vm.startBroadcast();
        MockUSD usd = new MockUSD(6);
        MockConfidentialUSD cusd = new MockConfidentialUSD(usd);
        OpportunityMarketV2Factory f =
            new OpportunityMarketV2Factory(address(new OpportunityMarketV2(address(new MarketAnalytics()))), IConfidentialToken(address(cusd)));
        PrecisionMarketFactory p = new PrecisionMarketFactory(address(new PrecisionMarket()), f);
        vm.stopBroadcast();
        console.log("FACTORY", address(f));
        console.log("PRECISION", address(p));
    }
}
