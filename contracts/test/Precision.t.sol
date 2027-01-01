// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import "./Base.t.sol";
import {PrecisionMarket as Pool} from "../src/PrecisionMarket.sol";
import {PrecisionMarketFactory} from "../src/PrecisionMarketFactory.sol";

contract MockFeed {
    uint8 public decimals = 8;
    mapping(uint80 => int256) internal _value;
    mapping(uint80 => uint256) internal _at;

    function set(uint80 id, int256 value, uint256 at) external {
        (_value[id], _at[id]) = (value, at);
    }

    function getRoundData(uint80 id) external view returns (uint80, int256, uint256, uint256, uint80) {
        return (id, _value[id], _at[id], _at[id], id);
    }
}

interface IACLReader {
    function persistAllowed(bytes32 handle, address account) external view returns (bool);
    function isAllowedForDecryption(bytes32 handle) external view returns (bool);
}

/// @dev Players, entries and payouts, shared with the oracle's tests.
abstract contract PrecisionBase is MarketTestBase {
    PrecisionMarketFactory internal pools;
    Pool internal p;
    address internal maker = makeAddr("maker");
    address internal judge = makeAddr("judge");

    function setUp() public virtual override {
        super.setUp();
        _deploy(6);
        pools = new PrecisionMarketFactory(address(new Pool()), factory);
    }

    /*//////////////////////////////////////////////////////////////
                                HELPERS
    //////////////////////////////////////////////////////////////*/

    function _named() internal view returns (Pool.Config memory c) {
        c.metadata = "What share of the crowd backs grant rounds?";
        c.unit = "%";
        c.from = judge;
        c.decimals = 2;
        c.closesAt = uint40(block.timestamp + 2 days);
        c.answerAt = uint40(block.timestamp + 3 days);
        c.resolveBy = uint40(block.timestamp + 6 days);
        c.cutoff = 10_00; // ten points
        c.minStake = 10 * U;
        c.maxStake = 1_000 * U;
        c.crowd = 3;
    }

    function _open(Pool.Config memory c) internal returns (Pool) {
        uint256 raw = uint256(c.bonus) * cusd.rate();
        usd.mint(maker, raw);
        vm.startPrank(maker);
        usd.approve(address(pools), raw);
        Pool made = Pool(pools.createMarket(c));
        vm.stopPrank();
        return made;
    }

    function _refused(Pool.Config memory c, bytes4 why) internal {
        vm.prank(maker);
        vm.expectRevert(why);
        pools.createMarket(c);
    }

    function _give(address who, uint64 amount) internal {
        uint256 raw = uint256(amount) * cusd.rate();
        usd.mint(who, raw);
        vm.startPrank(who);
        usd.approve(address(cusd), raw);
        cusd.wrap(who, raw);
        cusd.setOperator(address(p), uint48(block.timestamp + 365 days));
        vm.stopPrank();
    }

    function _input(address who, uint64 guess, uint64 amount)
        internal
        returns (externalEuint64 g, externalEuint64 a, bytes memory proof)
    {
        EncryptedInput memory e = encryptValues(tvUint64(guess), tvUint64(amount), address(p), who);
        return (e.externalEuint64At(0), e.externalEuint64At(1), e.inputProof());
    }

    function _predict(address who, uint64 guess, uint64 amount) internal {
        (externalEuint64 g, externalEuint64 a, bytes memory proof) = _input(who, guess, amount);
        resetHCU();
        vm.prank(who);
        p.predict(g, a, proof);
    }

    function _play(uint256 i, uint64 guess, uint64 amount) internal returns (address who) {
        who = _user(i);
        _give(who, amount);
        _predict(who, guess, amount);
    }

    function _say(uint64 value) internal {
        vm.warp(p.config().answerAt);
        vm.prank(judge);
        p.answerNamed(value);
    }

    function _count() internal {
        while (p.phase() == Pool.Phase.Scoring) {
            resetHCU();
            p.score(5);
        }
        if (p.phase() != Pool.Phase.Counting) return;
        (Plaintexts memory t, bytes memory proof) = decryptPublicWithSignatures(p.resultHandles());
        p.publish(t.abiEncoded(), proof);
    }

    function _paid(address who) internal returns (uint64) {
        uint64 before = _balance(who);
        resetHCU();
        vm.prank(who);
        p.claim();
        return _balance(who) - before;
    }

    function _points(address who) internal returns (uint64) {
        (,, euint64 pts) = p.positionOf(who);
        return plaintextOf(pts);
    }

    function _stakeOf(address who) internal returns (uint64) {
        (, euint64 s,) = p.positionOf(who);
        return plaintextOf(s);
    }

    /*//////////////////////////////////////////////////////////////
                                PAYOUTS
    //////////////////////////////////////////////////////////////*/

    /// The worked example: 40% is right, and the cutoff is 20 points.
}

