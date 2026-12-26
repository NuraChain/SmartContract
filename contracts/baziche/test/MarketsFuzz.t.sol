// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ArcadeDiamonds} from "../ArcadeDiamonds.sol";
import {ArcadeMarkets} from "../ArcadeMarkets.sol";
import {Payments} from "./Payments.sol";

/**
 * Property tests for ArcadeMarkets, run by `npx hardhat test solidity`.
 *
 * test/ArcadeMarkets.test.ts pins the behaviour at chosen inputs. These say the same things for
 * inputs nobody chose: whatever the stakes and the fee, and whoever sends it, the backers of the
 * outcome that happened share the pool less the fee to the wei, each paid at least its share and
 * the last the exact remainder; a market that refunds gives every stake back whole; a ticket signed
 * by anybody but the operator, or placed with a payment of anything but its amount, or one another
 * key signed, or one signed for another ticket, is refused.
 *
 * @dev Cheatcodes are reached through the hevm address directly rather than through
 *      forge-std, which this repo does not depend on. Hardhat 3 runs these natively.
 */
interface Vm {
    function addr(uint256 privateKey) external pure returns (address);
    function sign(uint256 privateKey, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
    function prank(address sender) external;
    function warp(uint256 newTimestamp) external;
    function expectRevert(bytes calldata revertData) external;
}

contract MarketsFuzzTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    address private constant ADMIN = address(0xAD);
    uint256 private constant OPERATOR_KEY = 0x0BE7A702;
    uint256 private constant BETTOR_KEY = 0xB0B;
    uint256 private constant BPS = 10_000;
    uint256 private constant CURVE_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;

    ArcadeDiamonds private diamonds;
    ArcadeMarkets private markets;
    address private operator;

    function setUp() public {
        operator = vm.addr(OPERATOR_KEY);
        diamonds = new ArcadeDiamonds(address(this));
        markets = new ArcadeMarkets(diamonds, ADMIN, operator, 0);
    }

    // -------------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------------

    function _bettor(uint256 i) private pure returns (address) {
        return vm.addr(BETTOR_KEY + i);
    }

    function _terms(bytes32 market, uint8 outcomes, uint16 feeBps) private view returns (ArcadeMarkets.Terms memory) {
        return ArcadeMarkets.Terms({
            market: market,
            game: keccak256(abi.encode("game", market)),
            outcomes: outcomes,
            closesAt: uint64(block.timestamp + 90),
            feeBps: feeBps,
            maxStake: type(uint128).max,
            maxPerBettor: type(uint128).max,
            maxPool: type(uint128).max,
            minBettors: 2,
            minOutcomes: 2
        });
    }

    function _ticket(ArcadeMarkets.Terms memory terms, uint256 who, uint8 outcome, uint256 amount)
        private
        view
        returns (ArcadeMarkets.Ticket memory)
    {
        return ArcadeMarkets.Ticket({
            id: keccak256(abi.encode("ticket", terms.market, who, outcome, amount)),
            market: terms.market,
            terms: markets.termsHash(terms),
            bettor: _bettor(who),
            outcome: outcome,
            amount: amount,
            deadline: uint64(block.timestamp + 120)
        });
    }

