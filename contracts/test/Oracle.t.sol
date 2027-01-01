// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import "./Precision.t.sol";
import {AnswerOracle} from "../src/AnswerOracle.sol";

contract OracleTest is PrecisionBase {
    AnswerOracle internal oracle;
    uint256 internal constant BOND = 100e6;
    address internal ada = makeAddr("ada");
    address internal ben = makeAddr("ben");
    address[3] internal seats = [makeAddr("seat 1"), makeAddr("seat 2"), makeAddr("seat 3")];

    function setUp() public override {
        super.setUp();
        oracle = new AnswerOracle(pools, BOND, 1 hours, 1 days, _seats(), 2);
        for (uint256 i; i < 2; ++i) {
            address who = i == 0 ? ada : ben;
            usd.mint(who, BOND);
            vm.prank(who);
            usd.approve(address(oracle), BOND);
        }
    }

    function _seats() internal view returns (address[] memory s) {
        s = new address[](3);
        for (uint256 i; i < 3; ++i) {
            s[i] = seats[i];
        }
    }

    function _asked() internal returns (address) {
        Pool.Config memory c = _named();
        c.from = address(oracle);
        p = _open(c);
        _play(1, 40_00, 100 * U);
        _play(2, 45_00, 100 * U);
        _play(3, 90_00, 100 * U);
        vm.warp(c.answerAt);
        return address(p);
    }

    function _status() internal view returns (AnswerOracle.Status s) {
        (s,,,,,) = oracle.answers(address(p));
    }

    function _vote(uint256 seat, uint64 value) internal {
        vm.prank(seats[seat]);
        oracle.vote(address(p), value);
    }

    function _disputed() internal returns (address m) {
        m = _asked();
        vm.prank(ada);
        oracle.propose(m, 40_00, "the page");
        vm.prank(ben);
        oracle.challenge(m, 45_00, "the same page");
    }

    function test_UnchallengedAnswerPaysOut() public {
        address m = _asked();
        vm.prank(ada);
        oracle.propose(m, 40_00, "https://example.com");
        assertEq(usd.balanceOf(ada), 0);
        vm.expectRevert(AnswerOracle.WindowOpen.selector);
        oracle.finalize(m);

        skip(1 hours);
        vm.prank(ben);
        vm.expectRevert(AnswerOracle.WindowOver.selector);
        oracle.challenge(m, 41_00, "");
        oracle.finalize(m);
        assertEq(p.answer(), 40_00);
        assertEq(usd.balanceOf(ada), BOND);
        _count();
        // Scores 1, 0.5 and 0 on equal stakes of 300 in all.
        assertApproxEqAbs(_paid(_user(1)), 200 * U, 1);
        assertApproxEqAbs(_paid(_user(2)), 100 * U, 1);
        assertEq(_paid(_user(3)), 0);

        vm.expectRevert(AnswerOracle.WrongStatus.selector);
        oracle.finalize(m);
    }

    function test_CouncilBacksTheChallenger() public {
        address m = _disputed();
        skip(2 hours);
        vm.expectRevert(AnswerOracle.WrongStatus.selector);
        oracle.finalize(m);
        _vote(0, 45_00);
        assertFalse(p.answered());
        _vote(1, 45_00);
        assertEq(p.answer(), 45_00);
        assertEq(usd.balanceOf(ben), 2 * BOND);
        assertEq(usd.balanceOf(ada), 0);
        assertEq(usd.balanceOf(address(oracle)), 0);
    }

    function test_CouncilBacksTheProposer() public {
        _disputed();
        _vote(0, 40_00);
        _vote(2, 40_00);
        assertEq(p.answer(), 40_00);
        assertEq(usd.balanceOf(ada), 2 * BOND);
    }

    function test_CouncilCanChangeVotesAndPickAThirdNumber() public {
        _disputed();
        _vote(0, 40_00);
        _vote(0, 40_00); // the same member twice is still one vote
        assertFalse(p.answered());
        _vote(0, 42_00);
        assertEq(oracle.votes(address(p), 40_00), 0);
        _vote(1, 40_00);
        assertFalse(p.answered());
        _vote(2, 42_00);
        assertEq(p.answer(), 42_00);
        assertEq(usd.balanceOf(ben), 2 * BOND); // the proposal was wrong
    }

    function test_SilentCouncilMeansRefunds() public {
        address m = _disputed();
        vm.expectRevert(AnswerOracle.NotDue.selector);
        oracle.expire(m);
        vm.warp(p.config().resolveBy + 1);
        vm.prank(seats[0]);
        oracle.vote(m, 40_00);
        vm.prank(seats[1]);
        vm.expectRevert(Pool.TooLate.selector); // the market no longer takes it
        oracle.vote(m, 40_00);
        oracle.expire(m);
        assertEq(usd.balanceOf(ada), BOND);
        assertEq(usd.balanceOf(ben), BOND);
        p.refund();
        assertEq(_paid(_user(3)), 100 * U);
    }

    function test_ForgottenProposalReturnsItsBond() public {
        address m = _asked();
        vm.prank(ada);
        oracle.propose(m, 40_00, "");
        vm.warp(p.config().resolveBy + 1);
        vm.expectRevert(Pool.TooLate.selector);
        oracle.finalize(m);
        oracle.expire(m);
        assertEq(usd.balanceOf(ada), BOND);
        assertEq(uint8(_status()), uint8(AnswerOracle.Status.Expired));
    }

    function test_WhoCanProposeAndWhen() public {
        Pool.Config memory c = _named();
        p = _open(c); // answered by a wallet, not the oracle
        vm.warp(c.answerAt);
        vm.startPrank(ada);
        vm.expectRevert(AnswerOracle.NotOurs.selector);
        oracle.propose(address(p), 1, "");
        vm.expectRevert(AnswerOracle.NotOurs.selector);
        oracle.propose(address(factory), 1, "");
        vm.stopPrank();

        c = _named();
        c.from = address(oracle);
        p = _open(c);
        address player = _play(1, 40_00, 100 * U);
        vm.prank(ada);
        vm.expectRevert(AnswerOracle.NotDue.selector);
        oracle.propose(address(p), 1, "");
        vm.warp(c.answerAt);
        vm.prank(player);
        vm.expectRevert(AnswerOracle.HasPlayed.selector);
        oracle.propose(address(p), 1, "");
        vm.startPrank(ada);
        vm.expectRevert(AnswerOracle.OutOfRange.selector);
        oracle.propose(address(p), 2 ** 50, "");
        vm.warp(c.resolveBy - 1 days);
        vm.expectRevert(AnswerOracle.TooLateToPropose.selector);
        oracle.propose(address(p), 1, "");
        vm.stopPrank();
    }

    function test_OnlyOneProposalAndOneChallenge() public {
        address m = _asked();
        vm.startPrank(ada);
        oracle.propose(m, 40_00, "");
        vm.expectRevert(AnswerOracle.WrongStatus.selector);
        oracle.propose(m, 41_00, "");
        vm.expectRevert(AnswerOracle.SameNumber.selector);
        oracle.challenge(m, 40_00, "");
        vm.stopPrank();
        vm.prank(ben);
        oracle.challenge(m, 41_00, "");
        vm.expectRevert(AnswerOracle.WrongStatus.selector);
        oracle.challenge(m, 42_00, "");
    }

    function test_OnlyNeutralCouncilMembersVote() public {
        address m = _asked();
        usd.mint(seats[0], BOND);
        vm.startPrank(seats[0]);
        usd.approve(address(oracle), BOND);
        oracle.propose(m, 40_00, "");
        vm.stopPrank();
        vm.prank(ben);
        oracle.challenge(m, 45_00, "");
        vm.expectRevert(AnswerOracle.OnlyCouncil.selector);
        _vote(0, 40_00); // it's their own proposal
        vm.prank(ada);
        vm.expectRevert(AnswerOracle.OnlyCouncil.selector);
        oracle.vote(m, 40_00);
    }

    function test_CouncilMemberWhoPlayedCannotVote() public {
        Pool.Config memory c = _named();
        c.from = address(oracle);
        p = _open(c);
        _give(seats[0], 100 * U);
        _predict(seats[0], 40_00, 100 * U);
        _play(2, 45_00, 100 * U);
        _play(3, 45_00, 100 * U);
        vm.warp(c.answerAt);
        vm.prank(ada);
        oracle.propose(address(p), 40_00, "");
        vm.prank(ben);
        oracle.challenge(address(p), 45_00, "");
        vm.prank(seats[0]);
        vm.expectRevert(AnswerOracle.HasPlayed.selector);
        oracle.vote(address(p), 40_00);
    }

    function test_BadCouncilsAreRefused() public {
        address[] memory s = _seats();
        vm.expectRevert(AnswerOracle.BadConfig.selector);
        new AnswerOracle(pools, BOND, 1 hours, 1 days, s, 1); // not a majority
        vm.expectRevert(AnswerOracle.BadConfig.selector);
        new AnswerOracle(pools, BOND, 1 hours, 1 days, s, 4);
        s[2] = s[0];
        vm.expectRevert(AnswerOracle.BadConfig.selector);
        new AnswerOracle(pools, BOND, 1 hours, 1 days, s, 2);
    }

    /// The oracle never holds more or less than its open bonds.
    function testFuzz_BondsAlwaysGoBackOut(uint64 said, uint64 counter, uint64 truth) public {
        said = uint64(bound(said, 0, 100_00));
        counter = uint64(bound(counter, 0, 100_00));
        truth = uint64(bound(truth, 0, 100_00));
        vm.assume(said != counter);
        address m = _asked();
        vm.prank(ada);
        oracle.propose(m, said, "");
        vm.prank(ben);
        oracle.challenge(m, counter, "");
        _vote(0, truth);
        _vote(1, truth);
        assertEq(usd.balanceOf(address(oracle)), 0);
        assertEq(usd.balanceOf(truth == said ? ada : ben), 2 * BOND);
    }
}
