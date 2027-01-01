// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Script, console} from "forge-std/Script.sol";
import {MockUSD, MockConfidentialUSD} from "../test/Base.t.sol";
import {OpportunityMarketV2} from "../src/OpportunityMarketV2.sol";
import {MarketAnalytics} from "../src/MarketAnalytics.sol";
import {OpportunityMarketV2Factory} from "../src/OpportunityMarketV2Factory.sol";
import {PrecisionMarket} from "../src/PrecisionMarket.sol";
import {PrecisionMarketFactory} from "../src/PrecisionMarketFactory.sol";
import {AnswerOracle} from "../src/AnswerOracle.sol";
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
        // Anvil's own accounts 6, 7 and 8 settle disputes.
        address[] memory council = new address[](3);
        council[0] = 0x976EA74026E726554dB657fA54763abd0C3a0aa9;
        council[1] = 0x14dC79964da2C08b23698B3D3cc7Ca32193d9955;
        council[2] = 0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f;
        AnswerOracle o = new AnswerOracle(p, 100e6, 1 hours, 1 days, council, 2);
        vm.stopBroadcast();
        console.log("FACTORY", address(f));
        console.log("PRECISION", address(p));
        console.log("ORACLE", address(o));
    }
}