    function _sign(uint256 key, ArcadeMarkets.Ticket memory ticket) private view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, markets.ticketDigest(ticket));
        return abi.encodePacked(r, s, v);
    }

    /// @dev A payment of `value` for `ticket`, signed with `key`: its amount and its bettor's own key
    ///      unless a test says otherwise.
    function _pay(uint256 key, ArcadeMarkets.Ticket memory ticket, uint256 value) private view returns (bytes memory) {
        return Payments.sign(
            diamonds, key, ticket.bettor, address(markets), value, ticket.deadline, markets.ticketDigest(ticket)
        );
    }

    /// @dev Sent by this contract, which is neither the bettor nor the operator.
    function _place(ArcadeMarkets.Terms memory terms, uint256 who, uint8 outcome, uint256 amount) private returns (bytes32) {
        ArcadeMarkets.Ticket memory ticket = _ticket(terms, who, outcome, amount);
        diamonds.mint(ticket.bettor, amount);
        markets.place(terms, ticket, _sign(OPERATOR_KEY, ticket), _pay(BETTOR_KEY + who, ticket, amount));
        return ticket.id;
    }

    /// @dev Sent by this contract too: what it pays is the bettor's all the same.
    function _claim(uint256 who, bytes32 ticket) private returns (uint256 paid) {
        bytes32[] memory tickets = new bytes32[](1);
        tickets[0] = ticket;
        address bettor = _bettor(who);
        uint256 before = diamonds.balanceOf(bettor);
        markets.claim(tickets);
        paid = diamonds.balanceOf(bettor) - before;
    }

    // -------------------------------------------------------------------------------
    // Properties
    // -------------------------------------------------------------------------------

    function testFuzz_winnersShareThePoolToTheWei(uint64[6] memory stakeSeeds, uint8 winnerSeed, uint16 feeSeed, bool laterFirst) public {
        uint16 bps = uint16(uint256(feeSeed) % 501);
        ArcadeMarkets.Terms memory terms = _terms(keccak256("share"), 3, bps);
        uint256[6] memory stakes;
        bytes32[6] memory ids;
        uint256 pool = 0;
        for (uint256 i = 0; i < 6; ++i) {
            stakes[i] = 1 + (uint256(stakeSeeds[i]) % 1e24);
            ids[i] = _place(terms, i, uint8(i % 3), stakes[i]);
            pool += stakes[i];
        }

        uint8 winner = winnerSeed % 3;
        vm.warp(terms.closesAt);
        vm.prank(operator);
        markets.settle(terms.market, winner);

        uint256 fee = (pool * bps) / BPS;
        uint256 left = pool - fee;
        uint256 backing = stakes[winner] + stakes[winner + 3];
        uint256 first = laterFirst ? winner + 3 : winner;
        uint256 second = laterFirst ? winner : winner + 3;

        uint256 paidFirst = _claim(first, ids[first]);
        uint256 paidSecond = _claim(second, ids[second]);

        assert(paidFirst == (left * stakes[first]) / backing);
        assert(paidSecond >= (left * stakes[second]) / backing);
        assert(paidFirst + paidSecond == left);
        assert(markets.fees() == fee);
        assert(markets.owed() == 0);
        assert(diamonds.balanceOf(address(markets)) == fee);
    }

    function testFuzz_aMarketThatRefundsGivesEveryStakeBack(uint64[4] memory stakeSeeds, uint8 how, uint16 feeSeed) public {
        ArcadeMarkets.Terms memory terms = _terms(keccak256("refund"), 3, uint16(uint256(feeSeed) % 501));
        uint256[4] memory stakes;
        bytes32[4] memory ids;
        for (uint256 i = 0; i < 4; ++i) {
            stakes[i] = 1 + (uint256(stakeSeeds[i]) % 1e24);
            ids[i] = _place(terms, i, uint8(i % 2), stakes[i]);
        }

        uint8 way = how % 3;
        if (way == 0) {
            vm.prank(operator);
            markets.cancel(terms.market);
        } else if (way == 1) {
            vm.warp(uint256(terms.closesAt) + markets.EXPIRY());
            markets.expire(terms.market);
        } else {
            // Nobody backed outcome 2.
            vm.warp(terms.closesAt);
            vm.prank(operator);
            markets.settle(terms.market, 2);
        }

        for (uint256 i = 0; i < 4; ++i) {
            assert(_claim(i, ids[i]) == stakes[i]);
        }
        assert(markets.fees() == 0);
        assert(markets.owed() == 0);
        assert(diamonds.balanceOf(address(markets)) == 0);
    }

    function testFuzz_aTicketSignedByAnybodyButTheOperatorIsRefused(uint256 keySeed) public {
        uint256 key = 1 + (keySeed % (CURVE_ORDER - 1));
        if (key == OPERATOR_KEY) key += 1;
        ArcadeMarkets.Terms memory terms = _terms(keccak256("forged"), 2, 0);
        ArcadeMarkets.Ticket memory ticket = _ticket(terms, 0, 0, 1 ether);
        bytes memory signature = _sign(key, ticket);
        bytes memory payment = _pay(BETTOR_KEY, ticket, 1 ether);
        diamonds.mint(ticket.bettor, 1 ether);

        vm.expectRevert(abi.encodeWithSelector(ArcadeMarkets.InvalidSignature.selector, ticket.id));
        markets.place(terms, ticket, signature, payment);
    }

    function testFuzz_aPaymentSignedByAnybodyButTheBettorIsRefused(uint256 keySeed) public {
        uint256 key = 1 + (keySeed % (CURVE_ORDER - 1));
        if (key == BETTOR_KEY) key += 1;
        ArcadeMarkets.Terms memory terms = _terms(keccak256("somebody else's money"), 2, 0);
        ArcadeMarkets.Ticket memory ticket = _ticket(terms, 0, 0, 1 ether);
        bytes memory signature = _sign(OPERATOR_KEY, ticket);
        bytes memory payment = _pay(key, ticket, 1 ether);
        diamonds.mint(ticket.bettor, 1 ether);

        vm.expectRevert(abi.encodeWithSelector(ArcadeDiamonds.InvalidAuthorization.selector, ticket.bettor));
        markets.place(terms, ticket, signature, payment);

        assert(diamonds.balanceOf(ticket.bettor) == 1 ether);
        assert(markets.owed() == 0);
    }

    function testFuzz_aPaymentOfAnyAmountButTheTicketsIsRefused(uint128 amountSeed, uint128 paidSeed) public {
        uint256 amount = 1 + (uint256(amountSeed) % 1e30);
        uint256 paid = uint256(paidSeed) % 1e30;
        if (paid == amount) paid += 1;
        ArcadeMarkets.Terms memory terms = _terms(keccak256("wrong amount"), 2, 0);
        ArcadeMarkets.Ticket memory ticket = _ticket(terms, 0, 0, amount);
        bytes memory signature = _sign(OPERATOR_KEY, ticket);
        bytes memory payment = _pay(BETTOR_KEY, ticket, paid);
        diamonds.mint(ticket.bettor, amount + paid);

        vm.expectRevert(abi.encodeWithSelector(ArcadeDiamonds.InvalidAuthorization.selector, ticket.bettor));
        markets.place(terms, ticket, signature, payment);

        assert(diamonds.balanceOf(ticket.bettor) == amount + paid);
    }

    function testFuzz_aPaymentIsGoodForItsOwnTicketAlone(uint128 amountSeed, bytes32 otherId, bool otherOutcome) public {
        uint256 amount = 1 + (uint256(amountSeed) % 1e30);
        ArcadeMarkets.Terms memory terms = _terms(keccak256("another ticket"), 2, 0);
        ArcadeMarkets.Ticket memory first = _ticket(terms, 0, 0, amount);
        ArcadeMarkets.Ticket memory second = _ticket(terms, 0, otherOutcome ? 1 : 0, amount);
        if (!otherOutcome) second.id = otherId == first.id ? keccak256("other") : otherId;
        bytes memory signature = _sign(OPERATOR_KEY, second);
        bytes memory payment = _pay(BETTOR_KEY, first, amount);
        diamonds.mint(first.bettor, amount * 2);

        vm.expectRevert(abi.encodeWithSelector(ArcadeDiamonds.InvalidAuthorization.selector, first.bettor));
        markets.place(terms, second, signature, payment);

        markets.place(terms, first, _sign(OPERATOR_KEY, first), payment);
        assert(diamonds.balanceOf(first.bettor) == amount);
    }
}