contract PrecisionTest is PrecisionBase {
    function test_CloserPaysMore() public {
        Pool.Config memory c = _named();
        c.cutoff = 20_00;
        p = _open(c);
        address[4] memory who =
            [_play(0, 40_00, 100 * U), _play(1, 44_00, 100 * U), _play(2, 50_00, 100 * U), _play(3, 65_00, 100 * U)];
        _say(40_00);
        _count();
        assertEq(uint8(p.phase()), uint8(Pool.Phase.Settled));
        assertEq(p.finalPeople(), 4);
        assertEq(p.finalStaked(), 400 * U);
        assertEq(_points(who[1]), 100 * U * 8_000);
        assertApproxEqAbs(_paid(who[0]), 173_913_043, 1);
        assertApproxEqAbs(_paid(who[1]), 139_130_434, 1);
        assertApproxEqAbs(_paid(who[2]), 86_956_521, 1);
        assertEq(_paid(who[3]), 0);
        assertLe(_balance(address(p)), 4);
    }

    function test_BonusGoesToPlayers_AndSameGuessPaysByStake() public {
        Pool.Config memory c = _named();
        c.bonus = 500 * U;
        p = _open(c);
        address a = _play(0, 41_30, 100 * U);
        address b = _play(1, 41_30, 200 * U);
        address d = _play(2, 41_30, 200 * U);
        _say(41_30);
        _count();
        assertApproxEqAbs(_paid(a), 200 * U, 1);
        assertApproxEqAbs(_paid(b), 400 * U, 1);
        assertApproxEqAbs(_paid(d), 400 * U, 1);
        vm.prank(maker);
        vm.expectRevert(Pool.WrongPhase.selector);
        p.withdrawBonus();
    }

    /// Whatever people guess and stake: the pot is never overdrawn, everyone
    /// gets their part of it to the unit, and closer never earns less per unit.
    function testFuzz_PaysOutThePot(uint256 seed, bool relative) public {
        Pool.Config memory c = _named();
        c.relative = relative;
        c.bonus = uint64(seed % 3) * 77 * U;
        c.maxStake = 2 ** 40;
        c.crowd = 3;
        uint64 truth = uint64(bound(uint256(keccak256(abi.encode(seed, "t"))), 0, relative ? 2 ** 50 - 1 : 100_00));
        p = _open(c);
        uint256 n = 4;
        address[] memory who = new address[](n);
        uint64[] memory g = new uint64[](n);
        uint64[] memory s = new uint64[](n);
        uint256 pot = c.bonus;
        for (uint256 i; i < n; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            uint256 span = relative ? uint256(truth) / 8 + 1 : 15_00;
            uint256 lo = truth > span ? truth - span : 0;
            g[i] = uint64(bound(r, lo, uint256(truth) + span > 2 ** 50 - 1 ? 2 ** 50 - 1 : uint256(truth) + span));
            s[i] = uint64(bound(r >> 64, c.minStake, c.maxStake));
            pot += s[i];
            who[i] = _play(i, g[i], s[i]);
        }
        _say(truth);
        _count();
        uint256 reach = p.reach();
        uint256[] memory pts = new uint256[](n);
        uint256 sum;
        for (uint256 i; i < n; ++i) {
            uint256 off = g[i] > truth ? g[i] - truth : truth - g[i];
            pts[i] = s[i] * (off >= reach ? 0 : ((reach - off) * 10_000) / reach);
            sum += pts[i];
        }
        uint256 paid;
        for (uint256 i; i < n; ++i) {
            uint256 got = _paid(who[i]);
            paid += got;
            assertApproxEqAbs(got, sum == 0 ? s[i] : (pot * pts[i]) / sum, 1);
        }
        if (sum != 0) assertApproxEqAbs(paid, pot, n);
        assertLe(paid, pot);
    }

    function test_NobodyClose_EveryoneRefunded() public {
        Pool.Config memory c = _named();
        c.bonus = 50 * U;
        p = _open(c);
        address[3] memory who = [_play(0, 80_00, 100 * U), _play(1, 90_00, 20 * U), _play(2, 60_00, 30 * U)];
        _say(10_00);
        _count();
        assertEq(uint8(p.phase()), uint8(Pool.Phase.Void));
        assertEq(_paid(who[0]), 100 * U);
        assertEq(_paid(who[1]), 20 * U);
        assertEq(_paid(who[2]), 30 * U);
        vm.expectRevert(Pool.OnlyCreator.selector);
        p.withdrawBonus();
        vm.startPrank(maker);
        p.withdrawBonus();
        vm.expectRevert(Pool.NothingToClaim.selector);
        p.withdrawBonus();
        vm.stopPrank();
        assertEq(_balance(maker), 50 * U);
        assertEq(_balance(address(p)), 0);
    }

    /*//////////////////////////////////////////////////////////////
                             PREDICTIONS
    //////////////////////////////////////////////////////////////*/

    function test_BadEntriesCountForNothing_AndCanBeRetried() public {
        p = _open(_named());
        address small = _user(0);
        _give(small, 500 * U);
        _predict(small, 40_00, 5 * U); // under the minimum
        assertEq(_stakeOf(small), 0);
        address big = _user(1);
        _give(big, 5_000 * U);
        _predict(big, 40_00, 2_000 * U); // over the maximum
        address poor = _user(2);
        _give(poor, 20 * U);
        _predict(poor, 40_00, 300 * U); // more than they have
        address wild = _user(3);
        _give(wild, 100 * U);
        _predict(wild, 2 ** 50, 100 * U); // off the scale
        assertEq(_stakeOf(big), 0);
        assertEq(_stakeOf(poor), 0);
        assertEq(_stakeOf(wild), 0);
        assertEq(_balance(wild), 100 * U);

        _predict(small, 41_00, 100 * U);
        assertEq(_stakeOf(small), 100 * U);
        // A second one doesn't replace or add to the first.
        _predict(small, 99_00, 100 * U);
        assertEq(_stakeOf(small), 100 * U);
        assertEq(_balance(small), 400 * U);
        (euint64 g,,) = p.positionOf(small);
        assertEq(plaintextOf(g), 41_00);

        _play(4, 45_00, 50 * U);
        _play(5, 46_00, 50 * U);
        _say(41_00);
        _count();
        assertEq(p.finalPeople(), 3);
        assertEq(p.finalStaked(), 200 * U);
        assertEq(_paid(poor), 0);
    }

    function test_TooFewRealPlayers_NothingRevealed() public {
        p = _open(_named());
        address a = _play(0, 40_00, 100 * U);
        address b = _play(1, 44_00, 60 * U);
        address ghost = _user(2);
        _give(ghost, 1 * U);
        _predict(ghost, 40_00, 1 * U);
        _say(40_00);
        while (p.phase() == Pool.Phase.Scoring) p.score(5);
        (Plaintexts memory t, bytes memory proof) = decryptPublicWithSignatures(p.resultHandles());
        assertEq(keccak256(t.abiEncoded()), keccak256(abi.encode(0, 0, 0)));
        p.publish(t.abiEncoded(), proof);
        assertEq(uint8(p.phase()), uint8(Pool.Phase.Void));
        assertEq(_paid(a), 100 * U);
        assertEq(_paid(b), 60 * U);
    }

    function test_OnlyThePlayerCanReadTheirEntry() public {
        p = _open(_named());
        address a = _play(0, 40_00, 100 * U);
        (euint64 g, euint64 s,) = p.positionOf(a);
        for (uint256 i; i < 2; ++i) {
            bytes32 h = euint64.unwrap(i == 0 ? g : s);
            IACLReader acl = IACLReader(ZamaConfig.getCoprocessorConfig().ACLAddress);
            assertTrue(acl.persistAllowed(h, a));
            assertFalse(acl.persistAllowed(h, maker));
            assertFalse(acl.persistAllowed(h, judge));
            assertFalse(acl.isAllowedForDecryption(h));
        }
    }

    function test_NoPredictionsAfterClose() public {
        p = _open(_named());
        address a = _user(0);
        _give(a, 100 * U);
        (externalEuint64 g, externalEuint64 s, bytes memory proof) = _input(a, 1, 100 * U);
        vm.warp(p.config().closesAt);
        vm.prank(a);
        vm.expectRevert(Pool.WrongPhase.selector);
        p.predict(g, s, proof);
    }

    /*//////////////////////////////////////////////////////////////
                              THE ANSWER
    //////////////////////////////////////////////////////////////*/

    function test_NamedAnswer_WhoAndWhen() public {
        p = _open(_named());
        assertFalse(p.mayPlay(judge));
        for (uint256 i; i < 3; ++i) _play(i, 40_00, 100 * U);
        vm.startPrank(judge);
        vm.expectRevert(Pool.WrongPhase.selector);
        p.answerNamed(1);
        vm.warp(p.config().closesAt);
        vm.expectRevert(Pool.TooEarly.selector);
        p.answerNamed(1);
        vm.warp(p.config().answerAt);
        vm.expectRevert(Pool.BadAnswer.selector);
        p.answerNamed(2 ** 50);
        vm.stopPrank();
        vm.expectRevert(Pool.OnlyResolver.selector);
        p.answerNamed(1);
        vm.expectRevert(Pool.WrongSource.selector);
        p.answerFromSignal();
        vm.expectRevert(Pool.WrongSource.selector);
        p.answerFromFeed(1);
        vm.prank(judge);
        p.answerNamed(40_00);
        vm.prank(judge);
        vm.expectRevert(Pool.WrongPhase.selector);
        p.answerNamed(41_00);
        vm.expectRevert(Pool.TooEarly.selector);
        p.refund();
    }

    function test_NoAnswerInTime_Refund() public {
        p = _open(_named());
        address a = _play(0, 40_00, 100 * U);
        vm.warp(p.config().resolveBy);
        vm.expectRevert(Pool.TooEarly.selector);
        p.refund();
        vm.warp(p.config().resolveBy + 1);
        vm.prank(judge);
        vm.expectRevert(Pool.TooLate.selector);
        p.answerNamed(1);
        p.refund();
        assertEq(_paid(a), 100 * U);
        vm.prank(a);
        vm.expectRevert(Pool.NothingToClaim.selector);
        p.claim();
    }

    function test_NeverCounted_Refund() public {
        p = _open(_named());
        address a = _play(0, 40_00, 100 * U);
        _play(1, 40_00, 100 * U);
        _play(2, 40_00, 100 * U);
        _say(40_00);
        p.score(2);
        vm.warp(uint256(p.config().resolveBy) + 7 days);
        vm.expectRevert(Pool.TooEarly.selector);
        p.refund();
        vm.warp(uint256(p.config().resolveBy) + 7 days + 1);
        p.refund();
        assertEq(_paid(a), 100 * U);
    }

    function _feed() internal returns (Pool.Config memory c, MockFeed f) {
        f = new MockFeed();
        c = _named();
        c.source = Pool.Source.Feed;
        c.from = address(f);
        c.relative = true;
        c.cutoff = 5_00; // 5% away earns nothing
    }

    function test_FeedAnswer_OnlyTheFirstRoundCounts() public {
        (Pool.Config memory c, MockFeed f) = _feed();
        p = _open(c);
        address close = _play(0, 600_00, 100 * U);
        address off = _play(1, 612_00, 100 * U);
        address far = _play(2, 700_00, 100 * U);
        uint256 t = c.answerAt;
        f.set(1, 500e8, t - 100);
        f.set(2, 550e8, t - 1);
        f.set(3, 600e8 + 12_345, t); // cut to two decimals
        f.set(4, 650e8, t + 60);
        f.set(9, 650e8, t + 60);
        vm.warp(t + 100);
        vm.expectRevert(Pool.BadRound.selector);
        p.answerFromFeed(2);
        vm.expectRevert(Pool.BadRound.selector);
        p.answerFromFeed(4);
        vm.expectRevert(Pool.BadRound.selector);
        p.answerFromFeed(9); // nothing known about the round before
        p.answerFromFeed(3);
        assertEq(p.answer(), 600_00);
        assertEq(p.reach(), 30_00);
        _count();
        // 1 and 1 - 12/30, of a pot of 300
        assertApproxEqAbs(_paid(close), 187_500_000, 1);
        assertApproxEqAbs(_paid(off), 112_500_000, 1);
        assertEq(_paid(far), 0);
    }

    function test_FeedAnswer_BadPriceRefused() public {
        (Pool.Config memory c, MockFeed f) = _feed();
        p = _open(c);
        f.set(1, 1, c.answerAt - 1);
        f.set(2, 0, c.answerAt);
        vm.warp(c.answerAt);
        vm.expectRevert(Pool.BadAnswer.selector);
        p.answerFromFeed(2);
    }

    /*//////////////////////////////////////////////////////////////
                      ANSWERS FROM AN OPPORTUNITY MARKET
    //////////////////////////////////////////////////////////////*/

    function _signal(Pool.Metric metric, uint8 option) internal view returns (Pool.Config memory c) {
        c = _named();
        c.source = Pool.Source.Signal;
        c.from = address(m);
        c.metric = metric;
        c.option = option;
        c.answerAt = m.closesAt();
        c.resolveBy = c.answerAt + 5 days;
    }

    /// Option 1: 3 of 5 backers, 600 of 1,000 USDC. Option 0: 2 and 400.
    function _crowd() internal {
        _join(_user(100), 1, 100 * U);
        _join(_user(101), 1, 200 * U);
        _join(_user(102), 1, 300 * U);
        _join(_user(103), 0, 300 * U);
        _join(_user(104), 0, 100 * U);
    }

    function test_SignalAnswers() public {
        m = _create(_config(3));
        Pool people = _open(_signal(Pool.Metric.People, 1));
        Pool money = _open(_signal(Pool.Metric.Money, 0));
        Pool sure = _open(_signal(Pool.Metric.Conviction, 1));
        Pool few = _open(_signal(Pool.Metric.Conviction, 0));
        Pool[4] memory all = [people, money, sure, few];
        address[4][3] memory who;
        for (uint256 i; i < 4; ++i) {
            p = all[i];
            for (uint256 j; j < 3; ++j) who[j][i] = _play(10 * i + j, uint64(60_00 + j * 100), 100 * U);
        }
        _crowd();
        _close();
        vm.expectRevert(Pool.NoAnswerYet.selector);
        people.answerFromSignal();
        _publish();
        for (uint256 i; i < 4; ++i) all[i].answerFromSignal();
        assertEq(people.answer(), 60_00);
        assertEq(money.answer(), 40_00);
        assertEq(sure.answer(), 100_00); // 200 each, the market's average too
        assertEq(uint8(few.phase()), uint8(Pool.Phase.Void)); // two backers say nothing

        p = people;
        _count();
        // closeness 1, 0.9 and 0.8 of a pot of 300
        assertApproxEqAbs(_paid(who[0][0]), 111_111_111, 1);
        assertApproxEqAbs(_paid(who[1][0]), 100_000_000, 1);
        assertApproxEqAbs(_paid(who[2][0]), 88_888_888, 1);
        p = few;
        assertEq(_paid(who[0][3]), 100 * U);
    }

    function test_SignalCalledOff_Refund() public {
        m = _create(_config(2));
        p = _open(_signal(Pool.Metric.People, 0));
        address a = _play(0, 50_00, 100 * U);
        vm.prank(sponsor);
        m.cancel();
        _close();
        p.answerFromSignal();
        assertEq(_paid(a), 100 * U);
    }

    function test_CrowdAndSponsorCannotPlay() public {
        MarketBase.Config memory mc = _config(2);
        mc.inviteOnly = true;
        mc.invites = new address[](1);
        mc.invites[0] = _user(50);
        m = _create(mc);
        p = _open(_signal(Pool.Metric.People, 0));
        assertFalse(p.mayPlay(sponsor));
        assertFalse(p.mayPlay(_user(50)));
        assertTrue(p.mayPlay(_user(51)));
        _give(_user(50), 100 * U);
        (externalEuint64 g, externalEuint64 s, bytes memory proof) = _input(_user(50), 1, 100 * U);
        vm.prank(_user(50));
        vm.expectRevert(Pool.CannotPlay.selector);
        p.predict(g, s, proof);

        m = _create(_config(2));
        p = _open(_signal(Pool.Metric.People, 0));
        _join(_user(60), 0, 20 * U);
        assertFalse(p.mayPlay(_user(60)));
    }

    /*//////////////////////////////////////////////////////////////
                                 SETUP
    //////////////////////////////////////////////////////////////*/

    function test_BadConfigsRefused() public {
        bytes4 bad = Pool.BadConfig.selector;
        Pool.Config memory c = _named();
        c.crowd = 2;
        _refused(c, bad);
        c = _named();
        c.cutoff = 0;
        _refused(c, bad);
        c = _named();
        (c.relative, c.cutoff) = (true, 10_001);
        _refused(c, bad);
        c = _named();
        c.maxStake = 2 ** 40 + 1;
        _refused(c, bad);
        c = _named();
        c.answerAt = c.closesAt - 1;
        _refused(c, bad);
        c = _named();
        c.resolveBy = c.answerAt;
        _refused(c, bad);
        m = _create(_config(2));
        c = _signal(Pool.Metric.People, 2);
        _refused(c, bad);
        c = _signal(Pool.Metric.People, 1);
        c.answerAt += 1;
        _refused(c, bad);
        c = _signal(Pool.Metric.People, 1);
        c.from = address(this);
        _refused(c, PrecisionMarketFactory.NotASignal.selector);
        Pool made = _open(_named());
        vm.expectRevert(Pool.AlreadyInitialized.selector);
        made.initialize(maker, cusd, _named());
        Pool bare = Pool(pools.implementation());
        vm.expectRevert(Pool.AlreadyInitialized.selector);
        bare.initialize(maker, cusd, _named());
        assertEq(pools.getMarkets(0, 10).length, 1);
    }

    /// Forged totals don't pass Zama's signature check.
    function test_ForgedTotalsRefused() public {
        p = _open(_named());
        for (uint256 i; i < 3; ++i) _play(i, 40_00, 100 * U);
        _say(40_00);
        while (p.phase() == Pool.Phase.Scoring) p.score(5);
        (, bytes memory proof) = decryptPublicWithSignatures(p.resultHandles());
        vm.expectRevert();
        p.publish(abi.encode(uint32(3), uint64(300 * U), uint64(1)), proof);
        vm.expectRevert(Pool.BadResults.selector);
        p.publish("", proof);
    }

    /// The most players one transaction can score inside Zama's limits.
    function test_ScoreBatchFits() public {
        p = _open(_named());
        for (uint256 i; i < 12; ++i) _play(i, uint64(40_00 + i * 37), 100 * U);
        _say(40_00);
        uint256 best;
        for (uint256 n = 1; n <= 12; ++n) {
            uint256 snap = vm.snapshotState();
            resetHCU();
            uint256 g = gasleft();
            try p.score(n) {
                best = n;
                emit log_named_uint(string.concat("gas for ", vm.toString(n)), g - gasleft());
            } catch {}
            vm.revertToState(snap);
            if (best < n) break;
        }
        emit log_named_uint("most per transaction", best);
        assertGe(best, 5);
    }
}
