// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {Plaintexts} from "@fhevm/forge/LibPlaintexts.sol";
import {FHE, euint32, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {externalEuint8, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {
    ERC7984ERC20Wrapper
} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {OpportunityMarketV2 as Market} from "../src/OpportunityMarketV2.sol";
import {MarketAnalytics} from "../src/MarketAnalytics.sol";
import {MarketBase} from "../src/MarketBase.sol";
import {OpportunityMarketV2Factory as Factory} from "../src/OpportunityMarketV2Factory.sol";
import {IConfidentialToken} from "../src/IConfidentialToken.sol";

contract MockUSD is ERC20 {
    uint8 internal immutable _d;

    constructor(uint8 d) ERC20("Mock USD", "USD") {
        _d = d;
    }

    function decimals() public view override returns (uint8) {
        return _d;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev OpenZeppelin's real ERC-7984 wrapper, the same code family as Zama's cUSDC.
contract MockConfidentialUSD is ERC7984ERC20Wrapper {
    constructor(IERC20 u) ERC7984("Confidential USD", "cUSD", "") ERC7984ERC20Wrapper(u) {
        FHE.setCoprocessor(ZamaConfig.getCoprocessorConfig());
    }
}

interface IWrapped is IConfidentialToken {
    function setOperator(address operator, uint48 until) external;
    function confidentialBalanceOf(address account) external view returns (euint64);
}

abstract contract MarketTestBase is TestFhevm {
    MockUSD internal usd;
    IWrapped internal cusd;
    Factory internal factory;
    Market internal m;

    address internal sponsor = makeAddr("sponsor");
    uint64 internal constant U = 1e6;
    bytes32 internal constant SALT = keccak256("salt");

    function _deploy(uint8 decimals_) internal {
        usd = new MockUSD(decimals_);
        cusd = IWrapped(address(new MockConfidentialUSD(usd)));
        factory = new Factory(address(new Market(address(new MarketAnalytics()))), cusd);
    }

    /// The same market, through the half the calls are delegated to.
    function _x() internal view returns (MarketAnalytics) {
        return MarketAnalytics(address(m));
    }

    function _user(uint256 i) internal returns (address) {
        return makeAddr(string.concat("user", vm.toString(i)));
    }

    function _rules(uint16 part, bool byStake, uint16[] memory slices)
        internal
        pure
        returns (MarketBase.RewardRules memory)
    {
        return MarketBase.RewardRules({participationBps: part, participationByStake: byStake, sliceBps: slices});
    }

    function _winnerOnly() internal pure returns (MarketBase.RewardRules memory) {
        uint16[] memory s = new uint16[](1);
        s[0] = 10_000;
        return _rules(0, false, s);
    }

    function _config(uint256 n) internal view returns (MarketBase.Config memory c) {
        c.metadata = "Which team breaks out next?";
        c.options = new string[](n);
        for (uint256 i; i < n; ++i) {
            c.options[i] = string.concat("Option ", vm.toString(i));
        }
        c.closesAt = uint40(block.timestamp + 8 days);
        c.resolveBy = uint40(block.timestamp + 20 days);
        c.minStake = 10 * U;
        c.rewardPool = 1_000 * U;
        c.crowd = 3;
        c.rules = _winnerOnly();
    }

    function _create(MarketBase.Config memory c) internal returns (Market) {
        uint256 raw = uint256(c.rewardPool) * cusd.rate();
        usd.mint(sponsor, raw);
        vm.startPrank(sponsor);
        usd.approve(address(factory), raw);
        Market created = Market(factory.createMarket(c));
        vm.stopPrank();
        return created;
    }

    function _fund(address who, uint64 amount) internal {
        uint256 raw = uint256(amount) * cusd.rate();
        usd.mint(who, raw);
        vm.startPrank(who);
        usd.approve(address(cusd), raw);
        cusd.wrap(who, raw);
        cusd.setOperator(address(m), uint48(block.timestamp + 365 days));
        vm.stopPrank();
    }

    /// Encrypts option and amount under one proof, as the website does.
    function _back(address who, uint8 option, uint64 amount) internal {
        EncryptedInput memory e = encryptValues(tvUint8(option), tvUint64(amount), address(m), who);
        externalEuint8 o = e.externalEuint8At(0);
        externalEuint64 a = e.externalEuint64At(1);
        bytes memory proof = e.inputProof();
        resetHCU(); // a forge test is one transaction; each call here is its own on-chain
        vm.prank(who);
        m.back(o, a, proof);
    }

    function _join(address who, uint8 option, uint64 amount) internal {
        _fund(who, amount);
        _back(who, option, amount);
    }

    /// A wallet that calls back() but stakes nothing real.
    function _ghost(address who) internal {
        _fund(who, 1 * U);
        _back(who, 1, 5 * U);
    }

    function _refresh() internal {
        resetHCU();
        vm.prank(sponsor);
        _x().refreshAnalytics();
    }

    function _close() internal {
        vm.warp(m.closesAt());
    }

    function _publish() internal {
        resetHCU();
        _x().requestResults();
        if (m.phase() == MarketBase.Phase.Void) return;
        (Plaintexts memory p, bytes memory proof) = decryptPublicWithSignatures(_x().resultHandles());
        _x().publishResults(p.abiEncoded(), proof);
    }

    function _resolve(uint256[] memory w, MarketBase.RewardRules memory r) internal {
        vm.prank(sponsor);
        m.resolve(w, r, SALT);
    }

    function _one(uint256 k) internal pure returns (uint256[] memory w) {
        w = new uint256[](1);
        w[0] = k;
    }

    function _claim(address who) internal {
        resetHCU();
        vm.prank(who);
        m.claim();
    }

    function _balance(address who) internal returns (uint64) {
        euint64 b = cusd.confidentialBalanceOf(who);
        return euint64.unwrap(b) == 0 ? 0 : plaintextOf(b);
    }
}
