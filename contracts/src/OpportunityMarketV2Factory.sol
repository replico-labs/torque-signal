// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IConfidentialToken} from "./IConfidentialToken.sol";
import {OpportunityMarketV2} from "./OpportunityMarketV2.sol";

/// @title OpportunityMarketV2Factory
/// @notice Anyone can open a market. The caller becomes its sponsor and pays
///         the whole reward pool in the same transaction. Every market uses
///         the one confidential token fixed here, so a market from this
///         factory can't be paying out in a worthless or hostile one.
contract OpportunityMarketV2Factory {
    using SafeERC20 for IERC20;

    address public immutable implementation;
    IConfidentialToken public immutable token;

    address[] public allMarkets;
    mapping(address => bool) public isMarket;

    event MarketCreated(address indexed market, address indexed sponsor, bool inviteOnly);

    error ZeroAddress();

    constructor(address implementation_, IConfidentialToken token_) {
        if (implementation_ == address(0) || address(token_) == address(0)) revert ZeroAddress();
        implementation = implementation_;
        token = token_;
    }

    /// @notice The caller must first approve this factory for
    ///         rewardPool * token.rate() of the underlying ERC-20.
    function createMarket(OpportunityMarketV2.Config calldata config) external returns (address market) {
        market = Clones.clone(implementation);
        allMarkets.push(market);
        isMarket[market] = true;
        emit MarketCreated(market, msg.sender, config.inviteOnly);

        IERC20(token.underlying()).safeTransferFrom(msg.sender, market, uint256(config.rewardPool) * token.rate());
        OpportunityMarketV2(market).initialize(msg.sender, token, config);
    }

    function marketCount() external view returns (uint256) {
        return allMarkets.length;
    }

    /// @notice A page of markets, newest first.
    function getMarkets(uint256 offset, uint256 limit) external view returns (address[] memory page) {
        uint256 total = allMarkets.length;
        if (offset >= total) return page;
        uint256 count = total - offset < limit ? total - offset : limit;
        page = new address[](count);
        for (uint256 i; i < count; ++i) {
            page[i] = allMarkets[total - 1 - offset - i];
        }
    }
}
