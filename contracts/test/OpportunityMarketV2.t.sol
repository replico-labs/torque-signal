// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import "./Base.t.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {console} from "forge-std/console.sol";

contract OpportunityMarketV2Test is MarketTestBase {
    address internal a = makeAddr("a");
    address internal b = makeAddr("b");
    address internal c = makeAddr("c");
    address internal d = makeAddr("d");

    function setUp() public override {
        _deploy(6);
        m = _create(_config(3));
    }

    /// 100 and 300 on option 1, 600 on option 0.
    function _three() internal {
        _join(a, 1, 100 * U);
        _join(b, 1, 300 * U);
        _join(c, 0, 600 * U);
    }

    // ---------------------------------------------------------------- setup

    function test_Create_PoolIsFundedBeforeAnyoneBacks() public {
        assertEq(m.sponsor(), sponsor);
        assertEq(_balance(address(m)), 1_000 * U);
        assertEq(usd.balanceOf(sponsor), 0);
        assertTrue(factory.isMarket(address(m)));
        assertEq(factory.getMarkets(0, 10)[0], address(m));
    }

    function test_Create_RevertsWithoutPoolFunds() public {
        MarketBase.Config memory cfg = _config(3);
        vm.prank(sponsor);
        vm.expectRevert();
        factory.createMarket(cfg);
    }

    function test_Create_RejectsBadConfig() public {
        usd.mint(sponsor, 1e18);
        vm.startPrank(sponsor);
        usd.approve(address(factory), type(uint256).max);

        MarketBase.Config memory cfg = _config(3);
        cfg.crowd = 2;
        vm.expectRevert(MarketBase.BadConfig.selector);
        factory.createMarket(cfg);

        cfg = _config(1);
        vm.expectRevert(MarketBase.BadConfig.selector);
        factory.createMarket(cfg);

        cfg = _config(13);
        vm.expectRevert(MarketBase.TooManyOptions.selector);
        factory.createMarket(cfg);

        cfg = _config(3);
        cfg.rules.participationBps = 1; // sums to 10_001
        vm.expectRevert(MarketBase.BadRules.selector);
        factory.createMarket(cfg);
        vm.stopPrank();
    }

    function test_CannotBeInitializedTwice() public {
        vm.expectRevert(MarketBase.AlreadyInitialized.selector);
        m.initialize(sponsor, cusd, _config(3));
        Market impl = Market(factory.implementation());
        vm.expectRevert(MarketBase.AlreadyInitialized.selector);
        impl.initialize(sponsor, cusd, _config(3));
    }

    // -------------------------------------------------------------- backing

    function test_Back_BackerCanReadOwnPosition() public {
        _join(a, 1, 100 * U);
        (euint64[] memory s, euint64 total) = _x().positionOf(a);
        assertEq(decrypt(s[0], address(m), "a"), 0);
        assertEq(decrypt(s[1], address(m), "a"), 100 * U);
        assertEq(decrypt(total, address(m), "a"), 100 * U);
        assertEq(_balance(a), 0);
    }

    /// The promise the product makes: not even the sponsor can read a bet.
    function test_Back_SponsorCannotReadABet() public {
        _three();
        _refresh();
        (euint64[] memory s, euint64 total) = _x().positionOf(a);
        for (uint256 k; k < 3; ++k) {
            assertFalse(_allowed(euint64.unwrap(s[k]), sponsor));
        }
        assertFalse(_allowed(euint64.unwrap(total), sponsor));
        assertFalse(_allowed(euint64.unwrap(s[1]), b));
        assertTrue(_allowed(euint64.unwrap(s[1]), a));
    }

    function test_Back_UnderMinimumOverBalanceOrBadOptionMovesNothing() public {
        _fund(a, 100 * U);
        _back(a, 1, 9 * U); // under the minimum
        _back(a, 1, 101 * U); // over the balance
        _back(a, 3, 50 * U); // no such option
        _back(a, 255, 50 * U);
        (, euint64 total) = _x().positionOf(a);
        assertEq(plaintextOf(total), 0);
        assertEq(_balance(a), 100 * U);
    }

    function test_Back_TopUpsCountOneBackerPerOption() public {
        _fund(a, 100 * U);
        _back(a, 1, 40 * U);
        _back(a, 1, 40 * U);
        _back(a, 2, 20 * U);
        _join(b, 1, 50 * U);
        _join(c, 0, 50 * U);
        assertEq(_x().betTimes().length, 5);
        assertEq(_x().joinTimes().length, 3);
        _close();
        _publish();
        (uint32 n, uint64[] memory t, uint32[] memory k) = _x().results();
        assertEq(n, 3);
        assertEq(t[0], 50 * U);
        assertEq(t[1], 130 * U);
        assertEq(t[2], 20 * U);
        assertEq(k[0], 1);
        assertEq(k[1], 2);
        assertEq(k[2], 1);
    }

    function test_Back_InviteOnly() public {
        MarketBase.Config memory cfg = _config(3);
        cfg.inviteOnly = true;
        cfg.invites = new address[](1);
        cfg.invites[0] = a;
        m = _create(cfg);
        _join(a, 1, 100 * U);
        _fund(b, 100 * U);
        vm.expectRevert(MarketBase.NotInvited.selector);
        this.backExternal(b, 1, 100 * U);

        address[] memory more = new address[](1);
        more[0] = b;
        vm.prank(sponsor);
        m.invite(more, 0);
        vm.prank(sponsor);
        m.invite(more, 0); // twice: counted once
        assertEq(m.inviteCount(), 2);
        _back(b, 1, 100 * U);
        assertEq(_x().walletCount(), 2);
    }

    function backExternal(address who, uint8 o, uint64 amt) external {
        _back(who, o, amt);
    }

    function test_Back_SponsorRefused() public {
        _fund(sponsor, 100 * U);
        vm.expectRevert(MarketBase.SponsorCannotBack.selector);
        this.backExternal(sponsor, 1, 100 * U);
    }

    /// V1 hole: backing the winner after it was announced.
    function test_Back_RefusedOnceClosed() public {
        _three();
        _fund(d, 500 * U);
        _close();
        vm.expectRevert(MarketBase.WrongPhase.selector);
        this.backExternal(d, 1, 500 * U);
        _publish();
        _resolve(_one(1), _winnerOnly());
        vm.expectRevert(MarketBase.WrongPhase.selector);
        this.backExternal(d, 1, 500 * U);
    }

    function test_ListOption_OpenListing() public {
        vm.prank(a);
        vm.expectRevert(MarketBase.ListingClosed.selector);
        m.listOption("late idea");

        MarketBase.Config memory cfg = _config(3);
        cfg.openListing = true;
        m = _create(cfg);
        _join(a, 1, 100 * U); // backed before the new option existed
        vm.prank(b);
        m.listOption("late idea");
        _join(b, 3, 100 * U);
        _join(c, 3, 300 * U);
        _back(a, 3, 10 * U); // no balance left: records nothing
        _close();
        _publish();
        _resolve(_one(3), _winnerOnly());
        _claim(a);
        _claim(b);
        _claim(c);
        assertEq(_balance(a), 100 * U);
        assertEq(_balance(b), 350 * U);
        assertEq(_balance(c), 1_050 * U);
    }

    // ------------------------------------------------------------ analytics

    function _seen() internal returns (uint32 n, uint64[] memory t, uint32[] memory k) {
        MarketBase.Round[] memory all = _x().rounds();
        MarketBase.Round memory last = all[all.length - 1];
        (euint32 en, euint64[] memory et, euint32[] memory ek) = (last.participants, last.totals, last.backers);
        n = decrypt(en, address(m), "sponsor");
        t = new uint64[](et.length);
        k = new uint32[](et.length);
        for (uint256 i; i < et.length; ++i) {
            t[i] = decrypt(et[i], address(m), "sponsor");
            k[i] = decrypt(ek[i], address(m), "sponsor");
        }
    }

    function test_Analytics_UpdateOnlyAfterACrowdOfNewBackers() public {
        _join(a, 1, 100 * U);
        _join(b, 1, 300 * U);
        _refresh();
        (uint32 n, uint64[] memory t, uint32[] memory k) = _seen();
        assertEq(n, 0);
        assertEq(t[1], 0);
        assertEq(k[1], 0);

        _join(c, 0, 600 * U);
        _refresh();
        (n, t, k) = _seen();
        assertEq(n, 3);
        assertEq(t[0], 600 * U);
        assertEq(t[1], 400 * U);
        assertEq(k[1], 2);

        // One more backer: the sponsor still sees the old figures.
        _join(d, 2, 50 * U);
        _refresh();
        (n, t,) = _seen();
        assertEq(n, 3);
        assertEq(t[2], 0);
    }

    /// Wallets whose bets were refused under encryption must not make up a
    /// batch, or the one real bet in it would be exposed.
    function test_Analytics_EmptyBetsDontCountTowardsTheCrowd() public {
        _join(a, 1, 100 * U);
        _ghost(b);
        _ghost(c);
        _refresh();
        (uint32 n, uint64[] memory t,) = _seen();
        assertEq(n, 0);
        assertEq(t[1], 0);
    }

    function test_Analytics_LiveTotalsStayUnreadable() public {
        _join(a, 1, 100 * U);
        _refresh();
        euint64[] memory t = _x().rounds()[0].totals;
        assertTrue(_allowed(euint64.unwrap(t[1]), sponsor));
        assertFalse(_allowed(euint64.unwrap(t[1]), a));
        // The running total itself is in private storage; only select() output is shared.
    }

    function test_Analytics_OptionAddedBetweenRounds() public {
        _three();
        _refresh();
        vm.prank(sponsor);
        m.listOption("new");
        _refresh();
        (, uint64[] memory t,) = _seen();
        assertEq(t.length, 4);
        assertEq(t[1], 400 * U); // previous figures carried over
        assertEq(t[3], 0);
        assertEq(_x().rounds().length, 2);
        assertEq(_x().joinTimes().length, 3);
    }

    function test_Analytics_OnlySponsorAndFrozenNearClose() public {
        _three();
        vm.prank(a);
        vm.expectRevert(MarketBase.OnlySponsor.selector);
        _x().refreshAnalytics();
        vm.warp(_x().analyticsFreezeAt());
        vm.prank(sponsor);
        vm.expectRevert(MarketBase.AnalyticsFrozen.selector);
        _x().refreshAnalytics();
    }

    // -------------------------------------------------------------- results

    function test_Results_TooFewWalletsVoids() public {
        _join(a, 1, 100 * U);
        _join(b, 1, 100 * U);
        _close();
        _publish();
        assertEq(uint8(m.phase()), uint8(MarketBase.Phase.Void));
        _claim(a);
        assertEq(_balance(a), 100 * U);
        resetHCU();
        vm.prank(sponsor);
        m.withdrawPool();
        assertEq(_balance(sponsor), 1_000 * U);
        vm.prank(sponsor);
        vm.expectRevert(MarketBase.NothingToClaim.selector);
        m.withdrawPool();
        assertEq(_balance(address(m)), 100 * U); // b's stake, still claimable
    }

    /// Enough wallets, too few real backers: zeros come out, then it voids.
    function test_Results_TooFewRealBackersRevealsNothing() public {
        _join(a, 1, 100 * U);
        _ghost(b);
        _ghost(c);
        _close();
        resetHCU();
        _x().requestResults();
        (Plaintexts memory p, bytes memory proof) = decryptPublicWithSignatures(_x().resultHandles());
        for (uint256 i; i < p.length(); ++i) {
            // participants, 3 totals, 3 backer counts, 5 sizes, the top three
            assertEq((i > 0 && i < 4) || i == 12 ? p.uint64At(i) : p.uint32At(i), 0);
        }
        _x().publishResults(p.abiEncoded(), proof);
        assertEq(uint8(m.phase()), uint8(MarketBase.Phase.Void));
        _claim(a);
        assertEq(_balance(a), 100 * U);
    }

    function test_Results_ForgedTotalsRejected() public {
        _three();
        _close();
        _x().requestResults();
        (Plaintexts memory p, bytes memory proof) = decryptPublicWithSignatures(_x().resultHandles());
        bytes memory forged = p.abiEncoded();
        forged[63] = bytes1(uint8(forged[63]) ^ 1);
        vm.expectRevert();
        _x().publishResults(forged, proof);
        vm.expectRevert(MarketBase.BadResults.selector);
        _x().publishResults(hex"00", proof);
        _x().publishResults(p.abiEncoded(), proof);
        vm.expectRevert(MarketBase.WrongPhase.selector);
        _x().publishResults(p.abiEncoded(), proof);
    }

    // -------------------------------------------------------------- rewards

    function test_Rewards_WinnerOnly() public {
        _three();
        _close();
        _publish();
        _resolve(_one(1), _winnerOnly());
        _claim(a);
        _claim(b);
        _claim(c);
        assertEq(_balance(a), 100 * U + 250 * U);
        assertEq(_balance(b), 300 * U + 750 * U);
        assertEq(_balance(c), 600 * U); // stake back, no reward
        assertEq(_balance(address(m)), 0);
    }

    function test_Rewards_SeveralWinnersPlusEqualParticipation() public {
        uint16[] memory s = new uint16[](2);
        s[0] = 5_000;
        s[1] = 2_000;
        MarketBase.Config memory cfg = _config(3);
        cfg.rewardPool = 900 * U;
        cfg.rules = _rules(3_000, false, s); // 30% to everyone, 50/20 to the top two
        m = _create(cfg);
        _three();
        _close();
        _publish();
        uint256[] memory w = new uint256[](2);
        w[0] = 1;
        w[1] = 0;
        _resolve(w, cfg.rules);
        _claim(a);
        _claim(b);
        _claim(c);
        assertEq(_balance(a), 100 * U + 90 * U + 112_500_000);
        assertEq(_balance(b), 300 * U + 90 * U + 337_500_000);
        assertApproxEqAbs(_balance(c), 600 * U + 90 * U + 180 * U, 1); // rounds down
    }

    function test_Rewards_EveryoneByStake() public {
        MarketBase.Config memory cfg = _config(3);
        cfg.rules = _rules(10_000, true, new uint16[](0));
        m = _create(cfg);
        _three();
        _close();
        _publish();
        _resolve(new uint256[](0), cfg.rules);
        _claim(a);
        _claim(c);
        assertEq(_balance(a), 200 * U);
        assertEq(_balance(c), 1_200 * U);
    }

    /// A wallet that never really staked gets no share of "everyone".
    function test_Rewards_EqualShareSkipsEmptyBets() public {
        MarketBase.Config memory cfg = _config(3);
        cfg.rewardPool = 300 * U;
        cfg.rules = _rules(10_000, false, new uint16[](0));
        m = _create(cfg);
        _three();
        _ghost(d);
        _close();
        _publish();
        _resolve(new uint256[](0), cfg.rules);
        _claim(d);
        _claim(a);
        assertEq(_balance(d), 1 * U); // only what it never staked
        assertEq(_balance(a), 200 * U);
    }

    function test_Rewards_UnbackedWinnerPaysBackersNotSponsor() public {
        _three();
        _close();
        _publish();
        _resolve(_one(2), _winnerOnly()); // nobody backed option 2
        _claim(a);
        assertEq(_balance(a), 200 * U);
        vm.prank(sponsor);
        vm.expectRevert(MarketBase.WrongPhase.selector);
        m.withdrawPool();
    }

    function test_Rewards_SealedRulesMustMatch() public {
        uint16[] memory s = new uint16[](2);
        s[0] = 6_000;
        s[1] = 4_000;
        MarketBase.RewardRules memory r = _rules(0, false, s);
        MarketBase.Config memory cfg = _config(3);
        cfg.sealedRules = true;
        cfg.commitment = keccak256(abi.encode(r, SALT));
        delete cfg.rules;
        m = _create(cfg);
        assertEq(_x().rules().sliceBps.length, 0);
        _three();
        _close();
        _publish();

        vm.prank(sponsor);
        vm.expectRevert(MarketBase.CommitmentMismatch.selector);
        m.resolve(_one(1), _winnerOnly(), SALT);

        uint256[] memory w = new uint256[](2);
        w[0] = 0;
        w[1] = 1;
        vm.prank(sponsor);
        vm.expectRevert(MarketBase.CommitmentMismatch.selector);
        m.resolve(w, r, bytes32(0));
        _resolve(w, r);
        _claim(c);
        assertEq(_balance(c), 600 * U + 600 * U);
        assertEq(_x().rules().sliceBps[0], 6_000);
    }

    function test_Resolve_RejectsBadWinners() public {
        _three();
        _close();
        _publish();
        vm.startPrank(sponsor);
        vm.expectRevert(MarketBase.BadWinners.selector);
        m.resolve(new uint256[](0), _winnerOnly(), SALT);
        vm.expectRevert(MarketBase.BadWinners.selector);
        m.resolve(_one(3), _winnerOnly(), SALT);
        vm.stopPrank();
        vm.expectRevert(MarketBase.OnlySponsor.selector);
        m.resolve(_one(1), _winnerOnly(), SALT);
    }

    function test_Resolve_RejectsDuplicateWinner() public {
        uint16[] memory s = new uint16[](2);
        s[0] = 5_000;
        s[1] = 5_000;
        MarketBase.Config memory cfg = _config(3);
        cfg.rules = _rules(0, false, s);
        m = _create(cfg);
        _three();
        _close();
        _publish();
        vm.prank(sponsor);
        vm.expectRevert(MarketBase.BadWinners.selector);
        m.resolve(new uint256[](2), cfg.rules, SALT);
    }

    /// V1 hole: a sponsor who disappears must not lock anything.
    function test_Default_SponsorDisappears() public {
        _three();
        _close();
        _publish();
        vm.expectRevert(MarketBase.TooEarly.selector);
        m.settleByDefault();
        vm.warp(uint256(m.resolveBy()) + 1);
        vm.prank(sponsor);
        vm.expectRevert(MarketBase.WrongPhase.selector);
        m.resolve(_one(1), _winnerOnly(), SALT);
        m.settleByDefault();
        _claim(a);
        _claim(b);
        _claim(c);
        assertEq(_balance(a), 200 * U);
        assertEq(_balance(b), 600 * U);
        assertEq(_balance(c), 1_200 * U);
    }

    /// Stakes come back without the sponsor or any decryption.
    function test_Stake_ReclaimableRightAfterClose() public {
        _three();
        vm.prank(a);
        vm.expectRevert(MarketBase.WrongPhase.selector);
        m.claim();
        _close();
        _claim(a);
        assertEq(_balance(a), 100 * U);
        vm.prank(a);
        vm.expectRevert(MarketBase.NothingToClaim.selector);
        m.claim();

        // V1 hole: reclaiming first must not lose or double the reward.
        _publish();
        _resolve(_one(1), _winnerOnly());
        _claim(a);
        assertEq(_balance(a), 350 * U);
        vm.prank(a);
        vm.expectRevert(MarketBase.NothingToClaim.selector);
        m.claim();
        _claim(b);
        _claim(c);
        assertEq(_balance(address(m)), 0);
    }

    function test_VoidAbandoned_WhenTotalsNeverDecrypt() public {
        _three();
        _close();
        _x().requestResults();
        vm.warp(uint256(m.resolveBy()) + 30 days);
        vm.expectRevert(MarketBase.TooEarly.selector);
        m.voidAbandoned();
        vm.warp(block.timestamp + 1);
        m.voidAbandoned();
        _claim(b);
        assertEq(_balance(b), 300 * U);
    }

    function test_Cancel_OnlyBeforeAnyoneBacks() public {
        Market first = m;
        vm.prank(sponsor);
        first.cancel();
        assertEq(uint8(first.phase()), uint8(MarketBase.Phase.Void));

        m = _create(_config(3));
        _join(a, 1, 100 * U);
        vm.prank(sponsor);
        vm.expectRevert(MarketBase.AlreadyBacked.selector);
        m.cancel();
    }

    /// Money in equals money out, minus rounding dust, at sizes that broke
    /// V1's 64-bit math.
    function testFuzz_Conservation(uint64[4] memory amt, uint8[4] memory opt, uint8 win, uint64 pool, uint16 part)
        public
    {
        pool = uint64(bound(pool, 1, 1e18));
        part = uint16(bound(part, 0, 9_999));
        uint16[] memory s = new uint16[](1);
        s[0] = 10_000 - part;
        MarketBase.Config memory cfg = _config(3);
        cfg.rewardPool = pool;
        cfg.rules = _rules(part, pool % 2 == 0, s);
        m = _create(cfg);
        address[4] memory who = [a, b, c, d];
        uint256 staked;
        for (uint256 i; i < 4; ++i) {
            amt[i] = uint64(bound(amt[i], 10 * U, 1e18));
            staked += amt[i];
            _join(who[i], opt[i] % 3, amt[i]);
        }
        _close();
        _publish();
        _resolve(_one(win % 3), cfg.rules);
        uint256 out;
        for (uint256 i; i < 4; ++i) {
            _claim(who[i]);
            uint64 got = _balance(who[i]);
            assertGe(got, amt[i]); // the claim really paid, and nobody loses stake
            out += got;
        }
        uint256 total = staked + pool;
        assertLe(out, total);
        assertLe(total - out, 12);
    }

    // ------------------------------------------------- 18-decimal underlying

    /// BNB Chain's USDT and USDC have 18 decimals; the wrapper maps them to 6.
    function test_EighteenDecimalUnderlying() public {
        _deploy(18);
        assertEq(cusd.rate(), 1e12);
        m = _create(_config(3));
        assertEq(_balance(address(m)), 1_000 * U);
        _join(a, 1, 50_000 * U); // V1 capped 18-decimal tokens at ~18.4
        _join(b, 1, 150_000 * U);
        _join(c, 0, 100 * U);
        _close();
        _publish();
        _resolve(_one(1), _winnerOnly());
        _claim(a);
        assertApproxEqAbs(_balance(a), 50_250 * U, 1); // rounds down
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

    function test_Limits_TwelveOptionsFiveWinners() public {
        uint16[] memory s = new uint16[](5);
        for (uint256 i; i < 5; ++i) {
            s[i] = 1_600;
        }
        MarketBase.Config memory cfg = _config(12);
        cfg.rules = _rules(2_000, true, s);
        uint256 raw = uint256(cfg.rewardPool);
        usd.mint(sponsor, raw);
        vm.prank(sponsor);
        usd.approve(address(factory), raw);
        resetHCU();
        vm.prank(sponsor);
        uint256 g = gasleft();
        m = Market(factory.createMarket(cfg));
        _log("create", g - gasleft());

        for (uint8 i; i < 6; ++i) {
            _fund(_user(i), 200 * U);
            g = gasleft();
            _back(_user(i), i, 100 * U);
            if (i == 0) _log("first back", g - gasleft());
        }
        g = gasleft();
        _back(_user(0), 1, 100 * U);
        _log("top-up back", g - gasleft());
        g = gasleft();
        _refresh();
        _log("refresh", g - gasleft());
        _close();
        resetHCU();
        g = gasleft();
        _x().requestResults();
        _log("requestResults", g - gasleft());
        (Plaintexts memory p, bytes memory proof) = decryptPublicWithSignatures(_x().resultHandles());
        _x().publishResults(p.abiEncoded(), proof);
        uint256[] memory w = new uint256[](5);
        for (uint256 i; i < 5; ++i) {
            w[i] = i;
        }
        _resolve(w, cfg.rules);
        g = gasleft();
        _claim(_user(0));
        _log("claim", g - gasleft());
        assertGt(_balance(_user(0)), 200 * U);
    }

    // --------------------------------------------------------------- helper

    function _allowed(bytes32 handle, address who) internal view returns (bool) {
        return IACLView(ZamaConfig.getCoprocessorConfig().ACLAddress).persistAllowed(handle, who);
    }
}

interface IACLView {
    function persistAllowed(bytes32 handle, address account) external view returns (bool);
}
