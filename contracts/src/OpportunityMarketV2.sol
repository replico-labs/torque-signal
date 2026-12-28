// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {
    FHE,
    ebool,
    euint8,
    euint32,
    euint64,
    euint128,
    externalEuint8,
    externalEuint64
} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IConfidentialToken} from "./IConfidentialToken.sol";

import {MarketBase} from "./MarketBase.sol";

/// @title OpportunityMarketV2
/// @notice A sponsor lists options and funds a reward pool. Backers stake
///         confidential tokens on the option they believe in. The option and
///         the amount are encrypted, and nobody but the backer can ever
///         decrypt them - not the public, and not the sponsor.
///
///         WHO CAN READ WHAT
///         - A backer: their own stake on each option.
///         - The sponsor, while backing is open: per-option totals and backer
///           counts, refreshed only once `crowd` new backers have joined
///           since the last refresh (see refreshAnalytics).
///         - Everyone, after close: per-option totals and backer counts, and
///           only if at least `crowd` backers took part. Below that nothing
///           is revealed, stakes go back and the sponsor gets the pool back.
///         - Always public: which wallets called back(), when, the options,
///           the pool, and the reward rules once announced or revealed.
///
///         LIMITS, STATED PLAINLY
///         - A sponsor who funds many wallets of their own can fill a batch
///           with them and isolate one real backer. The minimum stake makes
///           that need capital; it does not make it impossible.
///         - Totals revealed at close include backers who joined after the
///           sponsor's last refresh. Refreshes stop for the last quarter of
///           the backing window so that group is rarely tiny.
///         - If every backer picked the same option, the totals say so.
///         - The sponsor names the winning options. The reward rules are
///           fixed at creation, but the outcome itself is trusted to them.
///         - Unaudited.
///
/// @dev Deployed as an EIP-1167 clone, so the coprocessor is configured in
///      initialize(), not a constructor.
contract OpportunityMarketV2 is MarketBase {
    using SafeERC20 for IERC20;

    /*//////////////////////////////////////////////////////////////
                                SETUP
    //////////////////////////////////////////////////////////////*/

    /// @notice Where calls this contract doesn't know are delegated: fixed at
    ///         deployment, the same for every market, and not upgradeable.
    address public immutable analytics;

    constructor(address analytics_) {
        analytics = analytics_;
    }

    /// @notice Called by the factory in the transaction that clones this
    ///         market, after it has moved the pool's underlying tokens here.
    ///         The pool is therefore fully funded before anyone can back.
    function initialize(address sponsor_, IConfidentialToken token_, Config calldata c) external {
        if (_initialized) revert AlreadyInitialized();
        _initialized = true;
        FHE.setCoprocessor(ZamaConfig.getCoprocessorConfig());

        if (
            sponsor_ == address(0) || c.closesAt <= block.timestamp || c.resolveBy <= c.closesAt || c.crowd < MIN_CROWD
                || c.minStake == 0 || c.minStake > type(uint64).max / 100 || c.rewardPool == 0 || c.options.length < 2 || bytes(c.metadata).length == 0
        ) revert BadConfig();

        sponsor = sponsor_;
        token = token_;
        metadata = c.metadata;
        openedAt = uint40(block.timestamp);
        closesAt = c.closesAt;
        resolveBy = c.resolveBy;
        minStake = c.minStake;
        rewardPool = c.rewardPool;
        crowd = c.crowd;
        inviteOnly = c.inviteOnly;
        openListing = c.openListing;
        forecasts = c.forecasts;
        for (uint256 i; i < c.groups.length; ++i) {
            _groups.push(c.groups[i]);
        }

        // Labels only make sense on a list the sponsor writes.
        if (c.groups.length != 0 && (!c.inviteOnly || c.groups.length < 2 || c.groups.length > MAX_GROUPS)) {
            revert BadConfig();
        }
        if (c.inviteGroups.length != (c.groups.length == 0 ? 0 : c.invites.length)) revert BadConfig();

        if (c.sealedRules) {
            if (c.commitment == bytes32(0)) revert BadRules();
            sealedRules = true;
            commitment = c.commitment;
        } else {
            _checkRules(c.rules);
            _rules = c.rules;
        }

        euint32 none = _own(FHE.asEuint32(0));
        euint64 nothing = _own(FHE.asEuint64(0));
        _participants = none;
        _spreadTotal = nothing;
        for (uint256 i; i < EDGES; ++i) {
            _atLeast[i] = none;
        }
        for (uint256 i; i < TOP; ++i) {
            _top[i] = nothing;
        }

        for (uint256 i; i < c.options.length; ++i) {
            _list(c.options[i], sponsor_);
        }
        for (uint256 i; i < c.invites.length; ++i) {
            _invite(c.invites[i], c.groups.length == 0 ? 0 : c.inviteGroups[i]);
        }

        IERC20 underlying = IERC20(token_.underlying());
        uint256 raw = uint256(c.rewardPool) * token_.rate();
        underlying.forceApprove(address(token_), raw);
        token_.wrap(address(this), raw);
    }

    /// @notice Adds an option while backing is open.
    function listOption(string calldata text) external inPhase(Phase.Open) {
        if (msg.sender != sponsor) {
            if (!openListing) revert ListingClosed();
            if (inviteOnly && !invited[msg.sender]) revert NotInvited();
        }
        _list(text, msg.sender);
    }

    /// @param group The group these wallets belong to, 1-based; 0 in a market
    ///        without groups. A wallet already invited keeps its group.
    function invite(address[] calldata accounts, uint8 group) external onlySponsor inPhase(Phase.Open) {
        for (uint256 i; i < accounts.length; ++i) {
            _invite(accounts[i], group);
        }
    }

    /// @notice Calls the market off. Only while nobody has tried to back it:
    ///         afterwards a sponsor could read the crowd's signal for free
    ///         and take the reward back.
    function cancel() external onlySponsor {
        Phase p = phase();
        if (p != Phase.Open && p != Phase.Closed) revert WrongPhase();
        if (wallets.length != 0) revert AlreadyBacked();
        _void();
    }

    /*//////////////////////////////////////////////////////////////
                               BACKING
    //////////////////////////////////////////////////////////////*/

    /// @notice Stakes an encrypted amount on an encrypted option (0-based).
    ///         The caller must first make this market an operator on the
    ///         confidential token (setOperator).
    ///
    ///         An option that doesn't exist, an amount under minStake or one
    ///         above the caller's balance can't revert - that would leak the
    ///         input. Nothing is moved and nothing is recorded instead; the
    ///         caller sees it by decrypting their own position.
    ///
    ///         Every option is updated identically on every call, so neither
    ///         gas, storage access nor events show which one was chosen.
    function back(externalEuint8 optionInput, externalEuint64 amountInput, bytes calldata proof)
        external
        inPhase(Phase.Open)
    {
        if (forecasts) revert WrongMode();
        _enter();

        euint8 option = FHE.fromExternal(optionInput, proof);
        euint64 amount = FHE.fromExternal(amountInput, proof);

        uint256 n = _options.length;
        ebool valid = FHE.and(FHE.lt(option, uint8(n)), FHE.ge(amount, minStake));
        amount = FHE.select(valid, amount, FHE.asEuint64(0));

        // Moves `amount`, or nothing at all if the balance is short.
        FHE.allowTransient(amount, address(token));
        euint64 moved = token.confidentialTransferFrom(msg.sender, address(this), amount);
        ebool funded = FHE.gt(moved, uint64(0));

        for (uint256 k; k < n; ++k) {
            ebool hit = FHE.and(FHE.eq(option, uint8(k)), funded);
            euint64 added = FHE.select(hit, moved, FHE.asEuint64(0));
            ebool before = _backed[msg.sender][k];
            ebool isNew = hit;
            if (FHE.isInitialized(before)) {
                isNew = FHE.and(hit, FHE.not(before));
                _backed[msg.sender][k] = _own(FHE.or(before, hit));
                _stake[msg.sender][k] = _own(FHE.add(_stake[msg.sender][k], added));
            } else {
                _backed[msg.sender][k] = _own(hit);
                _stake[msg.sender][k] = _own(added);
            }
            FHE.allow(_stake[msg.sender][k], msg.sender);
            _count(k, added, isNew);
        }

        _settleStake(moved, funded);
        emit Backed(msg.sender);
    }

    /*//////////////////////////////////////////////////////////////
                              RESOLUTION
    //////////////////////////////////////////////////////////////*/

    /// @notice The sponsor names the winners, best first, one per slice in the
    ///         reward rules. Sealed rules are opened here and must match the
    ///         commitment made at creation. For announced rules, pass them
    ///         again with any salt.
    function resolve(uint256[] calldata winners_, RewardRules calldata rules_, bytes32 salt)
        external
        onlySponsor
        inPhase(Phase.Resolving)
    {
        if (block.timestamp > resolveBy) revert WrongPhase();
        if (sealedRules) {
            if (keccak256(abi.encode(rules_, salt)) != commitment) revert CommitmentMismatch();
            _checkRules(rules_);
            _rules = rules_;
        } else if (keccak256(abi.encode(rules_)) != keccak256(abi.encode(_rules))) {
            revert CommitmentMismatch();
        }

        uint256 w = winners_.length;
        if (w != rules_.sliceBps.length) revert BadWinners();

        if (forecasts) return _resolveForecast(winners_, rules_);

        uint256 pool = rewardPool;
        uint256 left = pool;
        uint256 shared; // slices whose option nobody backed
        uint256 seen;
        for (uint256 i; i < w; ++i) {
            uint256 k = winners_[i];
            if (k >= _options.length || seen & (1 << k) != 0) revert BadWinners();
            seen |= 1 << k;
            uint256 slice = (pool * rules_.sliceBps[i]) / BPS;
            left -= slice;
            // An unbacked winner's slice goes to all backers, never back to
            // the sponsor, so naming one gains the sponsor nothing.
            if (_finalTotals[k] == 0) {
                shared += slice;
            } else {
                winnerPool[k] = uint64(slice);
                _winnerRate[k] = _rate(slice, _finalTotals[k]);
            }
        }

        _finish(winners_, rules_, left, shared);
    }

    /// @dev Pays a forecast market's slice by stake and accuracy together.
    ///      A backer's score is 10_000 + 200 x (their % on the winner) - (sum
    ///      of their squared %s), from 0 to 20_000: the Brier score, turned so
    ///      that more is better. Each earns
    ///
    ///        slice x stake / T x (1 + score / 20_000 - average / 20_000)
    ///
    ///      where T is all stakes and `average` weights scores by stake. This
    ///      always pays out exactly the slice, and nobody can earn more by
    ///      forecasting something they don't believe.
    function _resolveForecast(uint256[] calldata winners_, RewardRules calldata rules_) internal {
        uint256 k = winners_[0];
        if (winners_.length != 1 || k >= _options.length) revert BadWinners();
        uint256 slice = (uint256(rewardPool) * rules_.sliceBps[0]) / BPS;
        uint256 full = 20_000 * finalStaked;
        // Stake x score, summed over everyone.
        uint256 scored = 10_000 * finalStaked + 200 * uint256(_finalTotals[k]) - finalSpread;
        winnerPool[k] = uint64(slice);
        _scoreRate = _rate(slice, full);
        _finish(winners_, rules_, rewardPool - slice, 0);
        _byStakeRate += uint128(((slice << 64) * (full - scored)) / (full * finalStaked));
    }

    /// @dev `left` is the participation part, plus rounding.
    function _finish(uint256[] calldata winners_, RewardRules calldata rules_, uint256 left, uint256 shared) internal {
        if (rules_.participationByStake || rules_.participationBps == 0) shared += left;
        else equalShare = uint64(left / finalParticipants);
        byStakePool = uint64(shared);
        _byStakeRate = _rate(shared, finalStaked);

        _winners = winners_;
        settled = true;
        emit Resolved(winners_, rules_, false);
    }

    /// @notice The sponsor missed the deadline (or lost the sealed rules):
    ///         the whole pool is shared by all backers, by stake.
    function settleByDefault() external inPhase(Phase.Resolving) {
        if (block.timestamp <= resolveBy) revert TooEarly();
        byStakePool = rewardPool;
        _byStakeRate = _rate(rewardPool, finalStaked);
        settled = true;
        settledByDefault = true;
        emit Resolved(new uint256[](0), _rules, true);
    }

    /// @notice Last resort if the totals could never be decrypted.
    function voidAbandoned() external inPhase(Phase.Closed) {
        if (block.timestamp <= uint256(resolveBy) + ABANDON_DELAY) revert TooEarly();
        _void();
    }

    /*//////////////////////////////////////////////////////////////
                               PAYOUTS
    //////////////////////////////////////////////////////////////*/

    /// @notice Pays the caller their stake and, once settled, their reward, as
    ///         one encrypted amount. A winner's claim and a loser's look the
    ///         same from outside. Callable as soon as backing closes for the
    ///         stake alone, so stakes never depend on the sponsor or on a
    ///         decryption service.
    function claim() external {
        Phase p = phase();
        if (p == Phase.Open) revert WrongPhase();
        if (!hasCalledBack[msg.sender]) revert NothingToClaim();

        bool payStake = !stakeReturned[msg.sender];
        bool payReward = p == Phase.Settled && !rewardClaimed[msg.sender];
        if (!payStake && !payReward) revert NothingToClaim();

        euint64 amount;
        if (payReward) {
            rewardClaimed[msg.sender] = true;
            amount = _reward(msg.sender);
        }
        if (payStake) {
            stakeReturned[msg.sender] = true;
            euint64 s = _stakeSum[msg.sender];
            amount = payReward ? FHE.add(amount, s) : s;
        }

        FHE.allowTransient(amount, address(token));
        token.confidentialTransfer(msg.sender, amount);
        emit Paid(msg.sender);
    }

    /// @notice A void market returns the pool to the sponsor.
    function withdrawPool() external onlySponsor inPhase(Phase.Void) {
        if (poolWithdrawn) revert NothingToClaim();
        poolWithdrawn = true;
        euint64 amount = FHE.asEuint64(rewardPool);
        FHE.allowTransient(amount, address(token));
        token.confidentialTransfer(msg.sender, amount);
        emit PoolWithdrawn(rewardPool);
    }

    /// @dev pool / total as 64.64 fixed point. Below 2^128: pool < 2^64 and
    ///      total >= 1 (only called for options and markets with stake).
    function _rate(uint256 pool, uint256 total) internal pure returns (uint128) {
        return uint128((pool << 64) / total);
    }

    /// @dev Sums stake x rate over everything the account earns from, then
    ///      drops the 64 fractional bits once. Dividing under encryption for
    ///      each winner instead would exceed the protocol's depth limit.
    ///      No overflow: a backer's stake is part of each total, so each term
    ///      is at most its part of the pool x 2^64, and the parts sum to at
    ///      most rewardPool < 2^64. Rounds down by at most 1 unit.
    function _reward(address account) internal returns (euint64) {
        euint128 sum;
        if (forecasts) sum = _addShare(sum, _scored(account), _scoreRate);
        for (uint256 i; i < _winners.length && !forecasts; ++i) {
            uint256 k = _winners[i];
            sum = _addShare(sum, _stake[account][k], _winnerRate[k]);
        }
        sum = _addShare(sum, _stakeSum[account], _byStakeRate);
        if (equalShare != 0) {
            euint128 share = FHE.asEuint128(uint128(equalShare) << 64);
            sum = _plus(sum, FHE.select(_tookPart[account], share, FHE.asEuint128(0)));
        }
        return FHE.isInitialized(sum) ? FHE.asEuint64(FHE.shr(sum, uint8(64))) : FHE.asEuint64(0);
    }

    /// @dev Stake x score on the winner; see _resolveForecast. Exact, and below
    ///      2^55 because of MAX_FORECAST_STAKE.
    function _scored(address account) internal returns (euint64 v) {
        if (_scoreRate == 0) return v;
        v = FHE.mul(_stakeSum[account], uint64(10_000));
        euint64 onWinner = _stake[account][_winners[0]];
        if (FHE.isInitialized(onWinner)) v = FHE.add(v, FHE.mul(onWinner, uint64(200)));
        v = FHE.sub(v, _spread[account]);
    }

    function _addShare(euint128 sum, euint64 stake, uint128 rate) internal returns (euint128) {
        // No stake is recorded on an option listed after this account's last bet.
        if (rate == 0 || !FHE.isInitialized(stake)) return sum;
        return _plus(sum, FHE.mul(FHE.asEuint128(stake), rate));
    }

    function _plus(euint128 a, euint128 b) internal returns (euint128) {
        return FHE.isInitialized(a) ? FHE.add(a, b) : b;
    }

    /*//////////////////////////////////////////////////////////////
                              INTERNALS
    //////////////////////////////////////////////////////////////*/

    function _list(string calldata text, address lister) internal {
        uint256 k = _options.length;
        if (k >= (forecasts ? MAX_FORECAST_OPTIONS : MAX_OPTIONS)) revert TooManyOptions();
        if (bytes(text).length == 0) revert EmptyText();
        _options.push(text);
        euint64 zero64 = _own(FHE.asEuint64(0));
        euint32 zero32 = _own(FHE.asEuint32(0));
        _total[k] = zero64;
        _backers[k] = zero32;
        emit OptionListed(k, lister, text);
    }

    function _invite(address account, uint8 group) internal {
        if (invited[account]) return;
        // Everyone is in a group or nobody is: a leftover few could otherwise
        // be worked out by subtraction.
        if (_groups.length == 0 ? group != 0 : group == 0 || group > _groups.length) revert BadConfig();
        invited[account] = true;
        groupOf[account] = group;
        ++inviteCount;
        emit Invited(account);
    }

    function _checkRules(RewardRules calldata r) internal view {
        if (r.sliceBps.length > MAX_WINNERS) revert BadRules();
        if (forecasts && r.sliceBps.length != 1) revert BadRules();
        uint256 sum = r.participationBps;
        for (uint256 i; i < r.sliceBps.length; ++i) {
            if (r.sliceBps[i] == 0) revert BadRules();
            sum += r.sliceBps[i];
        }
        if (sum != BPS) revert BadRules();
    }

    /// @dev Everything in MarketAnalytics, run on this market's own storage.
    fallback() external {
        address to = analytics;
        assembly {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), to, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            switch ok
            case 0 { revert(0, returndatasize()) }
            default { return(0, returndatasize()) }
        }
    }
}
