// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import "./Base.t.sol";
import {TypedValue} from "@fhevm/forge/TypedValue.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {console} from "forge-std/console.sol";

/// Stake sizes, the largest backers, groups and forecast markets.
contract InsightsTest is MarketTestBase {
    function setUp() public override {
        _deploy(6);
        m = _create(_config(3));
    }

    // ---------------------------------------------------------------- sizes

    /// minStake is 10, so the edges are 20, 50, 100, 250 and 1,000.
    function test_Sizes_CountedOnceAtEachEdge() public {
        uint64[6] memory s = [uint64(10), 20, 49, 100, 600, 1_000];
        for (uint256 i; i < 6; ++i) {
            _join(_user(i), uint8(i % 3), s[i] * U);
        }
        _join(_user(0), 1, 95 * U); // 10 becomes 105: crosses three edges at once
        _join(_user(4), 1, 10 * U); // 600 becomes 610: crosses none
        _refresh();
        euint32[] memory live = _x().rounds()[0].atLeast;
        _close();
        _publish();
        (uint64[] memory e, uint32[] memory n) = _x().sizes();
        uint32[5] memory want = [uint32(6), 4, 4, 2, 1];
        for (uint256 i; i < 5; ++i) {
            assertEq(n[i], want[i]);
            assertEq(decrypt(live[i], address(m), "sponsor"), want[i]);
        }
        assertEq(e[0], 20 * U);
        assertEq(e[4], 1_000 * U);
        assertEq(m.finalTop(), (1_000 + 610 + 105) * U);
    }

    /// Below six backers, "all minus the top three" would be one or two people.
    function test_Top_HiddenUntilOthersCanHideToo() public {
        for (uint256 i; i < 5; ++i) {
            _join(_user(i), 0, 100 * U);
        }
        _ghost(_user(5));
        _close();
        _publish();
        assertEq(m.finalParticipants(), 5);
        assertEq(m.finalTop(), 0);
    }

    /// Any order of bets and top-ups, ties included, against a plain sort.
    function testFuzz_Top_MatchesPlainSort(uint256 seed) public {
        uint64[7] memory held;
        for (uint256 i; i < 14; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            uint256 who = i < 7 ? i : r % 7;
            uint64 amount = uint64(10 + 10 * ((r >> 8) % 6)) * U; // few values, so many ties
            _join(_user(who), 0, amount);
            held[who] += amount;
        }
        _close();
        _publish();
        for (uint256 i; i < 7; ++i) {
            for (uint256 j = i + 1; j < 7; ++j) {
                if (held[j] > held[i]) (held[i], held[j]) = (held[j], held[i]);
            }
        }
        assertEq(m.finalTop(), held[0] + held[1] + held[2]);
    }

    // --------------------------------------------------------------- groups

    function _grouped(uint256 options, uint256 groups, uint256 people) internal view returns (MarketBase.Config memory c) {
        c = _config(options);
        c.inviteOnly = true;
        c.groups = new string[](groups);
        for (uint256 i; i < groups; ++i) {
            c.groups[i] = string.concat("Team ", vm.toString(i + 1));
        }
        c.invites = new address[](people);
        c.inviteGroups = new uint8[](people);
        for (uint256 i; i < people; ++i) {
            c.invites[i] = vm.addr(uint256(keccak256(abi.encodePacked(string.concat("user", vm.toString(i))))));
            c.inviteGroups[i] = uint8(1 + i % groups);
        }
    }

    function _publishGroups() internal {
        resetHCU();
        _x().requestGroups();
        bytes32[][] memory h = _x().groupHandles();
        bytes[] memory clear = new bytes[](h.length);
        bytes[] memory proofs = new bytes[](h.length);
        for (uint256 i; i < h.length; ++i) {
            (Plaintexts memory p, bytes memory proof) = decryptPublicWithSignatures(h[i]);
            clear[i] = p.abiEncoded();
            proofs[i] = proof;
        }
        _x().publishGroups(clear, proofs);
    }

    function test_Groups_ResultsPerGroup() public {
        m = _create(_grouped(3, 2, 6));
        // Users 0, 2, 4 are in the first group and 1, 3, 5 in the second.
        for (uint256 i; i < 6; ++i) {
            _join(_user(i), i % 2 == 0 ? 0 : 1, uint64(100 + i) * U);
        }
        _join(_user(0), 2, 50 * U);
        _close();
        vm.expectRevert(MarketBase.WrongPhase.selector);
        _x().requestGroups();
        _publish();
        _publishGroups();
        MarketBase.GroupResult[] memory r = _x().groupResults();
        assertEq(r[0].participants, 3);
        assertEq(r[1].participants, 3);
        assertEq(r[0].totals[0], 306 * U);
        assertEq(r[0].totals[1], 0);
        assertEq(r[0].totals[2], 50 * U);
        assertEq(r[0].backers[0], 3);
        assertEq(r[0].backers[2], 1);
        assertEq(r[1].totals[1], 309 * U);
        vm.expectRevert(MarketBase.WrongPhase.selector);
        _x().requestGroups();
    }

    /// One group too small hides every group: the rest would give it away.
    function test_Groups_OneSmallGroupHidesAll() public {
        m = _create(_grouped(3, 2, 6));
        _join(_user(0), 0, 100 * U);
        _join(_user(2), 0, 100 * U);
        _join(_user(4), 0, 100 * U);
        _join(_user(1), 1, 777 * U);
        _ghost(_user(3));
        _ghost(_user(5));
        _close();
        _publish();
        assertEq(m.finalParticipants(), 4);
        _publishGroups();
        MarketBase.GroupResult[] memory r = _x().groupResults();
        for (uint256 g; g < 2; ++g) {
            assertEq(r[g].participants, 0);
            for (uint256 k; k < 3; ++k) {
                assertEq(r[g].totals[k], 0);
                assertEq(r[g].backers[k], 0);
            }
        }
    }

    /// A group nobody joined from is no secret and hides nothing.
    function test_Groups_EmptyGroupIsFine() public {
        m = _create(_grouped(3, 2, 6));
        _join(_user(0), 0, 100 * U);
        _join(_user(2), 1, 100 * U);
        _join(_user(4), 0, 100 * U);
        _close();
        _publish();
        _publishGroups();
        assertEq(_x().groupResults()[0].participants, 3);
        assertEq(_x().groupResults()[1].participants, 0);
    }

    function test_Groups_LabelsAreCheckedAndFixed() public {
        MarketBase.Config memory c = _grouped(3, 2, 6);
        c.inviteOnly = false;
        _refused(c);
        c = _grouped(3, 5, 5);
        _refused(c);
        c = _grouped(3, 2, 6);
        c.inviteGroups[2] = 3;
        _refused(c);
        c.inviteGroups[2] = 0;
        _refused(c);
        c.inviteGroups = new uint8[](5);
        _refused(c);

        m = _create(_grouped(3, 2, 6));
        address[] memory more = new address[](1);
        more[0] = _user(0);
        vm.startPrank(sponsor);
        m.invite(more, 2); // already in group 1, and stays there
        assertEq(m.groupOf(_user(0)), 1);
        more[0] = _user(9);
        vm.expectRevert(MarketBase.BadConfig.selector);
        m.invite(more, 0);
        m.invite(more, 2);
        assertEq(m.groupOf(_user(9)), 2);
        vm.stopPrank();
    }

    function _refused(MarketBase.Config memory c) internal {
        usd.mint(sponsor, c.rewardPool);
        vm.startPrank(sponsor);
        usd.approve(address(factory), c.rewardPool);
        vm.expectRevert(MarketBase.BadConfig.selector);
        factory.createMarket(c);
        vm.stopPrank();
    }

    // ------------------------------------------------------------ forecasts

    function _forecast(uint256 n) internal returns (Market) {
        MarketBase.Config memory c = _config(n);
        c.forecasts = true;
        return _create(c);
    }

    function _spread(address who, uint8[3] memory p, uint64 amount) internal {
        uint8[] memory list = new uint8[](3);
        for (uint256 i; i < 3; ++i) {
            list[i] = p[i];
        }
        _spreadN(who, list, amount);
    }

    function _spreadN(address who, uint8[] memory p, uint64 amount) internal {
        TypedValue[] memory v = new TypedValue[](p.length + 1);
        for (uint256 i; i < p.length; ++i) {
            v[i] = tvUint8(p[i]);
        }
        v[p.length] = tvUint64(amount);
        EncryptedInput memory e = encryptValues(v, address(m), who);
        externalEuint8[] memory x = new externalEuint8[](p.length);
        for (uint256 i; i < p.length; ++i) {
            x[i] = e.externalEuint8At(i);
        }
        externalEuint64 a = e.externalEuint64At(p.length);
        bytes memory proof = e.inputProof();
        resetHCU();
        vm.prank(who);
        _x().backForecast(x, a, proof);
    }

    /// Same stakes: the more someone put on what happened, the more they get.
    function test_Forecast_PaysByAccuracy() public {
        m = _forecast(3);
        address[3] memory who = [_user(0), _user(1), _user(2)];
        for (uint256 i; i < 3; ++i) {
            _fund(who[i], 100 * U);
        }
        _spread(who[0], [100, 0, 0], 100 * U); // score 20,000
        _spread(who[1], [50, 50, 0], 100 * U); // 10,000 + 10,000 - 5,000 = 15,000
        _spread(who[2], [0, 0, 100], 100 * U); // 0
        _close();
        _publish();
        (uint32 n, uint64[] memory t, uint32[] memory k) = _x().results();
        assertEq(n, 3);
        assertEq(m.finalStaked(), 300 * U);
        assertEq(t[0], 100 * 150 * U); // stake x percent
        assertEq(k[0], 2);
        assertEq(k[1], 1);
        _resolve(_one(0), _winnerOnly());
        uint64[3] memory want = [uint64(472_222_222), 388_888_888, 138_888_888]; // average score 11,666.67
        for (uint256 i; i < 3; ++i) {
            _claim(who[i]);
            assertApproxEqAbs(_balance(who[i]), 100 * U + want[i], 2);
        }
    }

    function test_Forecast_BadOnesMoveNothing() public {
        m = _forecast(3);
        address a = _user(0);
        _fund(a, 500 * U);
        _spread(a, [50, 49, 0], 100 * U); // 99%
        _spread(a, [255, 255, 0], 100 * U);
        _spread(a, [100, 0, 0], 5 * U); // under the minimum
        _spread(a, [100, 0, 0], 900 * U); // more than they have
        assertEq(_balance(a), 500 * U);
        _spread(a, [60, 40, 0], 100 * U); // a refused try doesn't use up the one forecast
        assertEq(_balance(a), 400 * U);
        _spread(a, [0, 0, 100], 100 * U); // but a second real one is refused
        assertEq(_balance(a), 400 * U);
        (euint64[] memory s,) = _x().positionOf(a);
        assertEq(plaintextOf(s[0]), 6_000 * U);
        assertEq(plaintextOf(s[2]), 0);
    }

    function test_Forecast_StakeCapped() public {
        m = _forecast(3);
        uint64 cap = m.MAX_FORECAST_STAKE();
        _fund(_user(0), cap + 1);
        _spread(_user(0), [100, 0, 0], cap + 1);
        assertEq(_balance(_user(0)), cap + 1);
        _spread(_user(0), [100, 0, 0], cap);
        assertEq(_balance(_user(0)), 1);
    }

    function test_Forecast_ModesDontMix() public {
        _fund(_user(0), 100 * U);
        vm.expectRevert(MarketBase.WrongMode.selector);
        this.spreadExternal(_user(0));
        m = _forecast(3);
        _fund(_user(0), 100 * U);
        vm.expectRevert(MarketBase.WrongMode.selector);
        this.backExternal(_user(0));
        MarketBase.Config memory c = _config(3);
        c.forecasts = true;
        c.rules.sliceBps = new uint16[](2);
        c.rules.sliceBps[0] = 5_000;
        c.rules.sliceBps[1] = 5_000;
        usd.mint(sponsor, c.rewardPool);
        vm.startPrank(sponsor);
        usd.approve(address(factory), c.rewardPool);
        vm.expectRevert(MarketBase.BadRules.selector);
        factory.createMarket(c);
        vm.stopPrank();
    }

    function spreadExternal(address who) external {
        _spread(who, [100, 0, 0], 100 * U);
    }

    function backExternal(address who) external {
        _back(who, 0, 100 * U);
    }

    /// The sponsor vanishing still pays forecasters, by stake.
    function test_Forecast_DefaultSettlement() public {
        m = _forecast(3);
        for (uint256 i; i < 3; ++i) {
            _fund(_user(i), 100 * U);
            _spread(_user(i), [uint8(20), 30, 50], 100 * U);
        }
        _close();
        _publish();
        vm.warp(m.resolveBy() + 1);
        m.settleByDefault();
        _claim(_user(0));
        assertApproxEqAbs(_balance(_user(0)), 433_333_333, 1);
    }

    /// Everyone is paid what the formula says, and never more than the pool.
    function testFuzz_Forecast_Conservation(uint256 seed, uint8 win, uint16 part) public {
        part = uint16(bound(part, 0, 9_999));
        uint16[] memory s = new uint16[](1);
        s[0] = 10_000 - part;
        MarketBase.Config memory c = _config(3);
        c.forecasts = true;
        c.rewardPool = uint64(bound(uint256(keccak256(abi.encode(seed, "pool"))), 1, 1e18));
        c.rules = _rules(part, seed % 2 == 0, s);
        m = _create(c);
        uint256 staked;
        for (uint256 i; i < 4; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            uint8 x = uint8(r % 101);
            uint8 y = uint8((r >> 16) % (101 - x));
            uint64 amount = uint64(bound(r >> 32, 10 * U, m.MAX_FORECAST_STAKE()));
            _fund(_user(i), amount);
            _spread(_user(i), [x, y, 100 - x - y], amount);
            assertEq(_balance(_user(i)), 0);
            staked += amount;
        }
        _close();
        _publish();
        assertEq(m.finalStaked(), staked);
        _resolve(_one(win % 3), c.rules);
        uint256 out;
        for (uint256 i; i < 4; ++i) {
            _claim(_user(i));
            out += _balance(_user(i));
        }
        assertLe(out, staked + c.rewardPool);
        assertLe(staked + c.rewardPool - out, 12);
    }

    // ------------------------------------------- protocol limits, worst case

    function _log(string memory what, uint256 gasUsed) internal {
        FhevmHCUMeter memory h = lastHCU();
        console.log(what);
        console.log("  HCU", uint256(h.transaction), "depth", uint256(h.maxHandle));
        console.log("  gas", gasUsed);
        assertLt(h.transaction, 20_000_000);
        assertLt(h.maxHandle, 5_000_000);
        assertLt(gasUsed, 16_777_216); // EIP-7825 per-transaction cap
    }

    function test_Limits_TwelveOptionsFourGroups() public {
        m = _create(_grouped(12, 4, 12));
        uint256 g;
        for (uint256 i; i < 12; ++i) {
            _fund(_user(i), 300 * U);
            g = gasleft();
            _back(_user(i), uint8(i), 100 * U);
            if (i == 0) _log("first back, in a group", g - gasleft());
        }
        g = gasleft();
        _back(_user(0), 1, 100 * U);
        _log("top-up back, in a group", g - gasleft());
        _close();
        _publish();
        resetHCU();
        g = gasleft();
        _x().requestGroups();
        _log("requestGroups", g - gasleft());
    }

    function test_Limits_ForecastSixOptionsFourGroups() public {
        MarketBase.Config memory c = _grouped(6, 4, 12);
        c.forecasts = true;
        uint16[] memory s = new uint16[](1);
        s[0] = 8_000;
        c.rules = _rules(2_000, false, s);
        m = _create(c);
        uint8[] memory p = new uint8[](6);
        for (uint256 i; i < 6; ++i) {
            p[i] = i < 4 ? 17 : 16;
        }
        uint256 g;
        for (uint256 i; i < 8; ++i) {
            _fund(_user(i), 300 * U);
            if (i == 7) _spreadN(_user(i), p, 5 * U); // refused, then again: the dearest path
            g = gasleft();
            _spreadN(_user(i), p, 100 * U);
            if (i == 4) _log("forecast, in a group", g - gasleft());
            if (i == 7) _log("forecast after a refused one", g - gasleft());
        }
        _close();
        _publish();
        _resolve(_one(0), c.rules);
        g = gasleft();
        _claim(_user(0));
        _log("claim a forecast", g - gasleft());
    }
}
