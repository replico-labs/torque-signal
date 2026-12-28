// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint32, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {IConfidentialToken} from "./IConfidentialToken.sol";

/// @title MarketBase
/// @notice State and bookkeeping shared by the two halves of a market:
///         OpportunityMarketV2 (setup, backing, resolution, payouts) and
///         MarketAnalytics (forecasts, analytics, results, views). One contract
///         would exceed the 24,576-byte limit, so the first delegates calls it
///         doesn't know to the second. Both use exactly this storage.
abstract contract MarketBase {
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
        string[] groups; // team or role names, invite-only markets; may be empty
        uint8[] inviteGroups; // one per invite, 1-based, when groups are used
        bool forecasts; // backers spread one stake over the options instead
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
    uint256 public constant MAX_GROUPS = 4;
    /// @notice Each forecast multiplies under encryption once per option.
    uint256 public constant MAX_FORECAST_OPTIONS = 6;
    /// @notice About 1.1M cUSDC. Keeps a forecast's stake x 10,000 inside 64 bits.
    uint64 public constant MAX_FORECAST_STAKE = 2 ** 40;
    /// @dev Stake sizes are counted in bands that start at these multiples of
    ///      minStake; the first band starts at minStake itself.
    uint256 internal constant EDGES = 5;
    /// @dev The combined stake of the three largest backers is only shown if
    ///      at least three others took part too.
    uint256 internal constant TOP = 3;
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
    /// @notice The sponsor's label for an invited wallet: 0 none, else 1-based.
    mapping(address => uint8) public groupOf;
    string[] internal _groups;
    bool public forecasts;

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
        euint32[] atLeast; // backers whose stake reaches each size edge
    }

    Round[] internal _rounds;

    // Encrypted, per backer.
    mapping(address => mapping(uint256 => euint64)) internal _stake;
    mapping(address => mapping(uint256 => ebool)) internal _backed;
    mapping(address => euint64) internal _stakeSum;
    mapping(address => ebool) internal _tookPart;

    // Encrypted, over all backers.
    euint32[5] internal _atLeast;
    euint64[3] internal _top; // the three largest stakes, largest first

    // Encrypted, per group (1-based) and option.
    mapping(uint256 => euint32) internal _groupPeople;
    mapping(uint256 => mapping(uint256 => euint64)) internal _groupTotal;
    mapping(uint256 => mapping(uint256 => euint32)) internal _groupBackers;

    // Forecasts: stake x sum of squared shares, per backer and overall.
    mapping(address => euint64) internal _spread;
    euint64 internal _spreadTotal;

    // Encrypted until publishResults, then public.
    bytes32[] internal _resultHandles;
    uint64[] internal _finalTotals;
    uint32[] internal _finalBackers;
    uint32 public finalParticipants;
    uint256 public finalStaked;
    uint64 public finalSpread;
    /// @notice Combined stake of the three largest backers; 0 when too few took part.
    uint64 public finalTop;
    uint32[] internal _finalAtLeast;

    struct GroupResult {
        uint32 participants;
        uint64[] totals;
        uint32[] backers;
    }

    bytes32[][] internal _groupHandles;
    GroupResult[] internal _groupResults;

    // Settlement.
    mapping(uint256 => uint64) public winnerPool; // option => its slice of the pool
    uint64 public equalShare; // paid to each backer
    uint64 public byStakePool; // shared by all backers, by stake
    /// @dev Reward per staked unit as 64.64 fixed point, see _rate.
    mapping(uint256 => uint128) internal _winnerRate;
    uint128 internal _byStakeRate;
    /// @dev Forecasts: reward per unit of stake x score, see _resolveForecast.
    uint128 internal _scoreRate;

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
    event GroupsRequested();
    event GroupsPublished();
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
    error WrongMode();

    modifier onlySponsor() {
        if (msg.sender != sponsor) revert OnlySponsor();
        _;
    }

    modifier inPhase(Phase p) {
        if (phase() != p) revert WrongPhase();
        _;
    }

    constructor() {
        _initialized = true; // only clones are ever used as markets
    }

    function phase() public view returns (Phase) {
        if (voided) return Phase.Void;
        if (settled) return Phase.Settled;
        if (block.timestamp < closesAt) return Phase.Open;
        return resultsPublished ? Phase.Resolving : Phase.Closed;
    }

    /*//////////////////////////////////////////////////////////////
                             BOOKKEEPING
    //////////////////////////////////////////////////////////////*/

    function _enter() internal {
        if (msg.sender == sponsor) revert SponsorCannotBack();
        if (inviteOnly && !invited[msg.sender]) revert NotInvited();
        if (!hasCalledBack[msg.sender]) {
            hasCalledBack[msg.sender] = true;
            wallets.push(msg.sender);
            _joinedAt.push(uint40(block.timestamp));
        }
        _betAt.push(uint40(block.timestamp));
    }

    /// @dev Adds a bet's part on option k to the market's and the group's
    ///      totals. `isNew` is true if this backer wasn't on k before.
    function _count(uint256 k, euint64 added, ebool isNew) internal {
        euint32 one = FHE.asEuint32(isNew);
        _total[k] = _own(FHE.add(_total[k], added));
        _backers[k] = _own(FHE.add(_backers[k], one));
        // Which group a wallet is in is public, so only that group is touched.
        uint256 g = groupOf[msg.sender];
        if (g != 0) {
            _groupTotal[g][k] = _own(_sum(_groupTotal[g][k], added));
            _groupBackers[g][k] = _own(_sum(_groupBackers[g][k], one));
        }
    }

    /// @dev Records the backer's whole stake after this bet moved `moved`.
    function _settleStake(euint64 moved, ebool funded) internal {
        euint64 old = _stakeSum[msg.sender];
        ebool before = _tookPart[msg.sender];
        euint64 sum = moved;
        ebool joined = funded;
        ebool tookPart = funded;
        if (FHE.isInitialized(old)) {
            sum = FHE.add(old, moved);
            joined = FHE.and(funded, FHE.not(before));
            tookPart = FHE.or(before, funded);
        }
        _stakeSum[msg.sender] = _own(sum);
        FHE.allow(sum, msg.sender);
        _tookPart[msg.sender] = _own(tookPart);
        euint32 one = FHE.asEuint32(joined);
        _participants = _own(FHE.add(_participants, one));
        uint256 g = groupOf[msg.sender];
        if (g != 0) _groupPeople[g] = _own(_sum(_groupPeople[g], one));

        _countSize(old, sum);
        _rank(old, sum);
    }

    function edge(uint256 i) public view returns (uint64) {
        uint8[EDGES] memory times = [2, 5, 10, 25, 100];
        return minStake * times[i];
    }

    /// @dev Counts a backer once at every size edge their stake has reached.
    function _countSize(euint64 old, euint64 sum) internal {
        for (uint256 i; i < EDGES; ++i) {
            uint64 e = edge(i);
            ebool crossed = FHE.ge(sum, e);
            if (FHE.isInitialized(old)) crossed = FHE.and(crossed, FHE.lt(old, e));
            _atLeast[i] = _own(FHE.add(_atLeast[i], FHE.asEuint32(crossed)));
        }
    }

    /// @dev Keeps the three largest stakes, largest first. `sum` goes in; what
    ///      drops out is this backer's old stake if it was listed, or else the
    ///      smallest. Each place is worked out from the old list alone, which
    ///      keeps the chain of encrypted steps short.
    function _rank(euint64 old, euint64 sum) internal {
        euint64[TOP] memory t = _top;
        _top[0] = _own(FHE.max(t[0], sum));
        for (uint256 i = 1; i < TOP; ++i) {
            // Insert: a larger newcomer pushes everyone below it down one.
            euint64 next = FHE.max(t[i], FHE.min(t[i - 1], sum));
            // But places after the backer's own old one don't move. An old
            // stake that isn't listed is smaller than all three.
            if (FHE.isInitialized(old)) next = FHE.select(FHE.le(t[i - 1], old), t[i], next);
            _top[i] = _own(next);
        }
    }

    function _sum(euint64 a, euint64 b) internal returns (euint64) {
        return FHE.isInitialized(a) ? FHE.add(a, b) : b;
    }

    function _sum(euint32 a, euint32 b) internal returns (euint32) {
        return FHE.isInitialized(a) ? FHE.add(a, b) : b;
    }

    function _void() internal {
        voided = true;
        emit Voided();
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
}
