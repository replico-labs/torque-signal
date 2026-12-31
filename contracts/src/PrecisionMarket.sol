// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint32, euint64, euint128, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IConfidentialToken} from "./IConfidentialToken.sol";

/// @dev The parts of an opportunity market whose totals can be an answer.
interface ISignal {
    function sponsor() external view returns (address);
    function closesAt() external view returns (uint40);
    function forecasts() external view returns (bool);
    function voided() external view returns (bool);
    function resultsPublished() external view returns (bool);
    function hasCalledBack(address) external view returns (bool);
    function invited(address) external view returns (bool);
    function options() external view returns (string[] memory);
    function results() external view returns (uint32, uint64[] memory, uint32[] memory);
}

/// @dev Chainlink's AggregatorV3Interface, as far as it's used here.
interface IFeed {
    function decimals() external view returns (uint8);
    function getRoundData(uint80 id) external view returns (uint80, int256, uint256, uint256, uint80);
}

/// @title PrecisionMarket
/// @notice Players predict one exact number and put a stake behind it. The
///         closer they are, the larger their part of the pot:
///
///           closeness = 1 - (distance from the answer) / cutoff, never below 0
///           points    = stake x closeness
///           payout    = pot x points / everyone's points
///
///         The pot is every stake plus the creator's bonus, and all of it goes
///         to the players. Unlike an opportunity market, STAKES CAN BE LOST.
///
///         THE ANSWER comes from one of three places, fixed at creation:
///         - Signal: an opportunity market's published totals. Read on-chain,
///           so nobody decides it.
///         - Feed: the first Chainlink round at or after `answerAt`, which
///           anyone can submit and the contract checks.
///         - Named: a wallet everyone can see posts it. Players trust it.
///
///         WHO CAN READ WHAT
///         - A player: their own prediction, stake and points.
///         - Everyone, once scored: how many played, the pot and the sum of
///           points, and only if at least `crowd` players took part.
///         - Nobody, ever: anyone else's prediction, stake or payout.
///
///         LIMITS, STATED PLAINLY
///         - An opportunity market's crowd can move its own totals, and its
///           stakes are refundable. Its sponsor and the wallets that backed it
///           or were invited can't play here, but a second wallet can.
///           Low stake limits make that less worthwhile; nothing prevents it.
///         - A price can be pushed around `answerAt`, easily for thin tokens.
///         - Unaudited.
///
/// @dev Deployed as an EIP-1167 clone.
contract PrecisionMarket {
    using SafeERC20 for IERC20;

    enum Source {
        Named,
        Signal,
        Feed
    }

    enum Metric {
        People, // option's share of backers, in percent
        Money, // option's share of the money, in percent
        Conviction // its average stake, where 100 is the market's average
    }

    enum Phase {
        Open, // taking predictions
        Waiting, // for the answer
        Scoring, // under encryption, a few players per transaction
        Counting, // waiting for the pot and points to be decrypted
        Settled,
        Void // stakes and bonus returned
    }

    struct Config {
        string metadata; // title and details
        string unit; // "%", "USD"
        Source source;
        address from; // the wallet, opportunity market or feed that answers
        Metric metric; // Signal only
        uint8 option; // Signal only
        uint8 decimals; // of predictions and the answer
        uint40 closesAt; // predictions end
        uint40 answerAt; // when the answer is taken; Signal: that market's close
        uint40 resolveBy; // no answer by then: everyone is refunded
        bool relative; // cutoff is in hundredths of a percent of the answer
        uint64 cutoff; // distance that earns nothing, in units or as above
        uint64 minStake;
        uint64 maxStake;
        uint64 bonus; // added to the pot by the creator
        uint16 crowd; // fewer players than this: refunds, and nothing revealed
    }

    uint256 public constant VERSION = 1;
    uint256 public constant MIN_CROWD = 3;
    /// @notice With the limits below, keeps the sum of points inside 64 bits.
    uint256 public constant MAX_PLAYERS = 1000;
    /// @notice About 1.1M cUSDC.
    uint64 public constant MAX_STAKE = 2 ** 40;
    /// @notice Predictions, answers and cutoffs stay under this.
    uint64 public constant MAX_VALUE = 2 ** 50;
    /// @notice A perfect prediction's closeness.
    uint64 public constant PERFECT = 10_000;
    uint256 internal constant BPS = 10_000;
    /// @dev An option needs this many backers before conviction means anything.
    uint256 internal constant MIN_CONVICTION = 3;
    /// @notice If scoring or decryption still hasn't finished this long after
    ///         resolveBy, everyone can be refunded.
    uint256 public constant ABANDON_DELAY = 7 days;

    bool internal _initialized;
    bool public answered;
    bool public settled;
    bool public voided;
    bool public bonusWithdrawn;
    address public creator;
    IConfidentialToken public token;
    uint40 public openedAt;
    Config internal _config;

    /// @notice Wallets that called predict(), including any whose entry was
    ///         refused under encryption.
    address[] public players;
    mapping(address => bool) public hasPlayed;
    uint40[] internal _joinedAt;
    mapping(address => bool) public claimed;

    // Encrypted, per player.
    mapping(address => euint64) internal _guess;
    mapping(address => euint64) internal _stake;
    mapping(address => euint64) internal _points;

    // Encrypted, over all players.
    euint32 internal _people;
    euint64 internal _staked;
    euint64 internal _pointSum;

    uint64 public answer;
    /// @notice The distance that earns nothing, in the answer's own units.
    uint64 public reach;
    /// @notice Players scored so far, in `players` order.
    uint256 public scored;
    bytes32[] internal _handles;

    uint32 public finalPeople;
    uint64 public finalStaked;
    uint64 public finalPoints;
    /// @dev Payout per point as 64.64 fixed point.
    uint128 internal _rate;

    event Predicted(address indexed player);
    event Answered(uint64 answer, uint64 reach);
    event Scored(uint256 upTo);
    event Settled(uint32 people, uint64 staked, uint64 points);
    event Voided();
    event Paid(address indexed player);
    event BonusWithdrawn(uint64 amount);

    error AlreadyInitialized();
    error BadConfig();
    error WrongPhase();
    error WrongSource();
    error CannotPlay();
    error Full();
    error OnlyResolver();
    error OnlyCreator();
    error TooEarly();
    error TooLate();
    error NoAnswerYet();
    error BadRound();
    error BadAnswer();
    error BadResults();
    error NothingToClaim();

    constructor() {
        _initialized = true; // only clones are ever used as markets
    }

    /// @notice Called by the factory in the transaction that clones this
    ///         market, after it has moved the bonus's underlying tokens here
    ///         and checked that a Signal source is a genuine market.
    function initialize(address creator_, IConfidentialToken token_, Config calldata c) external {
        if (_initialized) revert AlreadyInitialized();
        _initialized = true;
        FHE.setCoprocessor(ZamaConfig.getCoprocessorConfig());

        if (
            creator_ == address(0) || bytes(c.metadata).length == 0 || c.from == address(0) || c.closesAt <= block.timestamp
                || c.answerAt < c.closesAt || c.resolveBy <= c.answerAt || c.crowd < MIN_CROWD || c.crowd > MAX_PLAYERS
                || c.minStake == 0 || c.maxStake < c.minStake || c.maxStake > MAX_STAKE || c.cutoff == 0
                || c.cutoff >= (c.relative ? BPS + 1 : MAX_VALUE) || c.decimals > 8 || c.bonus > MAX_VALUE
        ) revert BadConfig();
        if (c.source == Source.Signal) {
            ISignal s = ISignal(c.from);
            // Shares and conviction are worked out to two decimal places.
            if (s.forecasts() || c.option >= s.options().length || c.answerAt != s.closesAt() || c.decimals != 2) {
                revert BadConfig();
            }
        } else if (c.source == Source.Feed) {
            if (c.decimals > IFeed(c.from).decimals()) revert BadConfig();
        }

        creator = creator_;
        token = token_;
        openedAt = uint40(block.timestamp);
        _config = c;
        _people = FHE.allowThis(FHE.asEuint32(0));
        euint64 nothing = FHE.allowThis(FHE.asEuint64(0));
        _staked = nothing;
        _pointSum = nothing;

        if (c.bonus != 0) {
            IERC20 underlying = IERC20(token_.underlying());
            uint256 raw = uint256(c.bonus) * token_.rate();
            underlying.forceApprove(address(token_), raw);
            token_.wrap(address(this), raw);
        }
    }

    function phase() public view returns (Phase) {
        if (voided) return Phase.Void;
        if (settled) return Phase.Settled;
        if (block.timestamp < _config.closesAt) return Phase.Open;
        if (!answered) return Phase.Waiting;
        return scored < players.length ? Phase.Scoring : Phase.Counting;
    }

    modifier inPhase(Phase p) {
        if (phase() != p) revert WrongPhase();
        _;
    }

    /// @notice False for the wallets that can influence the answer or, for an
    ///         opportunity market's sponsor, see it coming.
    function mayPlay(address who) public view returns (bool) {
        Config storage c = _config;
        if (c.source == Source.Named) return who != c.from;
        if (c.source == Source.Feed) return true;
        ISignal s = ISignal(c.from);
        return who != s.sponsor() && !s.hasCalledBack(who) && !s.invited(who);
    }

    /// @notice Stakes an encrypted amount on an encrypted prediction. The caller
    ///         must first make this market an operator on the confidential token.
    ///
    ///         One prediction per wallet, and it can't be changed. An amount
    ///         outside the limits, or above the caller's balance, can't revert -
    ///         that would leak it. Nothing is taken or recorded instead, the
    ///         caller sees so by decrypting their position, and can try again.
    function predict(externalEuint64 guessInput, externalEuint64 amountInput, bytes calldata proof)
        external
        inPhase(Phase.Open)
    {
        if (!mayPlay(msg.sender)) revert CannotPlay();
        bool again = hasPlayed[msg.sender];
        if (!again) {
            if (players.length >= MAX_PLAYERS) revert Full();
            hasPlayed[msg.sender] = true;
            players.push(msg.sender);
            _joinedAt.push(uint40(block.timestamp));
        }

        euint64 guess = FHE.fromExternal(guessInput, proof);
        euint64 amount = FHE.fromExternal(amountInput, proof);
        ebool valid = FHE.and(FHE.ge(amount, _config.minStake), FHE.le(amount, _config.maxStake));
        valid = FHE.and(valid, FHE.lt(guess, MAX_VALUE));
        if (again) valid = FHE.and(valid, FHE.eq(_stake[msg.sender], uint64(0)));
        amount = FHE.select(valid, amount, FHE.asEuint64(0));

        // Moves `amount`, or nothing at all if the balance is short.
        FHE.allowTransient(amount, address(token));
        euint64 moved = token.confidentialTransferFrom(msg.sender, address(this), amount);
        ebool funded = FHE.gt(moved, uint64(0));

        euint64 stake = moved;
        if (again) {
            stake = FHE.add(_stake[msg.sender], moved);
            guess = FHE.select(funded, guess, _guess[msg.sender]);
        }
        _stake[msg.sender] = FHE.allow(FHE.allowThis(stake), msg.sender);
        _guess[msg.sender] = FHE.allow(FHE.allowThis(guess), msg.sender);
        _staked = FHE.allowThis(FHE.add(_staked, moved));
        _people = FHE.allowThis(FHE.add(_people, FHE.asEuint32(funded)));
        emit Predicted(msg.sender);
    }

    /*//////////////////////////////////////////////////////////////
                               THE ANSWER
    //////////////////////////////////////////////////////////////*/

    modifier dueFrom(Source s) {
        if (_config.source != s) revert WrongSource();
        if (phase() != Phase.Waiting) revert WrongPhase();
        if (block.timestamp < _config.answerAt) revert TooEarly();
        if (block.timestamp > _config.resolveBy) revert TooLate();
        _;
    }

    /// @notice Named source: the wallet fixed at creation posts the number.
    function answerNamed(uint64 value) external dueFrom(Source.Named) {
        if (msg.sender != _config.from) revert OnlyResolver();
        _answer(value);
    }

    /// @notice Signal source: anyone can bring the market's published totals in.
    ///         If that market was called off, or can't give this figure, everyone
    ///         here is refunded.
    function answerFromSignal() external dueFrom(Source.Signal) {
        ISignal s = ISignal(_config.from);
        if (s.voided()) return _void();
        if (!s.resultsPublished()) revert NoAnswerYet();
        (, uint64[] memory totals, uint32[] memory backers) = s.results();
        uint256 k = _config.option;
        uint256 money;
        uint256 people;
        for (uint256 i; i < totals.length; ++i) {
            money += totals[i];
            people += backers[i];
        }
        Metric metric = _config.metric;
        if (money == 0 || people == 0) return _void();
        if (metric == Metric.People) return _answer((backers[k] * BPS) / people);
        if (metric == Metric.Money) return _answer((totals[k] * BPS) / money);
        if (backers[k] < MIN_CONVICTION) return _void();
        _answer((totals[k] * people * BPS) / (backers[k] * money));
    }

    /// @notice Feed source: anyone can bring in the first round at or after
    ///         answerAt. The round before it must be earlier, so there's only
    ///         one round that passes.
    function answerFromFeed(uint80 round) external dueFrom(Source.Feed) {
        IFeed f = IFeed(_config.from);
        (, int256 value,, uint256 at,) = f.getRoundData(round);
        (,,, uint256 before,) = f.getRoundData(round - 1);
        if (at < _config.answerAt || before == 0 || before >= _config.answerAt) revert BadRound();
        if (value <= 0) revert BadAnswer();
        _answer(uint256(value) / 10 ** (f.decimals() - _config.decimals));
    }

    function _answer(uint256 value) internal {
        if (value >= MAX_VALUE) revert BadAnswer();
        if (players.length < _config.crowd) return _void();
        uint256 r = _config.relative ? (value * _config.cutoff) / BPS : _config.cutoff;
        answered = true;
        answer = uint64(value);
        reach = r == 0 ? 1 : uint64(r);
        emit Answered(uint64(value), reach);
    }

    /*//////////////////////////////////////////////////////////////
                               SETTLEMENT
    //////////////////////////////////////////////////////////////*/

    /// @notice Works out the next `count` players' points under encryption.
    ///         Anyone can call it, as often as needed. After the last player the
    ///         totals are released for decryption.
    function score(uint256 count) external inPhase(Phase.Scoring) {
        uint256 n = players.length;
        uint256 at = scored;
        uint256 end = count < n - at ? at + count : n;
        euint64 sum = _pointSum;
        for (; at < end; ++at) {
            address who = players[at];
            euint64 guess = _guess[who];
            euint64 off = FHE.sub(FHE.max(guess, answer), FHE.min(guess, answer));
            euint64 left = FHE.sub(reach, FHE.min(off, reach));
            // left <= reach < 2^50, so this stays inside 64 bits.
            euint64 closeness = FHE.div(FHE.mul(left, PERFECT), reach);
            euint64 points = FHE.mul(_stake[who], closeness);
            _points[who] = FHE.allow(FHE.allowThis(points), who);
            sum = FHE.add(sum, points);
        }
        _pointSum = FHE.allowThis(sum);
        scored = end;
        emit Scored(end);
        if (end == n) {
            ebool enough = FHE.ge(_people, uint32(_config.crowd));
            _handles.push(euint32.unwrap(FHE.makePubliclyDecryptable(FHE.select(enough, _people, FHE.asEuint32(0)))));
            _handles.push(euint64.unwrap(FHE.makePubliclyDecryptable(FHE.select(enough, _staked, FHE.asEuint64(0)))));
            _handles.push(euint64.unwrap(FHE.makePubliclyDecryptable(FHE.select(enough, sum, FHE.asEuint64(0)))));
        }
    }

    /// @notice Anyone can submit the decrypted totals; Zama's signatures over
    ///         exactly these handles are what's trusted. If nobody was within
    ///         reach of the answer, everyone gets their stake back.
    function publish(bytes calldata cleartexts, bytes calldata proof) external inPhase(Phase.Counting) {
        if (cleartexts.length != 96) revert BadResults();
        FHE.checkSignatures(_handles, cleartexts, proof);
        (uint32 people, uint64 staked, uint64 points) = abi.decode(cleartexts, (uint32, uint64, uint64));
        if (people == 0 || points == 0) return _void();
        finalPeople = people;
        finalStaked = staked;
        finalPoints = points;
        // Below 2^128: the pot is under 2^64 and there's at least one point.
        _rate = uint128(((uint256(staked) + _config.bonus) << 64) / points);
        settled = true;
        emit Settled(people, staked, points);
    }

    /// @notice Refunds everyone if no answer came in time, or if scoring or
    ///         decryption never finished.
    function refund() external {
        Phase p = phase();
        bool late = p == Phase.Waiting && block.timestamp > _config.resolveBy;
        bool stuck =
            (p == Phase.Scoring || p == Phase.Counting) && block.timestamp > uint256(_config.resolveBy) + ABANDON_DELAY;
        if (!late && !stuck) revert TooEarly();
        _void();
    }

    /// @notice Pays the caller as one encrypted amount, so a win and a loss look
    ///         the same from outside. Rounds down by at most one unit.
    function claim() external {
        Phase p = phase();
        if (p != Phase.Settled && p != Phase.Void) revert WrongPhase();
        if (!hasPlayed[msg.sender] || claimed[msg.sender]) revert NothingToClaim();
        claimed[msg.sender] = true;
        euint64 amount = _stake[msg.sender];
        if (p == Phase.Settled) {
            // points x rate <= pot x 2^64, because these points are in the sum.
            amount = FHE.asEuint64(FHE.shr(FHE.mul(FHE.asEuint128(_points[msg.sender]), _rate), uint8(64)));
        }
        FHE.allowTransient(amount, address(token));
        token.confidentialTransfer(msg.sender, amount);
        emit Paid(msg.sender);
    }

    /// @notice A market that was called off returns the bonus.
    function withdrawBonus() external inPhase(Phase.Void) {
        if (msg.sender != creator) revert OnlyCreator();
        if (bonusWithdrawn || _config.bonus == 0) revert NothingToClaim();
        bonusWithdrawn = true;
        euint64 amount = FHE.asEuint64(_config.bonus);
        FHE.allowTransient(amount, address(token));
        token.confidentialTransfer(msg.sender, amount);
        emit BonusWithdrawn(_config.bonus);
    }

    function _void() internal {
        voided = true;
        emit Voided();
    }

    /*//////////////////////////////////////////////////////////////
                                 VIEWS
    //////////////////////////////////////////////////////////////*/

    function config() external view returns (Config memory) {
        return _config;
    }

    function playerCount() external view returns (uint256) {
        return players.length;
    }

    /// @notice When each wallet first called predict(), in `players` order.
    function joinTimes() external view returns (uint40[] memory) {
        return _joinedAt;
    }

    /// @notice Handles to pass to publicDecrypt, in publish order.
    function resultHandles() external view returns (bytes32[] memory) {
        return _handles;
    }

    /// @notice Encrypted; only this player can decrypt them. `points` is empty
    ///         until they've been scored.
    function positionOf(address who) external view returns (euint64 guess, euint64 stake, euint64 points) {
        return (_guess[who], _stake[who], _points[who]);
    }
}
