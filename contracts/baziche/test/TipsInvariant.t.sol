// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ArcadeDiamonds} from "../ArcadeDiamonds.sol";
import {ArcadeTips} from "../ArcadeTips.sol";
import {Payments} from "./Payments.sol";

interface Vm {
    function addr(uint256 privateKey) external pure returns (address);
    function prank(address sender) external;
}

/**
 * Drives the contract through random sequences of gifts on behalf of the invariant runner: between
 * a few givers and a few players, under ids that are sometimes new and sometimes already spent,
 * each signed by its giver and sent by somebody else, with the pause turned on and off between
 * them and Diamonds sent to the contract by a plain transfer.
 *
 * Every action guards its own preconditions and returns early instead of reverting, so the fuzzer
 * spends its budget on sequences that reach the contract. It mirrors what each player was given
 * and what each giver was left with, which is what the invariants compare the balances and the
 * records against.
 */
contract TipsHandler {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint256 public constant PEOPLE = 4;
    uint256 private constant GIVER_KEYS = 0x61F7000;

    ArcadeDiamonds public immutable diamonds;
    ArcadeTips public immutable tips;
    address private immutable admin;

    address[PEOPLE] public givers;
    address[PEOPLE] public players;

    mapping(address player => uint256 amount) public given;

    /// @notice What each giver bought and did not give.
    mapping(address giver => uint256 amount) public kept;

    uint256 public ghostGiven;

    /// @notice What was sent to the contract by plain transfers, which belongs to no gift.
    uint256 public ghostStray;

    uint256 public gifts;

    constructor(ArcadeDiamonds diamonds_, ArcadeTips tips_, address admin_) {
        diamonds = diamonds_;
        tips = tips_;
        admin = admin_;
        for (uint256 i = 0; i < PEOPLE; ++i) {
            givers[i] = vm.addr(GIVER_KEYS + i);
            players[i] = address(uint160(0x9A7E000 + i));
        }
    }

    function tip(uint256 who, uint256 whom, uint256 idSeed, uint256 amountSeed, uint256 extraSeed) external {
        if (tips.paused()) return;

        address giver = givers[who % PEOPLE];
        address player = players[whom % PEOPLE];
        bytes32 id = keccak256(abi.encode("gift", idSeed % 16));
        (address used,,) = tips.tipOf(giver, id);
        if (used != address(0)) return;

        uint256 amount = 1 + (amountSeed % 1_000 ether);
        uint256 extra = extraSeed % 10 ether;
        _mint(giver, amount + extra);
        kept[giver] += extra;

        bytes memory signature = Payments.sign(
            diamonds, GIVER_KEYS + (who % PEOPLE), giver, address(tips), amount, type(uint64).max, tips.nonceOf(id, player)
        );
        tips.tip(giver, id, player, amount, type(uint64).max, signature);

        given[player] += amount;
        ghostGiven += amount;
        gifts += 1;
    }

    function stray(uint256 amountSeed) external {
        uint256 amount = 1 + (amountSeed % 10 ether);
        _mint(address(this), amount);
        require(diamonds.transfer(address(tips), amount), "transfer");
        ghostStray += amount;
    }

    function setPaused(bool paused) external {
        if (paused == tips.paused()) return;

        vm.prank(admin);
        if (paused) {
            tips.pause();
        } else {
            tips.unpause();
        }
    }

    function _mint(address to, uint256 amount) private {
        vm.prank(admin);
        diamonds.mint(to, amount);
    }
}

/**
 * Invariants over the gifts: whatever the sequence, the contract holds nothing but what was sent
 * to it by mistake, every player holds exactly what was given to them, and every giver exactly what
 * they did not give.
 */
contract TipsInvariantTest {
    address private constant ADMIN = address(0xAD);

    ArcadeDiamonds private diamonds;
    ArcadeTips private tips;
    TipsHandler private handler;

    function setUp() public {
        diamonds = new ArcadeDiamonds(ADMIN);
        tips = new ArcadeTips(diamonds, ADMIN);
        handler = new TipsHandler(diamonds, tips, ADMIN);
    }

    function targetContracts() public view returns (address[] memory targets) {
        targets = new address[](1);
        targets[0] = address(handler);
    }

    function invariant_theContractKeepsNothingOfAGift() public view {
        assert(diamonds.balanceOf(address(tips)) == handler.ghostStray());
    }

    function invariant_everyPlayerHoldsWhatTheyWereGiven() public view {
        uint256 held = 0;
        for (uint256 i = 0; i < handler.PEOPLE(); ++i) {
            address player = handler.players(i);
            assert(diamonds.balanceOf(player) == handler.given(player));
            held += diamonds.balanceOf(player);
        }

        assert(held == handler.ghostGiven());
    }

    function invariant_everyGiverPaysTheirOwnGiftsAlone() public view {
        for (uint256 i = 0; i < handler.PEOPLE(); ++i) {
            address giver = handler.givers(i);
            assert(diamonds.balanceOf(giver) == handler.kept(giver));
        }
    }
}
