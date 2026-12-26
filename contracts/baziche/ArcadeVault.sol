// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControlDefaultAdminRules} from "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

import {IDiamonds} from "./IDiamonds.sol";

/**
 * @title ArcadeVault
 * @notice Holds the Diamonds that Arcade's players stake on paid tables, for as long as a game
 *         lasts. A stake comes from its player's own wallet when the game is opened, and leaves
 *         only to that game's winners or back to its own players. Nobody keeps a balance here.
 *
 * Playing a game costs a player no transaction and no NURA: they sign a payment of Diamonds
 * (`ArcadeDiamonds.receiveWithAuthorization`) for that one game, and the Arcade server, holding
 * REFEREE_ROLE, opens the game with every player's signature. The payment's nonce is the hash of
 * the `Stake` it is for (`stakeDigest`) - the game, the amount, the fee, the referee's commitment
 * and a deadline - so one signature binds all of them. The games themselves are played on the
 * Arcade server, so the referee is trusted to say who won - and nothing more:
 *
 *   - it can lock only stakes their owners signed, each signature once, before its deadline,
 *     at exactly the amount and fee the player signed;
 *   - it can pay a locked pot only to players of that same game, after the fee the players
 *     signed, and only with the secrets that open the commitments they signed (see `settle`);
 *   - it cannot touch a wallet beyond the stake its owner signed.
 *
 * If the referee never pays a game, anybody can return every stake of it with `reclaim` once
 * `reclaimAfter` has passed since it was opened. Pausing stops new games and nothing else: games
 * in play can still be paid, refunded or reclaimed.
 *
 * @dev Deliberate omissions:
 *
 *      - No upgradeability. The rules players trust with their Diamonds cannot be rewritten under
 *        them; a new version is a new address.
 *      - No balances, deposits or withdrawals. Winnings and returned stakes go straight to their
 *        player's wallet. Diamonds sent here by a plain transfer belong to no game; the token's
 *        owner can burn them and mint them again where they belong.
 *      - No admin path to a game in play. The admin sets the fee for games not yet opened
 *        (between MIN_FEE_BPS and MAX_FEE_BPS, shared or per game), the ceiling on a stake,
 *        pauses, takes the fees, and can replace or revoke the referee - which is the kill switch
 *        if its key leaks.
 *      - One owner, handed over in two steps. The owner names the next one with
 *        `beginDefaultAdminTransfer` and nothing changes until that address calls
 *        `acceptDefaultAdminTransfer`, so a mistyped address cannot take the vault; PAUSER_ROLE
 *        goes with the handover. `cancelDefaultAdminTransfer` takes a naming back.
 *      - The one contract called is `diamonds`, fixed at deployment, whose transfers hand control
 *        to nobody. Every transfer out still comes after its game's state is written, behind
 *        nonReentrant.
 */
