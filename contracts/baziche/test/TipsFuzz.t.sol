// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ArcadeDiamonds} from "../ArcadeDiamonds.sol";
import {ArcadeTips} from "../ArcadeTips.sol";
import {Payments} from "./Payments.sol";

/**
 * Property tests for ArcadeTips, run by `npx hardhat test solidity`.
 *
 * test/ArcadeTips.test.ts pins the behaviour at chosen inputs. These say the same things for
 * inputs nobody chose: whatever the amount, the id and the player, and whoever sends it, a gift
 * reaches its player to the wei out of its giver's wallet and the contract keeps none of it; a
 * giver pays an id once, and the same id from another giver is that giver's own; and a payment
 * signed for one gift is good for no other id, player or amount.
 *
 * @dev Cheatcodes are reached through the hevm address directly rather than through forge-std,
 *      which this repo does not depend on. Hardhat 3 runs these natively.
 */
interface Vm {
    function addr(uint256 privateKey) external pure returns (address);
    function prank(address sender) external;
    function expectRevert(bytes calldata revertData) external;
}

contract TipsFuzzTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    address private constant ADMIN = address(0xAD);
    uint256 private constant GIVER_KEY = 0x61FE7;
    uint256 private constant OTHER_KEY = 0x07E7;
    uint64 private constant LATER = type(uint64).max;

    ArcadeDiamonds private diamonds;
    ArcadeTips private tips;
    address private giver;
    address private other;

    function setUp() public {
        diamonds = new ArcadeDiamonds(address(this));
        tips = new ArcadeTips(diamonds, ADMIN);
        giver = vm.addr(GIVER_KEY);
        other = vm.addr(OTHER_KEY);
    }

    /// A plain account the seed picks: hashed, so it is neither a precompile nor anything deployed here.
    function _player(bytes32 seed) private pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encode("player", seed)))));
    }

    /// The payment `key` signs for one gift: to this player, of this amount, under this id.
    function _sign(uint256 key, bytes32 id, address to, uint256 amount, uint64 deadline) private view returns (bytes memory) {
        return Payments.sign(diamonds, key, vm.addr(key), address(tips), amount, deadline, tips.nonceOf(id, to));
    }

    /// One gift as `key`'s owner signed it, sent by this contract.
    function _tip(uint256 key, bytes32 id, address to, uint256 amount) private {
        tips.tip(vm.addr(key), id, to, amount, LATER, _sign(key, id, to, amount, LATER));
    }

    function testFuzz_aGiftReachesItsPlayerToTheWei(bytes32 id, uint128 amountSeed, bytes32 playerSeed, address sender) public {
        address player = _player(playerSeed);
        uint256 amount = uint256(amountSeed) + 1;
        diamonds.mint(giver, amount);
        bytes memory signature = _sign(GIVER_KEY, id, player, amount, LATER);

        vm.prank(sender);
        tips.tip(giver, id, player, amount, LATER, signature);

        (address to, uint256 recorded, uint64 givenAt) = tips.tipOf(giver, id);
        assert(diamonds.balanceOf(player) == amount);
        assert(diamonds.balanceOf(giver) == 0);
        assert(diamonds.balanceOf(address(tips)) == 0);
        assert(to == player && recorded == amount && givenAt == block.timestamp);
    }

    function testFuzz_aGiverPaysAnIdOnceAndAnotherGiverTheirOwn(
        bytes32 id,
        uint128 firstSeed,
        uint128 secondSeed,
        bytes32 playerSeed
    ) public {
        address player = _player(playerSeed);
        uint256 first = uint256(firstSeed) + 1;
        uint256 second = uint256(secondSeed) + 1;

        diamonds.mint(giver, first + second);
        diamonds.mint(other, second);
        _tip(GIVER_KEY, id, player, first);

        bytes memory again = _sign(GIVER_KEY, id, player, second, LATER);
        vm.expectRevert(abi.encodeWithSelector(ArcadeTips.TipUsed.selector, giver, id));
        tips.tip(giver, id, player, second, LATER, again);

        _tip(OTHER_KEY, id, player, second);

        (, uint256 mine,) = tips.tipOf(giver, id);
        (, uint256 theirs,) = tips.tipOf(other, id);
        assert(mine == first && theirs == second);
        assert(diamonds.balanceOf(giver) == second);
        assert(diamonds.balanceOf(address(tips)) == 0);
    }

    function testFuzz_aPaymentIsGoodForItsOwnGiftAlone(bytes32 id, uint128 amountSeed, bytes32 playerSeed, uint8 whatSeed) public {
        address player = _player(playerSeed);
        uint256 amount = uint256(amountSeed) + 1;
        diamonds.mint(giver, amount * 2);
        bytes memory signature = _sign(GIVER_KEY, id, player, amount, LATER);

        // One thing about the gift is changed by whoever sends it.
        bytes32 sentId = whatSeed % 4 == 0 ? keccak256(abi.encode(id)) : id;
        address sentTo = whatSeed % 4 == 1 ? address(this) : player;
        uint256 sentAmount = whatSeed % 4 == 2 ? amount + 1 : amount;
        uint64 sentDeadline = whatSeed % 4 == 3 ? LATER - 1 : LATER;

        vm.expectRevert(abi.encodeWithSelector(ArcadeDiamonds.InvalidAuthorization.selector, giver));
        tips.tip(giver, sentId, sentTo, sentAmount, sentDeadline, signature);
        assert(diamonds.balanceOf(giver) == amount * 2);

        // The gift as it was signed is still good.
        tips.tip(giver, id, player, amount, LATER, signature);
        assert(diamonds.balanceOf(player) == amount);
    }

    function testFuzz_aCallAtOrPastItsDeadlineIsRefused(bytes32 id, uint128 amountSeed, uint32 pastSeed) public {
        uint256 amount = uint256(amountSeed) + 1;
        uint64 deadline = uint64(block.timestamp) - (uint64(pastSeed) % uint64(block.timestamp));
        diamonds.mint(giver, amount);
        bytes memory signature = _sign(GIVER_KEY, id, _player(id), amount, deadline);

        vm.expectRevert(abi.encodeWithSelector(ArcadeTips.TipExpired.selector, giver, id, deadline));
        tips.tip(giver, id, _player(id), amount, deadline, signature);

        (address to,,) = tips.tipOf(giver, id);
        assert(to == address(0));
        assert(diamonds.balanceOf(giver) == amount);
    }

    function testFuzz_nothingIsGivenToNobodyOrToOneself(bytes32 id, uint128 amountSeed) public {
        uint256 amount = uint256(amountSeed) + 1;
        diamonds.mint(giver, amount);
        bytes memory toNobody = _sign(GIVER_KEY, id, address(0), amount, LATER);
        bytes memory toOneself = _sign(GIVER_KEY, id, giver, amount, LATER);

        vm.expectRevert(abi.encodeWithSelector(ArcadeTips.ZeroAddress.selector));
        tips.tip(giver, id, address(0), amount, LATER, toNobody);

        vm.expectRevert(abi.encodeWithSelector(ArcadeTips.SelfTip.selector));
        tips.tip(giver, id, giver, amount, LATER, toOneself);

        (address to,,) = tips.tipOf(giver, id);
        assert(to == address(0));
        assert(diamonds.balanceOf(giver) == amount);
    }
}
