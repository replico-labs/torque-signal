// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import "./Precision.t.sol";

/// Selling a prediction to someone who can't see it.
contract TradeTest is PrecisionBase {
    uint64 internal constant PAR = 10_000;
    address internal ada; // 41.00, 100 staked
    address internal ben; // buys
    address internal cleo; // 44.00, 200 staked
    address internal dan; // 50.00, 100 staked

    function setUp() public override {
        super.setUp();
        _start(_named());
    }

    function _start(Pool.Config memory c) internal {
        p = _open(c);
        ada = _play(0, 41_00, 100 * U);
        cleo = _play(1, 44_00, 200 * U);
        dan = _play(2, 50_00, 100 * U);
        ben = _user(3);
        _give(ben, 1_000 * U);
        vm.warp(p.config().closesAt);
    }

    function _list(address who, uint256 id, uint64 ask) internal {
        EncryptedInput memory e = encryptValues(tvUint64(ask), address(p), who);
        resetHCU();
        vm.prank(who);
        p.list(id, e.externalEuint64At(0), e.inputProof());
    }

    function _bid(address who, uint64 bid, uint64 low, uint64 high, uint64 deposit)
        internal
        returns (externalEuint64[4] memory x, bytes memory proof)
    {
        EncryptedInput memory e =
            encryptValues(tvUint64(bid), tvUint64(low), tvUint64(high), tvUint64(deposit), address(p), who);
        for (uint256 i; i < 4; ++i) x[i] = e.externalEuint64At(i);
        proof = e.inputProof();
    }

    function _offer(address who, uint256 id, uint64 bid, uint64 low, uint64 high, uint64 deposit) internal returns (uint256) {
        (externalEuint64[4] memory x, bytes memory proof) = _bid(who, bid, low, high, deposit);
        resetHCU();
        vm.prank(who);
        return p.offer(id, x, proof, uint40(block.timestamp + 1 hours));
    }

    function _accept(address who, uint256 offer) internal {
        resetHCU();
        vm.prank(who);
        p.accept(offer);
    }

    function _pos(uint256 id) internal view returns (Pool.Position memory) {
        return p.positions()[id];
    }

    function _claimed(address who, uint256 id) internal returns (uint64) {
        uint64 before = _balance(who);
        resetHCU();
        vm.prank(who);
        p.claimPosition(id);
        return _balance(who) - before;
    }

    function _held(uint256 id) internal returns (uint64 guess, uint64 stake) {
        Pool.Position memory q = _pos(id);
        return (plaintextOf(q.guess), plaintextOf(q.stake));
    }

    /// Ada wants 1.15 per staked USDC and Ben would pay 1.30: they meet at 1.225.
    function test_Matches_AtTheMiddlePrice() public {
        _list(ada, 0, 11_500);
        uint256 o = _offer(ben, 0, 13_000, 40_00, 42_00, 200 * U);
        assertEq(_balance(ben), 800 * U);
        _accept(ada, o);
        assertEq(_balance(ada), 122_500_000);
        assertEq(_balance(ben), 877_500_000);
        (uint64 g, uint64 s) = _held(3);
        assertEq(g, 41_00);
        assertEq(s, 100 * U);
        (, s) = _held(0);
        assertEq(s, 0);

        _say(41_00);
        _count();
        assertEq(p.finalPeople(), 3, "buying adds no player to the count");
        assertEq(p.finalStaked(), 400 * U, "the pot is untouched");
        // Points: 100 x 1, 200 x 0.7, 100 x 0.1, so 250 for a pot of 400.
        assertApproxEqAbs(_claimed(ben, 3), 160 * U, 1);
        assertEq(_paid(ada), 0);
        assertApproxEqAbs(_paid(cleo), 224 * U, 1);
        assertApproxEqAbs(_paid(dan), 16 * U, 1);
        assertLe(_balance(address(p)), 4);
    }

    /// Each reason a trade can fail leaves everyone exactly where they were.
    function test_NoMatch_NothingMoves() public {
        _list(ada, 0, 11_500);
        uint64[4][6] memory bad = [
            [uint64(11_499), 40_00, 42_00, 200 * U], // price too low
            [uint64(13_000), 41_01, 42_00, 200 * U], // number below the range
            [uint64(13_000), 40_00, 40_99, 200 * U], // above it
            [uint64(13_000), 42_00, 40_00, 200 * U], // a range with nothing in it
            [uint64(13_000), 40_00, 42_00, 122_499_999], // deposit one unit short
            [uint64(13_000), 40_00, 42_00, 5_000 * U] // more than they have: nothing was deposited
        ];
        for (uint256 i; i < bad.length; ++i) {
            uint256 o = _offer(ben, 0, bad[i][0], bad[i][1], bad[i][2], bad[i][3]);
            _accept(ada, o);
            assertEq(_balance(ada), 0);
            assertEq(_balance(ben), 1_000 * U);
            (uint64 g, uint64 s) = _held(3 + i);
            assertEq(g, 0, "the number isn't given away");
            assertEq(s, 0);
            (g, s) = _held(0);
            assertEq(g, 41_00);
            assertEq(s, 100 * U);
        }
        // Exactly enough on every side does match.
        _accept(ada, _offer(ben, 0, 11_500, 41_00, 41_00, 115 * U));
        assertEq(_balance(ada), 115 * U);
        // It's sold, so a second buyer gets nothing and pays nothing.
        _accept(ada, _offer(ben, 0, 20_000, 0, 100_00, 300 * U));
        assertEq(_balance(ada), 115 * U);
        assertEq(_balance(ben), 885 * U);

        _say(41_00);
        _count();
        assertApproxEqAbs(_claimed(ben, 9), 160 * U, 1);
        assertEq(_claimed(ben, 3), 0);
        assertApproxEqAbs(_paid(cleo), 224 * U, 1);
    }

    /// Whatever the prices, ranges and deposits: a trade happens exactly when it
    /// should, at the right price, and no money appears or disappears.
    function testFuzz_Trade(uint64 ask, uint64 bid, uint64 low, uint64 high, uint64 deposit) public {
        deposit = uint64(bound(deposit, 0, 1_200 * U));
        ask = uint64(ask % 3 == 0 ? ask : bound(ask, 0, 3 * PAR));
        bid = uint64(bid % 3 == 0 ? bid : bound(bid, 0, 4 * PAR));
        low = uint64(bound(low, 0, 46_00));
        high = uint64(bound(high, 38_00, 60_00));
        _list(ada, 0, ask);
        _accept(ada, _offer(ben, 0, bid, low, high, deposit));
        uint256 top = bid > p.MAX_PRICE() ? p.MAX_PRICE() : bid;
        uint256 cost = (100 * U * ((top + ask) / 2)) / PAR;
        bool yes = top >= ask && low <= 41_00 && high >= 41_00 && deposit <= 1_000 * U && cost <= deposit;
        (uint64 g, uint64 s) = _held(3);
        assertEq(s, yes ? 100 * U : 0);
        assertEq(g, yes ? 41_00 : 0);
        assertEq(_stakeOf(ada), yes ? 0 : 100 * U);
        assertEq(_balance(ada), yes ? cost : 0);
        assertEq(_balance(ben), 1_000 * U - (yes ? cost : 0));
        assertEq(_balance(address(p)), 400 * U);
    }

    function test_PlayersCanBuyToo_AndResell() public {
        _give(cleo, 500 * U);
        _list(ada, 0, PAR);
        _accept(ada, _offer(cleo, 0, PAR, 0, 100_00, 100 * U));
        assertEq(_balance(ada), 100 * U);
        // Cleo sells on what she bought, and keeps her own.
        _list(cleo, 3, 2 * PAR);
        _accept(cleo, _offer(ben, 3, 2 * PAR, 41_00, 41_00, 200 * U));
        assertEq(_balance(cleo), 600 * U);
        _say(41_00);
        _count();
        assertApproxEqAbs(_claimed(ben, 4), 160 * U, 1);
        assertEq(_claimed(cleo, 3), 0);
        assertApproxEqAbs(_paid(cleo), 224 * U, 1);
        vm.startPrank(ben);
        vm.expectRevert(Pool.NothingToClaim.selector);
        p.claimPosition(4);
        vm.expectRevert(Pool.NothingToClaim.selector);
        p.claim();
        vm.expectRevert(Pool.NotYours.selector);
        p.claimPosition(0);
        vm.stopPrank();
    }

    function test_CalledOff_TheHolderGetsTheStake() public {
        _list(ada, 0, 12_000);
        _accept(ada, _offer(ben, 0, 12_000, 0, 100_00, 120 * U));
        uint256 waiting = _offer(ben, 0, 12_000, 0, 100_00, 300 * U);
        vm.warp(p.config().resolveBy + 1);
        p.refund();
        assertEq(_claimed(ben, 3), 100 * U);
        assertEq(_paid(ada), 0);
        // A deposit can always be taken back, even now.
        vm.prank(ben);
        p.cancelOffer(waiting);
        assertEq(_balance(ben), 980 * U);
        assertEq(_paid(cleo), 200 * U);
        assertEq(_paid(dan), 100 * U);
        assertEq(_balance(address(p)), 0);
    }

    function test_Rules() public {
        (externalEuint64[4] memory x, bytes memory proof) = _bid(ben, PAR, 0, 100_00, 100 * U);
        uint40 soon = uint40(block.timestamp + 1 hours);
        vm.prank(ben);
        vm.expectRevert(Pool.NotListed.selector);
        p.offer(0, x, proof, soon);

        EncryptedInput memory e = encryptValues(tvUint64(PAR), address(p), ben);
        vm.startPrank(ben);
        externalEuint64 h = e.externalEuint64At(0);
        bytes memory ok = e.inputProof();
        vm.expectRevert(Pool.NotYours.selector);
        p.list(0, h, ok);
        vm.stopPrank();

        _list(ada, 0, PAR);
        vm.prank(ben);
        vm.expectRevert(Pool.TooLate.selector);
        p.offer(0, x, proof, uint40(block.timestamp));
        vm.prank(ada);
        vm.expectRevert(Pool.CannotPlay.selector);
        p.offer(0, x, proof, soon);
        vm.prank(judge); // gives the answer
        vm.expectRevert(Pool.CannotPlay.selector);
        p.offer(0, x, proof, soon);

        uint256 a = _offer(ben, 0, PAR, 0, 100_00, 100 * U);
        uint256 b = _offer(ben, 0, PAR, 0, 100_00, 100 * U);
        uint256 c = _offer(ben, 0, PAR, 0, 100_00, 100 * U);
        vm.prank(dan);
        vm.expectRevert(Pool.NotYours.selector);
        p.accept(a);
        vm.prank(dan);
        vm.expectRevert(Pool.NotYours.selector);
        p.cancelOffer(a);
        vm.startPrank(ben);
        p.cancelOffer(a);
        vm.expectRevert(Pool.OfferGone.selector);
        p.cancelOffer(a);
        vm.stopPrank();
        vm.startPrank(ada);
        vm.expectRevert(Pool.OfferGone.selector);
        p.accept(a);
        p.unlist(0);
        vm.expectRevert(Pool.NotListed.selector);
        p.accept(b);
        vm.stopPrank();
        _list(ada, 0, PAR);
        _accept(ada, b);
        vm.prank(ada);
        vm.expectRevert(Pool.OfferGone.selector);
        p.accept(b);
        vm.prank(ben);
        vm.expectRevert(Pool.OfferGone.selector);
        p.cancelOffer(b);
        vm.warp(soon);
        vm.prank(ada);
        vm.expectRevert(Pool.OfferGone.selector); // ran out
        p.accept(c);
        vm.prank(ben);
        p.cancelOffer(c);
        assertEq(_balance(ben), 900 * U);
    }

    function test_OnlyBetweenTheCloseAndTheAnswer() public {
        _list(ada, 0, PAR);
        uint40 far = uint40(block.timestamp + 30 days);
        (externalEuint64[4] memory x, bytes memory proof) = _bid(ben, PAR, 0, 100_00, 100 * U);
        vm.prank(ben);
        uint256 o = p.offer(0, x, proof, far);
        vm.warp(p.config().answerAt);
        assertFalse(p.trading());
        vm.prank(ada);
        vm.expectRevert(Pool.NotTrading.selector);
        p.accept(o);
        vm.prank(ben);
        vm.expectRevert(Pool.NotTrading.selector);
        p.offer(0, x, proof, far);

        p = _open(_named());
        address eve = _play(4, 41_00, 100 * U);
        EncryptedInput memory e = encryptValues(tvUint64(PAR), address(p), eve);
        externalEuint64 h = e.externalEuint64At(0);
        proof = e.inputProof();
        vm.prank(eve);
        vm.expectRevert(Pool.NotTrading.selector);
        p.list(0, h, proof);
    }

    /// Nobody but its owner can read a number, and nobody at all a price.
    function test_WhoCanReadWhat() public {
        IACLReader acl = IACLReader(ZamaConfig.getCoprocessorConfig().ACLAddress);
        _list(ada, 0, 15_000);
        uint256 i = _offer(ben, 0, PAR, 41_00, 41_00, 100 * U);
        _accept(ada, i); // doesn't match
        Pool.Offer memory o = p.offers()[i];
        Pool.Position memory q = _pos(0);
        euint64[7] memory secret = [q.guess, q.stake, q.ask, o.bid, o.low, o.high, o.deposit];
        for (uint256 k; k < secret.length; ++k) {
            bytes32 h = euint64.unwrap(secret[k]);
            assertFalse(acl.isAllowedForDecryption(h));
            assertFalse(acl.persistAllowed(h, cleo));
            assertFalse(acl.persistAllowed(h, maker));
            assertEq(acl.persistAllowed(h, ada), k < 2, "the seller reads only what's theirs");
            assertEq(acl.persistAllowed(h, ben), k == 6, "and so does the buyer");
        }
        // Buyers count as players, whether or not it matched: that would leak it.
        assertTrue(p.hasPlayed(ben));
    }

    /// The most that one trade can cost under Zama's per-transaction limits.
    function test_LargestStakeAndPrice() public {
        Pool.Config memory c = _named();
        c.maxStake = p.MAX_STAKE();
        p = _open(c);
        address rich = _play(0, 41_00, p.MAX_STAKE());
        _play(1, 41_00, 100 * U);
        _play(2, 41_00, 100 * U);
        uint64 cost = p.MAX_STAKE() * 400;
        _give(ben, cost);
        vm.warp(p.config().closesAt);
        _list(rich, 0, p.MAX_PRICE());
        _accept(rich, _offer(ben, 0, type(uint64).max, 0, type(uint64).max, cost));
        assertEq(_balance(rich), cost);
    }
}
