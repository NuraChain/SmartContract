// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ArcadeDiamonds} from "../ArcadeDiamonds.sol";
import {ArcadeVault} from "../ArcadeVault.sol";
import {Payments} from "./Payments.sol";

interface Vm {
    function addr(uint256 privateKey) external pure returns (address);
    function prank(address sender) external;
    function warp(uint256 newTimestamp) external;
}

/**
 * Drives the vault through random sequences on behalf of the invariant runner: Diamonds bought and
 * sent on, games opened with real signatures out of the players' wallets, games paid to random
 * winners, refunded and reclaimed, the fee moved between games, fees withdrawn and Diamonds sent to
 * the vault by a plain transfer, so the bookkeeping is exercised under every path that touches it.
 *
 * Every action guards its own preconditions and returns early instead of reverting, so the
 * fuzzer spends its budget on sequences that reach the vault. It mirrors the stakes of every
 * game still open and what each wallet should hold, which is what the invariants compare the
 * vault's own totals and the token's balances against.
 */
contract VaultHandler {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint256 public constant ACTORS = 5;
    uint256 private constant BPS = 10_000;

    ArcadeDiamonds public immutable diamonds;
    ArcadeVault public immutable vault;
    address private immutable referee;
    address private immutable admin;

    uint256[ACTORS] private keys;
    address[ACTORS] public actors;

    bytes32[] private openIds;
    mapping(bytes32 id => bytes32[] secrets) private secretsOf;

    /// @notice The stakes of every game still open, as the handler counts them.
    uint256 public ghostLocked;

    /// @notice What each actor's wallet holds, as the handler counts it.
    mapping(address actor => uint256 amount) public ghostWallet;

    /// @notice What was sent to the vault by plain transfers, which belongs to no game.
    uint256 public ghostStray;

    /// @notice How many games were ever opened, which also names the next one.
    uint256 public opened;

    constructor(ArcadeDiamonds diamonds_, ArcadeVault vault_, address referee_, address admin_) {
        diamonds = diamonds_;
        vault = vault_;
        referee = referee_;
        admin = admin_;
        for (uint256 i = 0; i < ACTORS; ++i) {
            keys[i] = 0xBEEF + i;
            actors[i] = vm.addr(keys[i]);
        }
    }

    function openCount() external view returns (uint256) {
        return openIds.length;
    }

    // -------------------------------------------------------------------------------
    // Actions
    // -------------------------------------------------------------------------------

    function buyDiamonds(uint256 who, uint256 amount) external {
        address actor = actors[who % ACTORS];
        amount = 1 + (amount % 100 ether);

        vm.prank(admin);
        diamonds.mint(actor, amount);
        ghostWallet[actor] += amount;
    }

    /// @notice An actor sends Diamonds straight to the vault, which is nobody's stake.
    function stray(uint256 who, uint256 amount) external {
        address actor = actors[who % ACTORS];
        uint256 available = diamonds.balanceOf(actor);
        if (available == 0) return;
        amount = 1 + (amount % available);

        vm.prank(actor);
        require(diamonds.transfer(address(vault), amount), "transfer");
        ghostWallet[actor] -= amount;
        ghostStray += amount;
    }

    function open(uint256 seed, uint256 amountSeed) external {
        uint256 count = 2 + (seed % (ACTORS - 1));
        uint256 amount = 1 + (amountSeed % 10 ether);
        uint16 feeBps = vault.fee();
        bytes32 id = keccak256(abi.encode("game", opened));

        ArcadeVault.Seat[] memory seats = new ArcadeVault.Seat[](count);
        bytes32[] memory secrets = new bytes32[](count);
        for (uint256 j = 0; j < count; ++j) {
            uint256 who = _whoSits(seed, j);
            if (diamonds.balanceOf(actors[who]) < amount) return;

            secrets[j] = keccak256(abi.encode(id, j));
            seats[j] = _seat(who, amount, feeBps, keccak256(abi.encode(secrets[j])), keccak256(abi.encode(id, "nonce", j)));
        }

        vm.prank(referee);
        vault.open(id, "ludo", amount, feeBps, seats);

        opened += 1;
        openIds.push(id);
        secretsOf[id] = secrets;
        ghostLocked += amount * count;
        for (uint256 j = 0; j < count; ++j) {
            ghostWallet[seats[j].player] -= amount;
        }
    }

    function settle(uint256 pick, uint256 maskSeed) external {
        if (openIds.length == 0) return;
        uint256 at = pick % openIds.length;
        bytes32 id = openIds[at];
        (, uint16 feeBps, , uint256 amount, address[] memory players) = vault.gameOf(id);
        uint256 winners = 1 + (maskSeed % ((1 << players.length) - 1));

        vm.prank(referee);
        vault.settle(id, winners, secretsOf[id]);

        uint256 pot = amount * players.length;
        uint256 share = (pot - (pot * feeBps) / BPS) / _bits(winners);
        for (uint256 i = 0; i < players.length; ++i) {
            if ((winners >> i) & 1 == 1) ghostWallet[players[i]] += share;
        }
        _close(at, pot);
    }

    function refund(uint256 pick) external {
        if (openIds.length == 0) return;
        uint256 at = pick % openIds.length;
        bytes32 id = openIds[at];

        vm.prank(referee);
        vault.refund(id);
        _returned(at, id);
    }

    function reclaim(uint256 pick, uint256 who) external {
        if (openIds.length == 0) return;
        uint256 at = pick % openIds.length;
        bytes32 id = openIds[at];
        (, , uint64 openedAt, , ) = vault.gameOf(id);
        uint256 due = uint256(openedAt) + vault.reclaimAfter();
        if (block.timestamp < due) vm.warp(due);

        vm.prank(actors[who % ACTORS]);
        vault.reclaim(id);
        _returned(at, id);
    }

    function setFee(uint256 seed) external {
        vm.prank(admin);
        vault.setFee(uint16(100 + (seed % 1401)));
    }

    function withdrawFees(uint256 amount) external {
        uint256 fees = vault.fees();
        if (fees == 0) return;

        vm.prank(admin);
        vault.withdrawFees(admin, 1 + (amount % fees));
    }

    // -------------------------------------------------------------------------------
    // Internals
    // -------------------------------------------------------------------------------

    /// @dev Consecutive actors, counted round, so nobody sits at one game twice.
    function _whoSits(uint256 seed, uint256 seat) private pure returns (uint256) {
        return ((seed % ACTORS) + seat) % ACTORS;
    }

    function _seat(uint256 who, uint256 amount, uint16 feeBps, bytes32 commit, bytes32 nonce)
        private
        view
        returns (ArcadeVault.Seat memory held)
    {
        held.player = actors[who];
        held.commit = commit;
        held.nonce = nonce;
        held.deadline = uint64(block.timestamp + 1800);

        bytes32 digest = vault.stakeDigest(held.player, "ludo", amount, feeBps, commit, nonce, held.deadline);
        held.signature = Payments.sign(diamonds, keys[who], held.player, address(vault), amount, held.deadline, digest);
    }

    function _returned(uint256 at, bytes32 id) private {
        (, , , uint256 amount, address[] memory players) = vault.gameOf(id);
        for (uint256 i = 0; i < players.length; ++i) {
            ghostWallet[players[i]] += amount;
        }
        _close(at, amount * players.length);
    }

    function _close(uint256 at, uint256 pot) private {
        ghostLocked -= pot;
        openIds[at] = openIds[openIds.length - 1];
        openIds.pop();
    }

    function _bits(uint256 mask) private pure returns (uint256 count) {
        while (mask != 0) {
            count += mask & 1;
            mask >>= 1;
        }
    }
}