contract ArcadeVault is AccessControlDefaultAdminRules, Pausable, ReentrancyGuard, EIP712 {
    using SafeERC20 for IDiamonds;

    /// @notice May open, settle and refund games. Meant for the Arcade server's key alone.
    bytes32 public constant REFEREE_ROLE = keccak256("REFEREE_ROLE");

    /// @notice May pause and unpause new games.
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");

    /// @notice The lowest and the highest fee the admin can ever set: 1% and 15% of a pot.
    uint16 public constant MIN_FEE_BPS = 100;
    uint16 public constant MAX_FEE_BPS = 1_500;

    /// @notice The fewest and the most players a game can have.
    uint256 public constant MIN_SEATS = 2;
    uint256 public constant MAX_SEATS = 9;

    /// @notice The bounds on `reclaimAfter`, fixed at deploy. Shorter than a day would let a
    ///         losing player reclaim a game still being played; longer than thirty days would
    ///         leave a stake stuck behind a dead referee for longer than anybody would accept.
    uint256 public constant MIN_RECLAIM_AFTER = 1 days;
    uint256 public constant MAX_RECLAIM_AFTER = 30 days;

    /// @notice The longest a signed stake may still have to run when it is used. A player who
    ///         was asked to sign a stake good for a year would otherwise have handed out a year
    ///         of consent; Arcade asks for thirty minutes.
    uint256 public constant MAX_STAKE_LIFE = 1 days;

    uint256 private constant BPS = 10_000;

    bytes32 private constant STAKE_TYPEHASH = keccak256(
        "Stake(address player,string game,uint256 amount,uint16 feeBps,bytes32 commit,bytes32 nonce,uint64 deadline)"
    );

    /// @notice Where a game is. A game id is used once, whatever became of it.
    enum Status {
        None,
        Open,
        Settled,
        Refunded,
        Reclaimed
    }

    /**
     * @notice One player's place in a game, as `open` receives it.
     * @param player    Whose stake this is.
     * @param commit    The referee's commitment to its secret for this seat, `keccak256(abi.encode(secret))`.
     * @param nonce     Makes the signature good once.
     * @param deadline  Unix time from which the signature is no longer good.
     * @param signature The player's signature over their payment of Diamonds to this vault, whose
     *                  nonce is their `Stake`'s digest, or an ERC-1271 one.
     */
    struct Seat {
        address player;
        bytes32 commit;
        bytes32 nonce;
        uint64 deadline;
        bytes signature;
    }

    struct Game {
        Status status;
        uint16 feeBps;
        uint64 openedAt;
        uint256 amount;
        bytes32 commits;
        address[] players;
    }

    /// @notice The Diamonds games are played for: `ArcadeDiamonds`.
    IDiamonds public immutable diamonds;

    /// @notice How long after `open` anybody may return a game's stakes with `reclaim`.
    uint256 public immutable reclaimAfter;

    /// @notice The fee a game opened now pays, in basis points of its pot, unless its game has
    ///         its own in `gameFee`. `feeOf` gives the one that applies.
    uint16 public fee;

    /// @notice The Arcade server's key, as last set by the constructor or `setReferee`.
    address public referee;

    /// @notice The most one player may stake on one game.
    uint256 public maxStake;

    /// @notice Fees taken and not yet withdrawn, including the remainder a split leaves.
    uint256 public fees;

    /// @notice The sum of every stake locked in a game.
    uint256 public totalLocked;

    /// @notice What each player has locked in games.
    mapping(address player => uint256 amount) public lockedOf;

    /// @notice One game's own fee, keyed by `keccak256(bytes(game))`; 0 means it pays `fee`.
    mapping(bytes32 gameHash => uint16 feeBps) public gameFee;

    mapping(bytes32 id => Game) private _games;

    event Opened(bytes32 indexed id, string game, uint256 amount, uint16 feeBps, address[] players, bytes32[] commits);
    event Staked(bytes32 indexed id, address indexed player, uint256 amount);
    event Settled(bytes32 indexed id, uint256 winners, uint256 share, uint256 fee, bytes32[] secrets);
    event Paid(bytes32 indexed id, address indexed player, uint256 amount);
    event Refunded(bytes32 indexed id);
    event Reclaimed(bytes32 indexed id, address indexed by);
    event Returned(bytes32 indexed id, address indexed player, uint256 amount);
    event FeeChanged(uint16 previousFee, uint16 newFee);
    event GameFeeChanged(bytes32 indexed gameHash, string game, uint16 previousFee, uint16 newFee);
    event RefereeChanged(address indexed previousReferee, address indexed newReferee);
    event MaxStakeChanged(uint256 previousMaxStake, uint256 newMaxStake);
    event FeesWithdrawn(address indexed to, uint256 amount);

    error ZeroAddress();
    error ZeroAmount();
    error FeeOutOfRange(uint16 feeBps);
    error BadReclaimDelay(uint256 reclaimAfter);
    error InsufficientFees(uint256 available, uint256 required);
    error GameExists(bytes32 id);
    error GameNotOpen(bytes32 id);
    error BadSeatCount(uint256 seats);
    error StakeTooHigh(uint256 amount, uint256 maxStake);
    error FeeMismatch(uint16 signedFeeBps, uint16 currentFeeBps);
    error DuplicatePlayer(address player);
    error StakeExpired(address player, uint64 deadline);
    error StakeTooLong(address player, uint64 deadline);
    error NonceUsed(address player, bytes32 nonce);
    error InvalidSignature(address player);
    error StakeUnfunded(address player, uint256 available, uint256 required);
    error BadWinners(uint256 winners);
    error BadSecrets();
    error TooEarly(bytes32 id, uint256 due);

    /**
     * @param diamonds_     `ArcadeDiamonds`.
     * @param admin         The owner: receives DEFAULT_ADMIN_ROLE and PAUSER_ROLE. The owner's wallet, or a multisig.
     * @param referee_      The Arcade server's key. Receives REFEREE_ROLE.
     * @param fee_          The fee in basis points, from MIN_FEE_BPS to MAX_FEE_BPS. 500 is 5%.
     * @param maxStake_     The most one player may stake on one game, in wei.
     * @param reclaimAfter_ Seconds after `open` from which anybody may `reclaim`, within the bounds.
     */
    constructor(
        IDiamonds diamonds_,
        address admin,
        address referee_,
        uint16 fee_,
        uint256 maxStake_,
        uint256 reclaimAfter_
    ) AccessControlDefaultAdminRules(0, admin) EIP712("ArcadeVault", "1") {
        if (address(diamonds_) == address(0) || referee_ == address(0)) revert ZeroAddress();
        _checkFee(fee_);
        if (maxStake_ == 0) revert ZeroAmount();
        if (reclaimAfter_ < MIN_RECLAIM_AFTER || reclaimAfter_ > MAX_RECLAIM_AFTER) {
            revert BadReclaimDelay(reclaimAfter_);
        }

        diamonds = diamonds_;
        reclaimAfter = reclaimAfter_;
        fee = fee_;
        maxStake = maxStake_;
        referee = referee_;

        _grantRole(PAUSER_ROLE, admin);
        _grantRole(REFEREE_ROLE, referee_);

        emit RefereeChanged(address(0), referee_);
        emit FeeChanged(0, fee_);
        emit MaxStakeChanged(0, maxStake_);
    }

    // -------------------------------------------------------------------------------
    // Games
    // -------------------------------------------------------------------------------

    /**
     * @notice Takes one game's stakes from its players' wallets, all of them or none.
     * @param id     The game's id, used once ever.
     * @param game   The game's name as every player signed it, e.g. "ludo".
     * @param amount Each player's stake, in wei.
     * @param feeBps The fee every player signed; must be the game's current `feeOf`.
     * @param seats  Every player with their signed stake, in seat order. The order is the one
     *               `settle`'s winners bitmask and secrets follow.
     * @dev Each player is refused by name - StakeExpired, StakeTooLong, NonceUsed,
     *      InvalidSignature, StakeUnfunded - so a referee that simulates this call first knows
     *      exactly whose stake stopped the game.
     */
    function open(
        bytes32 id,
        string calldata game,
        uint256 amount,
        uint16 feeBps,
        Seat[] calldata seats
    ) external nonReentrant onlyRole(REFEREE_ROLE) whenNotPaused {
        Game storage held = _games[id];
        if (held.status != Status.None) revert GameExists(id);

        uint256 count = seats.length;
        if (count < MIN_SEATS || count > MAX_SEATS) revert BadSeatCount(count);
        if (amount == 0) revert ZeroAmount();
        if (amount > maxStake) revert StakeTooHigh(amount, maxStake);

        bytes32 gameHash = keccak256(bytes(game));
        _checkSignedFee(gameHash, feeBps);

        address[] memory players = new address[](count);
        bytes32[] memory commits = new bytes32[](count);

        for (uint256 i = 0; i < count; ++i) {
            address player = seats[i].player;
            for (uint256 j = 0; j < i; ++j) {
                if (players[j] == player) revert DuplicatePlayer(player);
            }

            _take(seats[i], gameHash, amount, feeBps);

            players[i] = player;
            commits[i] = seats[i].commit;
            emit Staked(id, player, amount);
        }

        totalLocked += amount * count;

        held.status = Status.Open;
        held.feeBps = feeBps;
        held.openedAt = uint64(block.timestamp);
        held.amount = amount;
        held.commits = keccak256(abi.encodePacked(commits));
        held.players = players;

        emit Opened(id, game, amount, feeBps, players, commits);
    }

    /**
     * @notice Pays one game: the pot less the fee, split evenly among the winners.
     * @param id      The game.
     * @param winners A bitmask over the game's seats, bit i for the player at seat i.
     * @param secrets The referee's secret for each seat, in seat order. Each must hash to the
     *                commit that seat's player signed, which is what makes the game's seed -
     *                and so its dice and cards - checkable by anybody once it is paid.
     * @dev The fee is the one the players signed. What the split leaves over goes to the fee,
     *      so the pot is always paid out to the last wei. Pays the winners' own wallets.
     */
    function settle(bytes32 id, uint256 winners, bytes32[] calldata secrets)
        external
        nonReentrant
        onlyRole(REFEREE_ROLE)
    {
        Game storage held = _games[id];
        if (held.status != Status.Open) revert GameNotOpen(id);

        uint256 count = held.players.length;
        if (winners == 0 || winners >> count != 0) revert BadWinners(winners);
        _checkSecrets(held.commits, secrets, count);

        uint256 pot = held.amount * count;
        uint256 winning = _bits(winners);
        uint256 share = (pot - (pot * held.feeBps) / BPS) / winning;
        uint256 kept = pot - share * winning;

        held.status = Status.Settled;
        totalLocked -= pot;
        fees += kept;

        emit Settled(id, winners, share, kept, secrets);
        _pay(id, held, winners, share);
    }

    /// @notice Gives every stake of one game back to its player, with no fee.
    function refund(bytes32 id) external nonReentrant onlyRole(REFEREE_ROLE) {
        _return(id, Status.Refunded);
        emit Refunded(id);
    }

    /**
     * @notice Gives every stake of a game that was never paid back to its player.
     * @dev Anybody may call it, from `reclaimAfter` after the game was opened. It moves Diamonds
     *      only to the game's own players, so who calls it does not matter.
     */
    function reclaim(bytes32 id) external nonReentrant {
        Game storage held = _games[id];
        if (held.status != Status.Open) revert GameNotOpen(id);

        uint256 due = uint256(held.openedAt) + reclaimAfter;
        if (block.timestamp < due) revert TooEarly(id, due);

        _return(id, Status.Reclaimed);
        emit Reclaimed(id, _msgSender());
    }

    // -------------------------------------------------------------------------------
    // The owner
    // -------------------------------------------------------------------------------

    /// @notice Sets the fee for games opened from now on. Games already open keep theirs.
    function setFee(uint16 newFee) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _checkFee(newFee);

        emit FeeChanged(fee, newFee);
        fee = newFee;
    }

    /**
     * @notice Gives one game its own fee for games of it opened from now on, or with 0 sends
     *         it back to the shared `fee`. Games already open keep theirs.
     * @param game The game's name exactly as players sign it, e.g. "ludo".
     */
    function setGameFee(string calldata game, uint16 newFee) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newFee != 0) _checkFee(newFee);

        bytes32 gameHash = keccak256(bytes(game));
        emit GameFeeChanged(gameHash, game, gameFee[gameHash], newFee);
        gameFee[gameHash] = newFee;
    }

    /**
     * @notice Moves REFEREE_ROLE from the current `referee` to `newReferee` in one call.
     * @dev Games already open stay payable by the new referee. Any other referee granted with
     *      `grantRole` keeps its role; `revokeRole` takes it.
     */
    function setReferee(address newReferee) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newReferee == address(0)) revert ZeroAddress();

        address previous = referee;
        referee = newReferee;
        _revokeRole(REFEREE_ROLE, previous);
        _grantRole(REFEREE_ROLE, newReferee);

        emit RefereeChanged(previous, newReferee);
    }

    /// @notice Sets the most one player may stake on one game opened from now on.
    function setMaxStake(uint256 newMaxStake) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newMaxStake == 0) revert ZeroAmount();

        emit MaxStakeChanged(maxStake, newMaxStake);
        maxStake = newMaxStake;
    }

    /// @notice Sends fees taken to `to`.
    function withdrawFees(address to, uint256 amount) external nonReentrant onlyRole(DEFAULT_ADMIN_ROLE) {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (amount > fees) revert InsufficientFees(fees, amount);

        fees -= amount;

        emit FeesWithdrawn(to, amount);
        diamonds.safeTransfer(to, amount);
    }

    /// @notice Stops new games. Nothing else stops.
    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    /// @notice Lets games start again.
    function unpause() external onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    // -------------------------------------------------------------------------------
    // Views
    // -------------------------------------------------------------------------------

    /// @notice Where a game is, what each player staked, at what fee, and who played it.
    function gameOf(bytes32 id)
        external
        view
        returns (
            Status status,
            uint16 feeBps,
            uint64 openedAt,
            uint256 amount,
            address[] memory players
        )
    {
        Game storage held = _games[id];
        return (held.status, held.feeBps, held.openedAt, held.amount, held.players);
    }

    /// @notice The fee a game of `game` opened now must carry: its own, or else the shared `fee`.
    function feeOf(string calldata game) external view returns (uint16) {
        return _feeOf(keccak256(bytes(game)));
    }

    /// @notice The nonce a player signs their payment with for one stake: its EIP-712 digest. For
    ///         servers and tests.
    function stakeDigest(
        address player,
        string calldata game,
        uint256 amount,
        uint16 feeBps,
        bytes32 commit,
        bytes32 nonce,
        uint64 deadline
    ) external view returns (bytes32) {
        return _digest(player, keccak256(bytes(game)), amount, feeBps, commit, nonce, deadline);
    }

    /// @notice Whether the vault holds at least every locked stake and the fees.
    function solvent() external view returns (bool) {
        return diamonds.balanceOf(address(this)) >= totalLocked + fees;
    }

    // -------------------------------------------------------------------------------
    // Internals
    // -------------------------------------------------------------------------------

    function _feeOf(bytes32 gameHash) private view returns (uint16) {
        uint16 own = gameFee[gameHash];
        return own == 0 ? fee : own;
    }

    function _checkSignedFee(bytes32 gameHash, uint16 feeBps) private view {
        uint16 current = _feeOf(gameHash);
        if (feeBps != current) revert FeeMismatch(feeBps, current);
    }

    function _checkFee(uint16 feeBps) private pure {
        if (feeBps < MIN_FEE_BPS || feeBps > MAX_FEE_BPS) revert FeeOutOfRange(feeBps);
    }

    function _acceptDefaultAdminTransfer() internal override {
        address previous = defaultAdmin();
        super._acceptDefaultAdminTransfer();
        _revokeRole(PAUSER_ROLE, previous);
        _grantRole(PAUSER_ROLE, defaultAdmin());
    }

    function _take(Seat calldata seat, bytes32 gameHash, uint256 amount, uint16 feeBps) private {
        address player = seat.player;
        if (player == address(0)) revert ZeroAddress();
        if (seat.deadline <= block.timestamp) revert StakeExpired(player, seat.deadline);
        if (seat.deadline > block.timestamp + MAX_STAKE_LIFE) revert StakeTooLong(player, seat.deadline);

        bytes32 digest = _digest(player, gameHash, amount, feeBps, seat.commit, seat.nonce, seat.deadline);
        if (diamonds.authorizationState(player, digest)) revert NonceUsed(player, seat.nonce);

        uint256 available = diamonds.balanceOf(player);
        if (available < amount) revert StakeUnfunded(player, available, amount);

        lockedOf[player] += amount;

        // Everything else the token could refuse it for is ruled out above, so what is left is the signature.
        try diamonds.receiveWithAuthorization(
            player, address(this), amount, 0, seat.deadline, digest, seat.signature
        ) {} catch {
            revert InvalidSignature(player);
        }
    }

    function _checkSecrets(bytes32 expected, bytes32[] calldata secrets, uint256 count) private pure {
        if (secrets.length != count) revert BadSecrets();

        bytes32[] memory commits = new bytes32[](count);
        for (uint256 i = 0; i < count; ++i) {
            commits[i] = keccak256(abi.encode(secrets[i]));
        }
        if (keccak256(abi.encodePacked(commits)) != expected) revert BadSecrets();
    }

    function _pay(bytes32 id, Game storage held, uint256 winners, uint256 share) private {
        address[] storage players = held.players;
        uint256 count = players.length;
        uint256 amount = held.amount;

        for (uint256 i = 0; i < count; ++i) {
            address player = players[i];
            lockedOf[player] -= amount;

            if ((winners >> i) & 1 == 1) {
                emit Paid(id, player, share);
                diamonds.safeTransfer(player, share);
            }
        }
    }

    function _return(bytes32 id, Status status) private {
        Game storage held = _games[id];
        if (held.status != Status.Open) revert GameNotOpen(id);

        address[] storage players = held.players;
        uint256 count = players.length;
        uint256 amount = held.amount;

        held.status = status;
        totalLocked -= amount * count;

        for (uint256 i = 0; i < count; ++i) {
            address player = players[i];
            lockedOf[player] -= amount;
            emit Returned(id, player, amount);
            diamonds.safeTransfer(player, amount);
        }
    }

    function _digest(
        address player,
        bytes32 gameHash,
        uint256 amount,
        uint16 feeBps,
        bytes32 commit,
        bytes32 nonce,
        uint64 deadline
    ) private view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(STAKE_TYPEHASH, player, gameHash, amount, feeBps, commit, nonce, deadline))
        );
    }

    function _bits(uint256 mask) private pure returns (uint256 count) {
        while (mask != 0) {
            count += mask & 1;
            mask >>= 1;
        }
    }
}
