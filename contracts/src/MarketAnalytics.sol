// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {
    FHE,
    ebool,
    euint8,
    euint16,
    euint32,
    euint64,
    externalEuint8,
    externalEuint64
} from "@fhevm/solidity/lib/FHE.sol";
import {MarketBase} from "./MarketBase.sol";

/// @title MarketAnalytics
/// @notice The second half of a market: forecasts, the sponsor's analytics,
///         the published results and the views. Only ever run by delegatecall
///         from OpportunityMarketV2, on that market's storage.
contract MarketAnalytics is MarketBase {
    /*//////////////////////////////////////////////////////////////
                              FORECASTS
    //////////////////////////////////////////////////////////////*/

    /// @notice In a forecast market, stakes one encrypted amount and spreads
    ///         it over every option as encrypted whole percents. Totals and
    ///         positions then count stake x percent. One forecast per wallet.
    ///
    ///         As in back(), a refused forecast can't revert: percents that
    ///         don't add to 100, a bad amount or a second forecast move nothing.
    function backForecast(externalEuint8[] calldata percents, externalEuint64 amountInput, bytes calldata proof)
        external
        inPhase(Phase.Open)
    {
        if (!forecasts) revert WrongMode();
        uint256 n = _options.length;
        // An option may have been added since the backer's page loaded.
        if (percents.length == 0 || percents.length > n) revert BadConfig();
        _enter();

        euint64[] memory p = new euint64[](percents.length);
        euint16 sum;
        euint16 squares;
        for (uint256 k; k < p.length; ++k) {
            euint16 v = FHE.asEuint16(FHE.fromExternal(percents[k], proof));
            euint16 square = FHE.mul(v, v); // may wrap, but then sum isn't 100
            sum = k == 0 ? v : FHE.add(sum, v);
            squares = k == 0 ? square : FHE.add(squares, square);
            p[k] = FHE.asEuint64(v);
        }
        euint64 amount = FHE.fromExternal(amountInput, proof);
        ebool valid = FHE.and(FHE.eq(sum, uint16(100)), FHE.ge(amount, minStake));
        valid = FHE.and(valid, FHE.le(amount, MAX_FORECAST_STAKE));
        if (FHE.isInitialized(_tookPart[msg.sender])) valid = FHE.and(valid, FHE.not(_tookPart[msg.sender]));
        amount = FHE.select(valid, amount, FHE.asEuint64(0));

        FHE.allowTransient(amount, address(token));
        euint64 moved = token.confidentialTransferFrom(msg.sender, address(this), amount);
        ebool funded = FHE.gt(moved, uint64(0));

        // Nothing moved means zeros below, so a refused attempt records nothing.
        for (uint256 k; k < p.length; ++k) {
            euint64 part = FHE.mul(p[k], moved);
            _stake[msg.sender][k] = _own(_sum(_stake[msg.sender][k], part));
            FHE.allow(_stake[msg.sender][k], msg.sender);
            _count(k, part, FHE.gt(part, uint64(0)));
        }
        euint64 spread = FHE.mul(FHE.asEuint64(squares), moved);
        _spread[msg.sender] = _own(_sum(_spread[msg.sender], spread));
        _spreadTotal = _own(FHE.add(_spreadTotal, spread));
        _settleStake(moved, funded);
        emit Backed(msg.sender);
    }

    /*//////////////////////////////////////////////////////////////
                          SPONSOR ANALYTICS
    //////////////////////////////////////////////////////////////*/

    /// @notice Updates the totals and backer counts the sponsor can decrypt.
    ///         The check that at least `crowd` new funded backers joined since
    ///         the last update happens under encryption: if they haven't, the
    ///         sponsor simply gets the previous figures again.
    function refreshAnalytics() external onlySponsor inPhase(Phase.Open) {
        if (block.timestamp >= analyticsFreezeAt()) revert AnalyticsFrozen();

        uint256 r = _rounds.length;
        _rounds.push();
        Round storage next = _rounds[r];
        next.at = uint40(block.timestamp);

        euint32 seen = r == 0 ? FHE.asEuint32(0) : _rounds[r - 1].participants;
        ebool ready = FHE.ge(FHE.sub(_participants, seen), uint32(crowd));
        uint256 had = r == 0 ? 0 : _rounds[r - 1].totals.length;
        uint256 n = _options.length;
        for (uint256 k; k < n; ++k) {
            // Options added since the last round have no previous value.
            euint64 oldTotal = k < had ? _rounds[r - 1].totals[k] : FHE.asEuint64(0);
            euint32 oldBackers = k < had ? _rounds[r - 1].backers[k] : FHE.asEuint32(0);
            euint64 total = _own(FHE.select(ready, _total[k], oldTotal));
            euint32 backers = _own(FHE.select(ready, _backers[k], oldBackers));
            FHE.allow(total, sponsor);
            FHE.allow(backers, sponsor);
            next.totals.push(total);
            next.backers.push(backers);
        }
        for (uint256 i; i < EDGES; ++i) {
            euint32 size =
                _own(FHE.select(ready, _atLeast[i], r == 0 ? FHE.asEuint32(0) : _rounds[r - 1].atLeast[i]));
            FHE.allow(size, sponsor);
            next.atLeast.push(size);
        }
        next.participants = _own(FHE.select(ready, _participants, seen));
        FHE.allow(next.participants, sponsor);

        emit AnalyticsRefreshed(r);
    }

    /// @notice Refreshes stop here, so the backers who join after the last
    ///         one are a larger group when the final totals come out.
    function analyticsFreezeAt() public view returns (uint256) {
        return closesAt - (uint256(closesAt) - openedAt) / 4;
    }

    /*//////////////////////////////////////////////////////////////
                               RESULTS
    //////////////////////////////////////////////////////////////*/

    /// @notice After close, anyone can ask for the totals to be decrypted.
    ///         If fewer than `crowd` backers took part, the values released
    ///         are all zero, whatever was staked.
    function requestResults() external inPhase(Phase.Closed) {
        if (resultsRequested) revert WrongPhase();
        resultsRequested = true;

        // Too few wallets even tried: no need to decrypt anything.
        if (wallets.length < crowd) {
            _void();
            return;
        }

        ebool enough = FHE.ge(_participants, uint32(crowd));
        uint256 n = _options.length;
        bytes32[] memory handles = new bytes32[](1 + 2 * n + EDGES + (forecasts ? 2 : 1));
        handles[0] = euint32.unwrap(_reveal(FHE.select(enough, _participants, FHE.asEuint32(0))));
        for (uint256 k; k < n; ++k) {
            handles[1 + k] = euint64.unwrap(_reveal(FHE.select(enough, _total[k], FHE.asEuint64(0))));
            handles[1 + n + k] = euint32.unwrap(_reveal(FHE.select(enough, _backers[k], FHE.asEuint32(0))));
        }
        uint256 at = 1 + 2 * n;
        for (uint256 i; i < EDGES; ++i) {
            handles[at++] = euint32.unwrap(_reveal(FHE.select(enough, _atLeast[i], FHE.asEuint32(0))));
        }
        // Three large stakes hide in their sum, and so must everyone else's.
        ebool many = FHE.ge(_participants, uint32(2 * TOP));
        euint64 top = FHE.add(FHE.add(_top[0], _top[1]), _top[2]);
        handles[at++] = euint64.unwrap(_reveal(FHE.select(many, top, FHE.asEuint64(0))));
        if (forecasts) {
            handles[at] = euint64.unwrap(_reveal(FHE.select(enough, _spreadTotal, FHE.asEuint64(0))));
        }
        _resultHandles = handles;
        emit ResultsRequested(handles);
    }

    /// @notice Anyone can submit the decrypted totals; the KMS signatures
    ///         over exactly these handles are what's trusted, not the caller.
    function publishResults(bytes calldata cleartexts, bytes calldata decryptionProof) external inPhase(Phase.Closed) {
        if (!resultsRequested) revert WrongPhase();
        uint256 n = _options.length;
        if (cleartexts.length != 32 * _resultHandles.length) revert BadResults();
        FHE.checkSignatures(_resultHandles, cleartexts, decryptionProof);

        resultsPublished = true;
        uint32 participants = uint32(_word(cleartexts, 0));
        if (participants == 0) {
            _void();
            return;
        }

        uint256 sum;
        for (uint256 k; k < n; ++k) {
            uint64 t = uint64(_word(cleartexts, 1 + k));
            _finalTotals.push(t);
            _finalBackers.push(uint32(_word(cleartexts, 1 + n + k)));
            sum += t;
        }
        finalParticipants = participants;
        // A forecast's totals count stake x percent, and percents add to 100.
        finalStaked = forecasts ? sum / 100 : sum;
        uint256 at = 1 + 2 * n;
        for (uint256 i; i < EDGES; ++i) {
            _finalAtLeast.push(uint32(_word(cleartexts, at++)));
        }
        finalTop = uint64(_word(cleartexts, at++));
        if (forecasts) finalSpread = uint64(_word(cleartexts, at));
        emit ResultsPublished(participants, _finalTotals, _finalBackers);
    }

    /*//////////////////////////////////////////////////////////////
                           RESULTS BY GROUP
    //////////////////////////////////////////////////////////////*/

    /// @notice Once the totals are out, anyone can ask for them by group.
    ///         If any group that took part has fewer than `crowd` backers, all
    ///         groups come out as zeros: showing the others would give the
    ///         small one away by subtraction.
    function requestGroups() external {
        uint256 g = _groups.length;
        if (g == 0 || !resultsPublished || voided || _groupHandles.length != 0) revert WrongPhase();
        ebool ok;
        for (uint256 i = 1; i <= g; ++i) {
            euint32 people = _groupPeople[i];
            if (!FHE.isInitialized(people)) continue; // nobody from it called back()
            ebool fine = FHE.or(FHE.eq(people, uint32(0)), FHE.ge(people, uint32(crowd)));
            ok = FHE.isInitialized(ok) ? FHE.and(ok, fine) : fine;
        }
        uint256 n = _options.length;
        for (uint256 i = 1; i <= g; ++i) {
            bytes32[] memory handles = new bytes32[](1 + 2 * n);
            handles[0] = euint32.unwrap(_reveal(_if(ok, _groupPeople[i])));
            for (uint256 k; k < n; ++k) {
                handles[1 + k] = euint64.unwrap(_reveal(_if(ok, _groupTotal[i][k])));
                handles[1 + n + k] = euint32.unwrap(_reveal(_if(ok, _groupBackers[i][k])));
            }
            _groupHandles.push(handles);
        }
        emit GroupsRequested();
    }

    /// @notice Submits every group's figures, one KMS proof per group.
    function publishGroups(bytes[] calldata cleartexts, bytes[] calldata proofs) external {
        uint256 g = _groupHandles.length;
        if (g == 0 || _groupResults.length != 0) revert WrongPhase();
        uint256 n = _options.length;
        if (cleartexts.length != g || proofs.length != g) revert BadResults();
        for (uint256 i; i < g; ++i) {
            if (cleartexts[i].length != 32 * (1 + 2 * n)) revert BadResults();
            FHE.checkSignatures(_groupHandles[i], cleartexts[i], proofs[i]);
            GroupResult storage r = _groupResults.push();
            r.participants = uint32(_word(cleartexts[i], 0));
            for (uint256 k; k < n; ++k) {
                r.totals.push(uint64(_word(cleartexts[i], 1 + k)));
                r.backers.push(uint32(_word(cleartexts[i], 1 + n + k)));
            }
        }
        emit GroupsPublished();
    }

    function _if(ebool ok, euint64 v) internal returns (euint64) {
        euint64 zero = FHE.asEuint64(0);
        return FHE.isInitialized(v) ? FHE.select(ok, v, zero) : zero;
    }

    function _if(ebool ok, euint32 v) internal returns (euint32) {
        euint32 zero = FHE.asEuint32(0);
        return FHE.isInitialized(v) ? FHE.select(ok, v, zero) : zero;
    }

    /*//////////////////////////////////////////////////////////////
                                VIEWS
    //////////////////////////////////////////////////////////////*/

    function options() external view returns (string[] memory) {
        return _options;
    }

    function groups() external view returns (string[] memory) {
        return _groups;
    }

    /// @notice Handles for each group's publicDecrypt, in publishGroups order.
    function groupHandles() external view returns (bytes32[][] memory) {
        return _groupHandles;
    }

    function groupResults() external view returns (GroupResult[] memory) {
        return _groupResults;
    }

    /// @notice How many backers' whole stakes reached each edge, and the
    ///         edges, in confidential-token units. Empty until published.
    function sizes() external view returns (uint64[] memory edges, uint32[] memory atLeast) {
        edges = new uint64[](EDGES);
        for (uint256 i; i < EDGES; ++i) {
            edges[i] = edge(i);
        }
        atLeast = _finalAtLeast;
    }

    function walletCount() external view returns (uint256) {
        return wallets.length;
    }

    /// @notice The reward rules; empty while they're sealed.
    function rules() external view returns (RewardRules memory) {
        return _rules;
    }

    function winners() external view returns (uint256[] memory) {
        return _winners;
    }

    /// @notice A backer's encrypted stake per option and in total. Only that
    ///         backer can decrypt these.
    function positionOf(address account) external view returns (euint64[] memory stakes, euint64 total) {
        uint256 n = _options.length;
        stakes = new euint64[](n);
        for (uint256 k; k < n; ++k) {
            stakes[k] = _stake[account][k];
        }
        total = _stakeSum[account];
    }

    /// @notice Every analytics round so far. Only the sponsor can decrypt the
    ///         values inside.
    function rounds() external view returns (Round[] memory) {
        return _rounds;
    }

    /// @notice When each wallet first called back(), in `wallets` order.
    function joinTimes() external view returns (uint40[] memory) {
        return _joinedAt;
    }

    /// @notice When each bet was placed. Public anyway, from the Backed events.
    function betTimes() external view returns (uint40[] memory) {
        return _betAt;
    }

    /// @notice Handles to pass to publicDecrypt, in publishResults order.
    function resultHandles() external view returns (bytes32[] memory) {
        return _resultHandles;
    }

    function results() external view returns (uint32 participants, uint64[] memory totals, uint32[] memory backers) {
        return (finalParticipants, _finalTotals, _finalBackers);
    }

    function _word(bytes calldata data, uint256 i) internal pure returns (uint256) {
        return uint256(bytes32(data[32 * i:32 * i + 32]));
    }

    function _reveal(euint32 v) internal returns (euint32) {
        return FHE.makePubliclyDecryptable(FHE.allowThis(v));
    }

    function _reveal(euint64 v) internal returns (euint64) {
        return FHE.makePubliclyDecryptable(FHE.allowThis(v));
    }
}
