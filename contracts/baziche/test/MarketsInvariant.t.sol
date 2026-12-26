// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ArcadeDiamonds} from "../ArcadeDiamonds.sol";
import {ArcadeMarkets} from "../ArcadeMarkets.sol";
import {Payments} from "./Payments.sol";

interface Vm {
    function addr(uint256 privateKey) external pure returns (address);
    function sign(uint256 privateKey, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
    function prank(address sender) external;
    function warp(uint256 newTimestamp) external;
}

/**
 * Drives the markets through random sequences on behalf of the invariant runner: positions with
 * real signatures from the operator's key and the bettor's on several outcomes of several markets,
 * markets settled, cancelled and expired, claims in any order and sent by anybody, fees withdrawn
 * and Diamonds sent to the contract by a plain transfer, so every path that moves the contract's
 * books is exercised.
 *
 * Every action guards its own preconditions and returns early instead of reverting, so the
 * fuzzer spends its budget on sequences that reach the contract. It mirrors what came in and what
 * left, and remembers every position, which is what the invariants compare the contract's own
 * totals against.
 */
contract MarketsHandler {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint256 public constant ACTORS = 4;
    uint256 private constant ACTOR_KEYS = 0xC0FFEE;

    ArcadeDiamonds public immutable diamonds;
    ArcadeMarkets public immutable markets;
    uint256 private immutable operatorKey;
    address private immutable operator;
    address private immutable admin;

    address[ACTORS] public actors;

    ArcadeMarkets.Terms[] private opened;
    bytes32[] private placed;

    /// @notice Everything ever staked.
    uint256 public ghostIn;

    /// @notice Everything that ever left: claims and fees withdrawn.
    uint256 public ghostOut;

    /// @notice What was sent to the contract by plain transfers, which belongs to no market.
    uint256 public ghostStray;

    /// @notice What each actor's positions were paid. An actor buys exactly what they stake, so it
    ///         is all their wallet should hold.
    mapping(address actor => uint256 amount) public ghostPaid;

    constructor(ArcadeDiamonds diamonds_, ArcadeMarkets markets_, uint256 operatorKey_, address admin_) {
        diamonds = diamonds_;
        markets = markets_;
        operatorKey = operatorKey_;
        operator = vm.addr(operatorKey_);
        admin = admin_;
        for (uint256 i = 0; i < ACTORS; ++i) {
            actors[i] = vm.addr(ACTOR_KEYS + i);
        }
    }

    function marketCount() external view returns (uint256) {
        return opened.length;
    }

    function marketAt(uint256 i) external view returns (bytes32) {
        return opened[i].market;
    }

    function placedCount() external view returns (uint256) {
        return placed.length;
    }

    function placedAt(uint256 i) external view returns (bytes32) {
        return placed[i];
    }

    // -------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------

    /// @notice Opens a market of 2 to 5 outcomes with a fee of up to 5%, taking positions for an hour.
    function open(uint256 outcomesSeed, uint256 feeSeed) external {
        if (opened.length >= 12) return;
        uint8 outcomes = uint8(2 + (outcomesSeed % 4));

        opened.push(ArcadeMarkets.Terms({
            market: keccak256(abi.encode("market", opened.length)),
            game: keccak256(abi.encode("game", opened.length)),
            outcomes: outcomes,
            closesAt: uint64(block.timestamp + 1 hours),
            feeBps: uint16(feeSeed % 501),
            maxStake: 500 ether,
            maxPerBettor: 1_000 ether,
            maxPool: 100_000 ether,
            minBettors: 2,
            minOutcomes: 2
        }));
    }

    function place(uint256 pick, uint256 who, uint256 outcomeSeed, uint256 amountSeed) external {
        if (opened.length == 0) return;
        ArcadeMarkets.Terms memory terms = opened[pick % opened.length];
        if (block.timestamp >= terms.closesAt) return;
        ArcadeMarkets.Market memory market = markets.marketOf(terms.market);
        if (market.state != ArcadeMarkets.State.None && market.state != ArcadeMarkets.State.Open) return;

        address bettor = actors[who % ACTORS];
        uint256 amount = 1 + (amountSeed % 500 ether);
        if (markets.stakedOf(terms.market, bettor) + amount > terms.maxPerBettor) return;
        if (market.pool + amount > terms.maxPool) return;

        ArcadeMarkets.Ticket memory ticket = ArcadeMarkets.Ticket({
            id: keccak256(abi.encode("ticket", placed.length)),
            market: terms.market,
            terms: markets.termsHash(terms),
            bettor: bettor,
            outcome: uint8(outcomeSeed % terms.outcomes),
            amount: amount,
            deadline: uint64(block.timestamp + 120)
        });
        _mint(bettor, amount);
        _place(terms, ticket, ACTOR_KEYS + (who % ACTORS));

        placed.push(ticket.id);
        ghostIn += amount;
    }

    /// @dev Signed by the operator and the bettor, and sent by this handler, which is neither.
    function _place(ArcadeMarkets.Terms memory terms, ArcadeMarkets.Ticket memory ticket, uint256 bettorKey) private {
        bytes32 digest = markets.ticketDigest(ticket);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(operatorKey, digest);
        bytes memory payment = Payments.sign(
            diamonds, bettorKey, ticket.bettor, address(markets), ticket.amount, ticket.deadline, digest
        );
        markets.place(terms, ticket, abi.encodePacked(r, s, v), payment);
    }

    function _mint(address to, uint256 amount) private {
        vm.prank(admin);
        diamonds.mint(to, amount);
    }

    function stray(uint256 amountSeed) external {
        uint256 amount = 1 + (amountSeed % 10 ether);
        _mint(address(this), amount);
        require(diamonds.transfer(address(markets), amount), "transfer");
        ghostStray += amount;
    }

    /**
     * @notice Settles, cancels or expires a market, moving the clock past its close as needed, or
     *         overturns one settled in its dispute window, putting its fee back first if it went.
     */
    function resolve(uint256 pick, uint256 outcomeSeed, uint256 how) external {
        if (opened.length == 0) return;
        ArcadeMarkets.Terms memory terms = opened[pick % opened.length];
        ArcadeMarkets.Market memory market = markets.marketOf(terms.market);
        uint256 way = how % 4;

        if (way == 3) {
            if (market.state != ArcadeMarkets.State.Settled || block.timestamp >= market.claimableAt) return;
            uint256 fee = market.pool - market.left;
            uint256 fees = markets.fees();
            if (fee > fees) {
                _mint(admin, fee - fees);
                vm.prank(admin);
                diamonds.approve(address(markets), fee - fees);
                vm.prank(admin);
                markets.fund(fee - fees);
                ghostIn += fee - fees;
            }
            vm.prank(admin);
            markets.overturn(terms.market);
            return;
        }

        if (market.state != ArcadeMarkets.State.Open) return;
        if (way == 0) {
            if (block.timestamp < terms.closesAt) vm.warp(terms.closesAt);
            vm.prank(operator);
            markets.settle(terms.market, uint8(outcomeSeed % terms.outcomes));
        } else if (way == 1) {
            vm.prank(operator);
            markets.cancel(terms.market);
        } else {
            uint256 at = uint256(terms.closesAt) + markets.EXPIRY();
            if (block.timestamp < at) vm.warp(at);
            markets.expire(terms.market);
        }
    }

    function claim(uint256 pick) external {
        if (placed.length == 0) return;
        bytes32 id = placed[pick % placed.length];
        uint256 owed = markets.payoutOf(id);
        if (owed == 0) return;

        (bytes32 key, address bettor,,,) = markets.positionOf(id);
        ArcadeMarkets.Market memory market = markets.marketOf(key);
        if (market.state == ArcadeMarkets.State.Settled && block.timestamp < market.claimableAt) vm.warp(market.claimableAt);
        bytes32[] memory tickets = new bytes32[](1);
        tickets[0] = id;
        // Sent by this handler, so the bettor is paid by somebody else's call.
        markets.claim(tickets);
        ghostPaid[bettor] += owed;
        ghostOut += owed;
    }

    function withdraw(uint256 amountSeed) external {
        uint256 fees = markets.fees();
        if (fees == 0) return;
        uint256 amount = 1 + (amountSeed % fees);

        vm.prank(admin);
        markets.withdrawFees(admin, amount);
        ghostOut += amount;
    }
}

/**
 * Invariants over the markets' money: whatever the sequence, the contract holds exactly what it
 * owes, its fees and whatever was sent to it by mistake; what it owes is, market by market, every
 * stake of an open market, what a settled market still has to pay its winners, and every unclaimed
 * stake of a market that refunds; its books are exactly what came in less what went out; and every
 * claim, whoever sent it, went to the position's own bettor.
 */
contract MarketsInvariantTest {
    address private constant ADMIN = address(0xAD);
    uint256 private constant OPERATOR_KEY = 0x0BE7A702;

    ArcadeDiamonds private diamonds;
    ArcadeMarkets private markets;
    MarketsHandler private handler;

    function setUp() public {
        Vm vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
        diamonds = new ArcadeDiamonds(ADMIN);
        markets = new ArcadeMarkets(diamonds, ADMIN, vm.addr(OPERATOR_KEY), 15 minutes);
        handler = new MarketsHandler(diamonds, markets, OPERATOR_KEY, ADMIN);
    }

    function targetContracts() public view returns (address[] memory targets) {
        targets = new address[](1);
        targets[0] = address(handler);
    }

    function invariant_itHoldsEveryWeiItOwesAndItsFees() public view {
        assert(diamonds.balanceOf(address(markets)) == markets.owed() + markets.fees() + handler.ghostStray());
        assert(markets.solvent());
    }

    function invariant_whatItOwesIsEachMarketsDue() public view {
        uint256 due = 0;
        for (uint256 m = 0; m < handler.marketCount(); ++m) {
            bytes32 key = handler.marketAt(m);
            ArcadeMarkets.Market memory market = markets.marketOf(key);
            if (market.state == ArcadeMarkets.State.Open) {
                due += market.pool;
            } else if (market.state == ArcadeMarkets.State.Settled) {
                due += market.left;
            } else if (market.state != ArcadeMarkets.State.None) {
                for (uint256 p = 0; p < handler.placedCount(); ++p) {
                    (bytes32 inMarket,,, uint256 amount, bool claimed) = markets.positionOf(handler.placedAt(p));
                    if (inMarket == key && !claimed) due += amount;
                }
            }
        }

        assert(due == markets.owed());
    }

    function invariant_itsBooksAreWhatCameInLessWhatLeft() public view {
        assert(markets.owed() + markets.fees() == handler.ghostIn() - handler.ghostOut());
    }

    function invariant_everyBettorHoldsWhatTheirPositionsWerePaid() public view {
        for (uint256 i = 0; i < handler.ACTORS(); ++i) {
            address bettor = handler.actors(i);
            assert(diamonds.balanceOf(bettor) == handler.ghostPaid(bettor));
        }
    }
}
