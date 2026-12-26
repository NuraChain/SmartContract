// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ArcadeDiamonds} from "../ArcadeDiamonds.sol";
import {ArcadeShop} from "../ArcadeShop.sol";
import {Payments} from "./Payments.sol";

/**
 * Property tests for ArcadeShop, run by `npx hardhat test solidity`.
 *
 * test/ArcadeShop.test.ts pins the behaviour at chosen inputs. These say the same things for
 * inputs nobody chose: whatever the price and the inviters' share, and whoever sends it, a sale
 * takes its price from its buyer and splits it between revenue and the inviter to the wei; a
 * refund gives the whole price back and the shop still holds every wei it owes; a quote signed by
 * anybody but the seller, or paid with a payment of anything but its price, or one another key
 * signed, is refused.
 *
 * @dev Cheatcodes are reached through the hevm address directly rather than through
 *      forge-std, which this repo does not depend on. Hardhat 3 runs these natively.
 */
interface Vm {
    function addr(uint256 privateKey) external pure returns (address);
    function sign(uint256 privateKey, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
    function prank(address sender) external;
    function expectRevert(bytes calldata revertData) external;
}

contract ShopFuzzTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    address private constant ADMIN = address(0xAD);
    uint256 private constant SELLER_KEY = 0x5E11E2;
    uint256 private constant BUYER_KEY = 0xB0B;
    address private constant INVITER = address(0x1417E);
    uint256 private constant BPS = 10_000;
    uint256 private constant CURVE_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;

    ArcadeDiamonds private diamonds;
    ArcadeShop private shop;
    address private buyer;

    function setUp() public {
        diamonds = new ArcadeDiamonds(address(this));
        shop = new ArcadeShop(diamonds, ADMIN, vm.addr(SELLER_KEY), 1_000);
        buyer = vm.addr(BUYER_KEY);
    }

    // -------------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------------

    function _quote(bytes32 order, uint256 price, address referrer) private view returns (ArcadeShop.Quote memory) {
        return ArcadeShop.Quote({
            order: order,
            buyer: buyer,
            item: keccak256("item"),
            price: price,
            referrer: referrer,
            deadline: uint64(block.timestamp + 1800)
        });
    }

