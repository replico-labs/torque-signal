// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IConfidentialToken} from "./IConfidentialToken.sol";
import {PrecisionMarket} from "./PrecisionMarket.sol";
import {OpportunityMarketV2Factory} from "./OpportunityMarketV2Factory.sol";

/// @title PrecisionMarketFactory
/// @notice Anyone can open a precision market. Its token is the opportunity
///         markets' own, and an opportunity market can only be the answer if
///         it came from their factory, so its totals can't be made up.
contract PrecisionMarketFactory {
    using SafeERC20 for IERC20;

    address public immutable implementation;
    OpportunityMarketV2Factory public immutable signals;
    IConfidentialToken public immutable token;

    address[] public allMarkets;
    mapping(address => bool) public isMarket;

    event MarketCreated(address indexed market, address indexed creator, address indexed from);

    error ZeroAddress();
    error NotASignal();

    constructor(address implementation_, OpportunityMarketV2Factory signals_) {
        if (implementation_ == address(0)) revert ZeroAddress();
        implementation = implementation_;
        signals = signals_;
        token = signals_.token();
    }

    /// @notice With a bonus, the caller must first approve this factory for
    ///         bonus * token.rate() of the underlying ERC-20.
    function createMarket(PrecisionMarket.Config calldata c) external returns (address market) {
        if (c.source == PrecisionMarket.Source.Signal && !signals.isMarket(c.from)) revert NotASignal();
        market = Clones.clone(implementation);
        allMarkets.push(market);
        isMarket[market] = true;
        emit MarketCreated(market, msg.sender, c.from);
        if (c.bonus != 0) {
            IERC20(token.underlying()).safeTransferFrom(msg.sender, market, uint256(c.bonus) * token.rate());
        }
        PrecisionMarket(market).initialize(msg.sender, token, c);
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
