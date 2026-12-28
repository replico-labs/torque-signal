// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Script, console} from "forge-std/Script.sol";
import {OpportunityMarketV2} from "../src/OpportunityMarketV2.sol";
import {MarketAnalytics} from "../src/MarketAnalytics.sol";
import {OpportunityMarketV2Factory} from "../src/OpportunityMarketV2Factory.sol";
import {IConfidentialToken} from "../src/IConfidentialToken.sol";

/// @notice Deploys the market implementation and its factory.
///         forge script script/Deploy.s.sol --rpc-url bnb_smart_chain_testnet \
///           --private-key $PRIVATE_KEY --broadcast
///         CONFIDENTIAL_TOKEN overrides the default, Zama's cUSDCMock.
contract Deploy is Script {
    address internal constant CUSDC_MOCK_BSC_TESTNET = 0xbD875FBC6048461f703691793049Da082CeF9e78;

    function run() external returns (OpportunityMarketV2Factory factory) {
        address token = vm.envOr("CONFIDENTIAL_TOKEN", CUSDC_MOCK_BSC_TESTNET);
        require(token.code.length > 0, "no confidential token at this address on this chain");
        vm.startBroadcast();
        factory = new OpportunityMarketV2Factory(address(new OpportunityMarketV2(address(new MarketAnalytics()))), IConfidentialToken(token));
        vm.stopBroadcast();
        console.log("Implementation", factory.implementation());
        console.log("Factory       ", address(factory));
        console.log("Token         ", token);
    }
}