    function _sign(uint256 key, ArcadeShop.Quote memory quote) private view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, shop.quoteDigest(quote));
        return abi.encodePacked(r, s, v);
    }

    /// @dev A payment of `value` for `quote`, signed with `key`: its price and its buyer's own key
    ///      unless a test says otherwise.
    function _pay(uint256 key, ArcadeShop.Quote memory quote, uint256 value) private view returns (bytes memory) {
        return Payments.sign(diamonds, key, quote.buyer, address(shop), value, quote.deadline, shop.quoteDigest(quote));
    }

    /// @dev Sent by this contract, which is neither the buyer nor the seller.
    function _buy(ArcadeShop.Quote memory quote) private {
        diamonds.mint(quote.buyer, quote.price);
        shop.buy(quote, _sign(SELLER_KEY, quote), _pay(BUYER_KEY, quote, quote.price));
    }

    function _setShare(uint16 bps) private {
        vm.prank(ADMIN);
        shop.setReferralBps(bps);
    }

    // -------------------------------------------------------------------------------
    // Properties
    // -------------------------------------------------------------------------------

    function testFuzz_aSaleSplitsItsPriceToTheWei(uint128 priceSeed, uint16 shareSeed, bool invited, uint96 changeSeed) public {
        uint256 price = 1 + (uint256(priceSeed) % 1e30);
        uint16 bps = uint16(uint256(shareSeed) % 3_001);
        address referrer = invited ? INVITER : address(0);
        _setShare(bps);
        diamonds.mint(buyer, changeSeed);

        _buy(_quote(keccak256("split"), price, referrer));

        uint256 cut = invited ? (price * bps) / BPS : 0;
        assert(shop.earnings(INVITER) == cut);
        assert(shop.revenue() == price - cut);
        assert(shop.revenue() + shop.totalEarnings() == price);
        assert(diamonds.balanceOf(address(shop)) == price);
        assert(diamonds.balanceOf(buyer) == changeSeed);
    }

    function testFuzz_aRefundGivesTheWholePriceBack(uint128 priceSeed, uint16 shareSeed, bool claimedFirst) public {
        uint256 price = 1 + (uint256(priceSeed) % 1e30);
        uint16 bps = uint16(uint256(shareSeed) % 3_001);
        bytes32 order = keccak256("refund");
        _setShare(bps);
        _buy(_quote(order, price, INVITER));

        uint256 cut = (price * bps) / BPS;
        if (claimedFirst && cut != 0) {
            vm.prank(INVITER);
            shop.claim();
            assert(diamonds.balanceOf(INVITER) == cut);
            // What the inviter took out has to come back in before the buyer can be paid whole.
            diamonds.mint(ADMIN, cut);
            vm.prank(ADMIN);
            diamonds.approve(address(shop), cut);
            vm.prank(ADMIN);
            shop.fund(cut);
        }

        vm.prank(ADMIN);
        shop.refund(order);

        assert(diamonds.balanceOf(buyer) == price);
        assert(shop.earnings(INVITER) == 0);
        assert(shop.revenue() == 0);
        assert(diamonds.balanceOf(address(shop)) == shop.revenue() + shop.totalEarnings());
        (,, bool refunded,,,) = shop.saleOf(order);
        assert(refunded);
    }

    function testFuzz_aQuoteSignedByAnybodyButTheSellerIsRefused(uint256 keySeed) public {
        uint256 key = 1 + (keySeed % (CURVE_ORDER - 1));
        if (key == SELLER_KEY) key += 1;
        ArcadeShop.Quote memory quote = _quote(keccak256("forged"), 1 ether, address(0));
        bytes memory signature = _sign(key, quote);
        bytes memory payment = _pay(BUYER_KEY, quote, 1 ether);
        diamonds.mint(buyer, 1 ether);

        vm.expectRevert(abi.encodeWithSelector(ArcadeShop.InvalidSignature.selector, quote.order));
        shop.buy(quote, signature, payment);
    }

    function testFuzz_aPaymentSignedByAnybodyButTheBuyerIsRefused(uint256 keySeed) public {
        uint256 key = 1 + (keySeed % (CURVE_ORDER - 1));
        if (key == BUYER_KEY) key += 1;
        ArcadeShop.Quote memory quote = _quote(keccak256("somebody else's money"), 1 ether, address(0));
        bytes memory signature = _sign(SELLER_KEY, quote);
        bytes memory payment = _pay(key, quote, 1 ether);
        diamonds.mint(buyer, 1 ether);

        vm.expectRevert(abi.encodeWithSelector(ArcadeDiamonds.InvalidAuthorization.selector, buyer));
        shop.buy(quote, signature, payment);

        assert(diamonds.balanceOf(buyer) == 1 ether);
        assert(shop.revenue() == 0);
    }

    function testFuzz_aPaymentOfAnyAmountButThePriceIsRefused(uint128 priceSeed, uint128 paidSeed) public {
        uint256 price = 1 + (uint256(priceSeed) % 1e30);
        uint256 paid = uint256(paidSeed) % 1e30;
        if (paid == price) paid += 1;
        ArcadeShop.Quote memory quote = _quote(keccak256("wrong amount"), price, address(0));
        bytes memory signature = _sign(SELLER_KEY, quote);
        bytes memory payment = _pay(BUYER_KEY, quote, paid);
        diamonds.mint(buyer, price + paid);

        vm.expectRevert(abi.encodeWithSelector(ArcadeDiamonds.InvalidAuthorization.selector, buyer));
        shop.buy(quote, signature, payment);

        assert(diamonds.balanceOf(buyer) == price + paid);
    }

    function testFuzz_aPaymentIsGoodForItsOwnOrderAlone(bytes32 order, bytes32 other, uint128 priceSeed) public {
        if (order == other) other = keccak256(abi.encode(order));
        uint256 price = 1 + (uint256(priceSeed) % 1e30);
        ArcadeShop.Quote memory first = _quote(order, price, address(0));
        ArcadeShop.Quote memory second = _quote(other, price, address(0));
        bytes memory signature = _sign(SELLER_KEY, second);
        bytes memory payment = _pay(BUYER_KEY, first, price);
        diamonds.mint(buyer, price * 2);

        vm.expectRevert(abi.encodeWithSelector(ArcadeDiamonds.InvalidAuthorization.selector, buyer));
        shop.buy(second, signature, payment);

        shop.buy(first, _sign(SELLER_KEY, first), payment);
        assert(diamonds.balanceOf(buyer) == price);
    }
}
