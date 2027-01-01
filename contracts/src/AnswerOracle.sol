// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {PrecisionMarket} from "./PrecisionMarket.sol";
import {PrecisionMarketFactory} from "./PrecisionMarketFactory.sol";

/// @title AnswerOracle
/// @notice Brings numbers no price feed carries to precision markets that name
///         this contract as their source.
///
///         Anyone proposes the answer and puts down a bond. If nobody objects
///         within the challenge window, it's final and the bond goes back. To
///         object, put down the same bond behind a different number; then a
///         fixed council votes, and whoever was wrong loses their bond to the
///         other. If the council doesn't reach a decision before the market's
///         own deadline, both bonds go back and the market refunds everyone.
///
///         What it can't do: tell that a proposer or council member played from
///         another wallet. It only refuses the wallet that played.
contract AnswerOracle {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Proposed,
        Disputed,
        Final,
        Expired
    }

    struct Answer {
        Status status;
        address proposer;
        address challenger;
        uint64 value; // proposed; once Final, the number sent to the market
        uint64 counter; // the challenger's number
        uint40 proposedAt;
    }

    PrecisionMarketFactory public immutable factory;
    /// @notice Plain USDC, the token beneath the markets' confidential one.
    IERC20 public immutable bondToken;
    uint256 public immutable bond;
    /// @notice How long a proposal can be challenged.
    uint40 public immutable window;
    /// @notice Kept free before a market's deadline, so a council can decide.
    uint40 public immutable councilTime;
    uint256 public immutable threshold;

    address[] internal _council;
    mapping(address => bool) public onCouncil;
    mapping(address market => Answer) public answers;
    mapping(address market => mapping(address member => uint256)) internal _vote; // value + 1
    mapping(address market => mapping(uint64 value => uint256)) public votes;

    event Proposed(address indexed market, address indexed proposer, uint64 value, string evidence);
    event Challenged(address indexed market, address indexed challenger, uint64 value, string evidence);
    event Voted(address indexed market, address indexed member, uint64 value);
    event Finalized(address indexed market, uint64 value);
    event Expired(address indexed market);

    error BadConfig();
    error NotOurs();
    error WrongStatus();
    error NotDue();
    error WindowOver();
    error WindowOpen();
    error TooLateToPropose();
    error SameNumber();
    error OutOfRange();
    error OnlyCouncil();
    error HasPlayed();

    constructor(
        PrecisionMarketFactory factory_,
        uint256 bond_,
        uint40 window_,
        uint40 councilTime_,
        address[] memory council_,
        uint256 threshold_
    ) {
        if (bond_ == 0 || window_ == 0 || councilTime_ == 0 || threshold_ * 2 <= council_.length || threshold_ > council_.length) {
            revert BadConfig();
        }
        factory = factory_;
        bondToken = IERC20(factory_.token().underlying());
        bond = bond_;
        window = window_;
        councilTime = councilTime_;
        threshold = threshold_;
        for (uint256 i; i < council_.length; ++i) {
            if (council_[i] == address(0) || onCouncil[council_[i]]) revert BadConfig();
            onCouncil[council_[i]] = true;
        }
        _council = council_;
    }

    function council() external view returns (address[] memory) {
        return _council;
    }

    /// @notice Puts an answer forward, with a bond. `evidence` says where it was read.
    function propose(address market, uint64 value, string calldata evidence) external {
        Answer storage a = answers[market];
        if (a.status != Status.None) revert WrongStatus();
        if (!factory.isMarket(market)) revert NotOurs();
        PrecisionMarket m = PrecisionMarket(market);
        PrecisionMarket.Config memory c = m.config();
        if (c.source != PrecisionMarket.Source.Named || c.from != address(this)) revert NotOurs();
        if (block.timestamp < c.answerAt || m.phase() != PrecisionMarket.Phase.Waiting) revert NotDue();
        // A challenge at the last moment must still leave the council its time.
        if (block.timestamp + window + councilTime > c.resolveBy) revert TooLateToPropose();
        _check(m, value);

        a.status = Status.Proposed;
        a.proposer = msg.sender;
        a.value = value;
        a.proposedAt = uint40(block.timestamp);
        emit Proposed(market, msg.sender, value, evidence);
        bondToken.safeTransferFrom(msg.sender, address(this), bond);
    }

    /// @notice Objects to a proposal with another number and the same bond.
    ///         Players may do this too: it only sends the question to the council.
    function challenge(address market, uint64 value, string calldata evidence) external {
        Answer storage a = answers[market];
        if (a.status != Status.Proposed) revert WrongStatus();
        if (block.timestamp >= a.proposedAt + window) revert WindowOver();
        if (value == a.value) revert SameNumber();
        if (value >= PrecisionMarket(market).MAX_VALUE()) revert OutOfRange();

        a.status = Status.Disputed;
        a.challenger = msg.sender;
        a.counter = value;
        emit Challenged(market, msg.sender, value, evidence);
        bondToken.safeTransferFrom(msg.sender, address(this), bond);
    }

    /// @notice Sends an unchallenged proposal to its market. Anyone can call it.
    function finalize(address market) external {
        Answer storage a = answers[market];
        if (a.status != Status.Proposed) revert WrongStatus();
        if (block.timestamp < a.proposedAt + window) revert WindowOpen();
        _finish(market, a, a.value, a.proposer, bond);
    }

    /// @notice A council member names the right number, which can be a third
    ///         one. A vote can be changed until enough members agree.
    function vote(address market, uint64 value) external {
        Answer storage a = answers[market];
        if (!onCouncil[msg.sender]) revert OnlyCouncil();
        if (a.status != Status.Disputed) revert WrongStatus();
        // Nobody judges their own dispute.
        if (msg.sender == a.proposer || msg.sender == a.challenger) revert OnlyCouncil();
        _check(PrecisionMarket(market), value);

        uint256 before = _vote[market][msg.sender];
        if (before != 0) --votes[market][uint64(before - 1)];
        _vote[market][msg.sender] = uint256(value) + 1;
        emit Voted(market, msg.sender, value);
        if (++votes[market][value] < threshold) return;
        // Unless the proposal was right, the challenge was worth making.
        _finish(market, a, value, value == a.value ? a.proposer : a.challenger, 2 * bond);
    }

    /// @notice Returns the bonds if the market's deadline passed without a final answer.
    function expire(address market) external {
        Answer storage a = answers[market];
        Status s = a.status;
        if (s != Status.Proposed && s != Status.Disputed) revert WrongStatus();
        if (block.timestamp <= PrecisionMarket(market).config().resolveBy) revert NotDue();
        a.status = Status.Expired;
        emit Expired(market);
        bondToken.safeTransfer(a.proposer, bond);
        if (s == Status.Disputed) bondToken.safeTransfer(a.challenger, bond);
    }

    function _check(PrecisionMarket m, uint64 value) internal view {
        if (value >= m.MAX_VALUE()) revert OutOfRange();
        if (m.hasPlayed(msg.sender)) revert HasPlayed();
    }

    function _finish(address market, Answer storage a, uint64 value, address to, uint256 amount) internal {
        a.status = Status.Final;
        a.value = value;
        emit Finalized(market, value);
        PrecisionMarket(market).answerNamed(value);
        bondToken.safeTransfer(to, amount);
    }
}
