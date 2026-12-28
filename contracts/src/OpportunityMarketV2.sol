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
contract OpportunityMarketV2 {
    using SafeERC20 for IERC20;

    /*//////////////////////////////////////////////////////////////
                                TYPES
    //////////////////////////////////////////////////////////////*/

    /// @notice How the pool is split. sliceBps[i] goes to backers of the i-th
    ///         named winner, shared by stake; participationBps goes to every
    ///         backer, equally or by stake. Everything sums to 10_000.
    struct RewardRules {
        uint16 participationBps;
        bool participationByStake;
        uint16[] sliceBps;
    }

    struct Config {
        string metadata; // title/description text or a URI
        string[] options;
        uint40 closesAt; // backing ends
        uint40 resolveBy; // after this, unresolved markets pay every backer by stake
        uint64 minStake; // confidential-token units
        uint64 rewardPool; // confidential-token units
        uint16 crowd; // smallest group whose totals are ever shown
        bool inviteOnly;
        bool openListing; // backers may add options too
        bool sealedRules; // true: only `commitment` is stored until resolution
        bytes32 commitment; // keccak256(abi.encode(rules, salt)) when sealed
        RewardRules rules; // when announced
        address[] invites;
    }

    enum Phase {
        Open, // backing
        Closed, // waiting for the totals to be decrypted
        Resolving, // totals public, waiting for the sponsor
        Settled, // rewards claimable
        Void // stakes (and the sponsor's pool) returned
    }

    /*//////////////////////////////////////////////////////////////
                              CONSTANTS
    //////////////////////////////////////////////////////////////*/

    uint256 public constant VERSION = 2;
    uint256 public constant MAX_OPTIONS = 12;
    uint256 public constant MAX_WINNERS = 5;
    uint256 public constant MIN_CROWD = 3;
    uint256 internal constant BPS = 10_000;
    /// @notice If nobody could publish the totals this long after resolveBy
    ///         (e.g. a decryption outage), the market can be voided.
    uint256 public constant ABANDON_DELAY = 30 days;

    /*//////////////////////////////////////////////////////////////
                               STORAGE
    //////////////////////////////////////////////////////////////*/

    bool internal _initialized;
    bool public inviteOnly;
    bool public openListing;
    bool public sealedRules;
    bool public resultsRequested;
    bool public resultsPublished;
    bool public settled;
    bool public voided;
    bool public poolWithdrawn;
    /// @notice True when the sponsor missed resolveBy and the default split applied.
    bool public settledByDefault;

    address public sponsor;
    uint40 public openedAt;
    uint40 public closesAt;
    uint40 public resolveBy;
    uint16 public crowd;
    IConfidentialToken public token;
    uint64 public minStake;
    uint64 public rewardPool;
    bytes32 public commitment;
    string public metadata;

    string[] internal _options;
    RewardRules internal _rules;
    uint256[] internal _winners;

    mapping(address => bool) public invited;

    /// @notice Wallets that called back(). A wallet whose bet was refused
    ///         under encryption (too small, or no funds) is in here too.
    address[] public wallets;
    mapping(address => bool) public hasCalledBack;
    uint40[] internal _joinedAt;
    uint40[] internal _betAt;
    /// @notice Wallets invited so far, for turnout in invite-only markets.
    uint256 public inviteCount;

    // Encrypted, per option.
    mapping(uint256 => euint64) internal _total;
    mapping(uint256 => euint32) internal _backers;
    euint32 internal _participants;

    /// @dev What the sponsor may read. Each refresh adds a round, so their
    ///      history can be charted without searching event logs.
    struct Round {
        uint40 at;
        euint32 participants;
        euint64[] totals;
        euint32[] backers;
    }

    Round[] internal _rounds;

    // Encrypted, per backer.
    mapping(address => mapping(uint256 => euint64)) internal _stake;
    mapping(address => mapping(uint256 => ebool)) internal _backed;
    mapping(address => euint64) internal _stakeSum;
    mapping(address => ebool) internal _tookPart;

    // Encrypted until publishResults, then public.
    bytes32[] internal _resultHandles;
    uint64[] internal _finalTotals;
    uint32[] internal _finalBackers;
    uint32 public finalParticipants;
    uint256 public finalStaked;

    // Settlement.
    mapping(uint256 => uint64) public winnerPool; // option => its slice of the pool
    uint64 public equalShare; // paid to each backer
    uint64 public byStakePool; // shared by all backers, by stake
    /// @dev Reward per staked unit as 64.64 fixed point, see _rate.
    mapping(uint256 => uint128) internal _winnerRate;
    uint128 internal _byStakeRate;

    mapping(address => bool) public stakeReturned;
    mapping(address => bool) public rewardClaimed;

    /*//////////////////////////////////////////////////////////////
                           EVENTS AND ERRORS
    //////////////////////////////////////////////////////////////*/

    event OptionListed(uint256 indexed option, address indexed lister, string text);
    event Invited(address indexed account);
    event Backed(address indexed account);
    event AnalyticsRefreshed(uint256 indexed round);
    event ResultsRequested(bytes32[] handles);
    event ResultsPublished(uint32 participants, uint64[] totals, uint32[] backers);
    event Resolved(uint256[] winners, RewardRules rules, bool byDefault);
    event Voided();
    event Paid(address indexed account);
    event PoolWithdrawn(uint64 amount);

    error AlreadyInitialized();
    error OnlySponsor();
    error BadConfig();
    error BadRules();
    error BadWinners();
    error WrongPhase();
    error NotInvited();
    error SponsorCannotBack();
    error TooManyOptions();
    error EmptyText();
    error ListingClosed();
    error AnalyticsFrozen();
    error AlreadyBacked();
    error CommitmentMismatch();
    error TooEarly();
    error BadResults();
    error NothingToClaim();

    modifier onlySponsor() {
        if (msg.sender != sponsor) revert OnlySponsor();
        _;
    }

    modifier inPhase(Phase p) {
        if (phase() != p) revert WrongPhase();
        _;
    }

    /*//////////////////////////////////////////////////////////////
                                SETUP
    //////////////////////////////////////////////////////////////*/

    constructor() {
        _initialized = true; // the implementation itself is never used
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
                || c.minStake == 0 || c.rewardPool == 0 || c.options.length < 2 || bytes(c.metadata).length == 0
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

        if (c.sealedRules) {
            if (c.commitment == bytes32(0)) revert BadRules();
            sealedRules = true;
            commitment = c.commitment;
        } else {
            _checkRules(c.rules);
            _rules = c.rules;
        }

        _participants = _own(FHE.asEuint32(0));

        for (uint256 i; i < c.options.length; ++i) {
            _list(c.options[i], sponsor_);
        }
        _invite(c.invites);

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

    function invite(address[] calldata accounts) external onlySponsor inPhase(Phase.Open) {
        _invite(accounts);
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
        if (msg.sender == sponsor) revert SponsorCannotBack();
        if (inviteOnly && !invited[msg.sender]) revert NotInvited();
        if (!hasCalledBack[msg.sender]) {
            hasCalledBack[msg.sender] = true;
            wallets.push(msg.sender);
            _joinedAt.push(uint40(block.timestamp));
        }
        _betAt.push(uint40(block.timestamp));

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
            _total[k] = _own(FHE.add(_total[k], added));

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
            _backers[k] = _own(FHE.add(_backers[k], FHE.asEuint32(isNew)));
        }

        ebool tookPart = _tookPart[msg.sender];
        ebool joined;
        if (FHE.isInitialized(tookPart)) {
            joined = FHE.and(funded, FHE.not(tookPart));
            _tookPart[msg.sender] = _own(FHE.or(tookPart, funded));
            _stakeSum[msg.sender] = _own(FHE.add(_stakeSum[msg.sender], moved));
        } else {
            joined = funded;
            _tookPart[msg.sender] = _own(funded);
            _stakeSum[msg.sender] = _own(moved);
        }
        FHE.allow(_stakeSum[msg.sender], msg.sender);
        _participants = _own(FHE.add(_participants, FHE.asEuint32(joined)));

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
        bytes32[] memory handles = new bytes32[](1 + 2 * n);
        handles[0] = euint32.unwrap(_reveal(FHE.select(enough, _participants, FHE.asEuint32(0))));
        for (uint256 k; k < n; ++k) {
            euint64 t = _own(FHE.select(enough, _total[k], FHE.asEuint64(0)));
            FHE.makePubliclyDecryptable(t);
            handles[1 + k] = euint64.unwrap(t);
            handles[1 + n + k] = euint32.unwrap(_reveal(FHE.select(enough, _backers[k], FHE.asEuint32(0))));
        }
        _resultHandles = handles;
        emit ResultsRequested(handles);
    }

    /// @notice Anyone can submit the decrypted totals; the KMS signatures
    ///         over exactly these handles are what's trusted, not the caller.
    function publishResults(bytes calldata cleartexts, bytes calldata decryptionProof) external inPhase(Phase.Closed) {
        if (!resultsRequested) revert WrongPhase();
        uint256 n = _options.length;
        if (cleartexts.length != 32 * (1 + 2 * n)) revert BadResults();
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
        finalStaked = sum;
        emit ResultsPublished(participants, _finalTotals, _finalBackers);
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

        // `left` is the participation part, plus rounding.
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
        for (uint256 i; i < _winners.length; ++i) {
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

    function _addShare(euint128 sum, euint64 stake, uint128 rate) internal returns (euint128) {
        // No stake is recorded on an option listed after this account's last bet.
        if (rate == 0 || !FHE.isInitialized(stake)) return sum;
        return _plus(sum, FHE.mul(FHE.asEuint128(stake), rate));
    }

    function _plus(euint128 a, euint128 b) internal returns (euint128) {
        return FHE.isInitialized(a) ? FHE.add(a, b) : b;
    }

    /*//////////////////////////////////////////////////////////////
                                VIEWS
    //////////////////////////////////////////////////////////////*/

    function phase() public view returns (Phase) {
        if (voided) return Phase.Void;
        if (settled) return Phase.Settled;
        if (block.timestamp < closesAt) return Phase.Open;
        return resultsPublished ? Phase.Resolving : Phase.Closed;
    }

    function options() external view returns (string[] memory) {
        return _options;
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

    /*//////////////////////////////////////////////////////////////
                              INTERNALS
    //////////////////////////////////////////////////////////////*/

    function _list(string calldata text, address lister) internal {
        uint256 k = _options.length;
        if (k >= MAX_OPTIONS) revert TooManyOptions();
        if (bytes(text).length == 0) revert EmptyText();
        _options.push(text);
        euint64 zero64 = _own(FHE.asEuint64(0));
        euint32 zero32 = _own(FHE.asEuint32(0));
        _total[k] = zero64;
        _backers[k] = zero32;
        emit OptionListed(k, lister, text);
    }

    function _invite(address[] calldata accounts) internal {
        for (uint256 i; i < accounts.length; ++i) {
            if (invited[accounts[i]]) continue;
            invited[accounts[i]] = true;
            ++inviteCount;
            emit Invited(accounts[i]);
        }
    }

    function _checkRules(RewardRules calldata r) internal pure {
        if (r.sliceBps.length > MAX_WINNERS) revert BadRules();
        uint256 sum = r.participationBps;
        for (uint256 i; i < r.sliceBps.length; ++i) {
            if (r.sliceBps[i] == 0) revert BadRules();
            sum += r.sliceBps[i];
        }
        if (sum != BPS) revert BadRules();
    }

    function _void() internal {
        voided = true;
        emit Voided();
    }

    function _word(bytes calldata data, uint256 i) internal pure returns (uint256) {
        return uint256(bytes32(data[32 * i:32 * i + 32]));
    }

    function _own(ebool v) internal returns (ebool) {
        return FHE.allowThis(v);
    }

    function _own(euint32 v) internal returns (euint32) {
        return FHE.allowThis(v);
    }

    function _own(euint64 v) internal returns (euint64) {
        return FHE.allowThis(v);
    }

    function _reveal(euint32 v) internal returns (euint32) {
        return FHE.makePubliclyDecryptable(FHE.allowThis(v));
    }
}
