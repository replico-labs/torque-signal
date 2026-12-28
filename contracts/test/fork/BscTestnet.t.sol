// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import "../Base.t.sol";

interface ISupply {
    function confidentialTotalSupply() external view returns (euint64);
}

/// @notice The whole flow on a fork of BNB Smart Chain testnet, against the
///         real cUSDCMock and USDCMock and Zama's real protocol addresses.
///         forge test --match-path "test/fork/*"
contract BscTestnetForkTest is MarketTestBase {
    address internal constant CUSDC = 0xbD875FBC6048461f703691793049Da082CeF9e78;

    function setUp() public override {
        fhevm.createSelectFork(getFhevmChain("testnet", "bnb_smart_chain_testnet"));
        disableHCULimits(); // a forge test is one transaction; test_Limits_* checks each call against the caps
        cusd = IWrapped(CUSDC);
        usd = MockUSD(cusd.underlying());
        // cUSDC's supply was computed before the fork, so its plaintext has to be
        // stated: every unit is backed by USDC held in the wrapper.
        forkUnknown(ISupply(CUSDC).confidentialTotalSupply(), uint64(usd.balanceOf(CUSDC)));
        factory = new Factory(address(new Market()), cusd);
        m = _create(_config(4));
    }

    function test_Fork_FullFlow() public {
        assertEq(block.chainid, 97);
        address[4] memory who = [_user(100), _user(101), _user(102), _user(103)];
        _joinNoMeter(who[0], 1, 100 * U);
        _joinNoMeter(who[1], 1, 300 * U);
        _joinNoMeter(who[2], 0, 600 * U);
        vm.prank(sponsor);
        m.refreshAnalytics();
        Market.Round memory seen = m.rounds()[0];
        assertEq(decrypt(seen.participants, address(m), "sponsor"), 3);
        assertEq(decrypt(seen.totals[1], address(m), "sponsor"), 400 * U);
        _joinNoMeter(who[3], 3, 50 * U);

        _close();
        m.requestResults();
        (Plaintexts memory p, bytes memory proof) = decryptPublicWithSignatures(m.resultHandles());
        m.publishResults(p.abiEncoded(), proof);
        assertEq(m.finalParticipants(), 4);
        _resolve(_one(1), _winnerOnly());
        for (uint256 i; i < 4; ++i) {
            vm.prank(who[i]);
            m.claim();
        }
        assertEq(_balance(who[0]), 350 * U);
        assertEq(_balance(who[1]), 1_050 * U);
        assertEq(_balance(who[2]), 600 * U);
        assertEq(_balance(who[3]), 50 * U);
        assertEq(_balance(address(m)), 0);
    }

    function _joinNoMeter(address who, uint8 option, uint64 amount) internal {
        _fund(who, amount);
        EncryptedInput memory e = encryptValues(tvUint8(option), tvUint64(amount), address(m), who);
        externalEuint8 o = e.externalEuint8At(0);
        externalEuint64 a = e.externalEuint64At(1);
        bytes memory proof = e.inputProof();
        vm.prank(who);
        m.back(o, a, proof);
    }
}