/**
 * Invariants over the vault's money: whatever the sequence, it holds exactly every stake in play,
 * the fees taken and whatever was sent to it by mistake; the players' stakes add up to its own
 * total; what is locked is exactly the stakes of the games still open; and every wallet holds what
 * its winnings, returned stakes and stakes leave it.
 */
contract VaultInvariantTest {
    address private constant ADMIN = address(0xAD);
    address private constant REFEREE = address(0x12EF);

    ArcadeDiamonds private diamonds;
    ArcadeVault private vault;
    VaultHandler private handler;

    function setUp() public {
        diamonds = new ArcadeDiamonds(ADMIN);
        vault = new ArcadeVault(diamonds, ADMIN, REFEREE, 500, 1_000 ether, 3 days);
        handler = new VaultHandler(diamonds, vault, REFEREE, ADMIN);
    }

    function targetContracts() public view returns (address[] memory targets) {
        targets = new address[](1);
        targets[0] = address(handler);
    }

    function invariant_theVaultHoldsEveryWeiItOwes() public view {
        assert(diamonds.balanceOf(address(vault)) == vault.totalLocked() + vault.fees() + handler.ghostStray());
        assert(vault.solvent());
    }

    function invariant_stakesAddUpToTheTotal() public view {
        uint256 locked = 0;
        for (uint256 i = 0; i < handler.ACTORS(); ++i) {
            locked += vault.lockedOf(handler.actors(i));
        }

        assert(locked == vault.totalLocked());
    }

    function invariant_lockedIsExactlyTheOpenGames() public view {
        assert(vault.totalLocked() == handler.ghostLocked());
        if (handler.openCount() == 0) assert(vault.totalLocked() == 0);
    }

    function invariant_everyWalletHoldsWhatItsGamesLeftIt() public view {
        for (uint256 i = 0; i < handler.ACTORS(); ++i) {
            address actor = handler.actors(i);
            assert(diamonds.balanceOf(actor) == handler.ghostWallet(actor));
        }
    }
}
