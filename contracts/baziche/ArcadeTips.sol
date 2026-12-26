// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControlDefaultAdminRules} from "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

import {IDiamonds} from "./IDiamonds.sol";

/**
 * @title ArcadeTips
 * @notice Passes Diamonds from somebody watching a game on Arcade to a player of it, and records
 *         the gift under the id the Arcade server gave it. The whole amount reaches the player in
 *         the call that makes it; the contract keeps nothing and takes no fee.
 *
 * The giver signs the gift as a payment of Diamonds (`ArcadeDiamonds.receiveWithAuthorization`)
 * whose nonce is `nonceOf(id, to)`, so the signature is good for this gift and this player alone.
 * Whoever sends it here - the Arcade server, which pays the network's fee - can change nothing
 * about it.
 *
 * A gift is recorded under its giver and its id, `tipOf(from, id)`. The server makes the id when
 * it prepares the gift and confirms the gift by asking about it, never by a transaction's hash, so
 * a transaction sent again is found all the same, and an id is paid once. A gift carries the
 * deadline the server gave it and is refused from then on, so one the server let lapse cannot be
 * made late, behind its back. It is keyed by the giver as well as the id, so nobody can spend a
 * giver's id first.
 *
 * @dev Deliberate omissions:
 *
 *      - No balance to speak of, so nothing to withdraw, claim or refund: a gift is forwarded in
 *        the call that makes it, or the call reverts and nothing moved. Diamonds sent here by a
 *        plain transfer belong to no gift; the token's owner can burn them and mint them again.
 *      - No signature from the server. Whom a giver may give to is the server's to decide before
 *        it hands out the gift to sign, and it reads what was recorded before it believes one; an
 *        id a giver spends on their own harms nobody but the giver.
 *      - No upgradeability. A new version is a new address; what a gift recorded stays where it
 *        is.
 *      - One owner, handed over in two steps (`beginDefaultAdminTransfer`, then
 *        `acceptDefaultAdminTransfer` from the next owner), with PAUSER_ROLE going with it. The
 *        owner may stop new gifts, and that is all the owner may do.
 */
contract ArcadeTips is AccessControlDefaultAdminRules, Pausable {
    using SafeERC20 for IDiamonds;

    /// @notice May pause and unpause new gifts.
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");

    /// @notice The Diamonds gifts are made in: `ArcadeDiamonds`.
    IDiamonds public immutable diamonds;

    struct Tip {
        address to;
        uint64 givenAt;
        uint256 amount;
    }

    mapping(address from => mapping(bytes32 id => Tip)) private _tips;

    event Tipped(address indexed from, bytes32 indexed id, address indexed to, uint256 amount);

    error ZeroAddress();
    error ZeroAmount();
    error SelfTip();
    error TipUsed(address from, bytes32 id);
    error TipExpired(address from, bytes32 id, uint64 deadline);

    /**
     * @param diamonds_ `ArcadeDiamonds`.
     * @param admin     The owner: receives DEFAULT_ADMIN_ROLE and PAUSER_ROLE. The owner's wallet, or a multisig.
     */
    constructor(IDiamonds diamonds_, address admin) AccessControlDefaultAdminRules(0, admin) {
        if (address(diamonds_) == address(0)) revert ZeroAddress();

        diamonds = diamonds_;
        _grantRole(PAUSER_ROLE, admin);
    }

    /**
     * @notice Sends `amount` of `from`'s Diamonds to `to`, recorded under `from` and `id`.
     * @param from      The giver, who signed the payment.
     * @param id        The gift's id, as the Arcade server made it. Each giver uses an id once.
     * @param to        The player who receives it.
     * @param amount    How much, as the giver signed it.
     * @param deadline  Unix time from which the gift is refused; the payment's `validBefore`.
     * @param signature The giver's signature over the payment, with `nonceOf(id, to)` as its nonce.
     * @dev Anybody may send it. Refuses by name - ZeroAddress, SelfTip, ZeroAmount, TipExpired,
     *      TipUsed, and the token's own InvalidAuthorization and ERC20InsufficientBalance - so a
     *      server that simulates the call first knows why.
     */
    function tip(address from, bytes32 id, address to, uint256 amount, uint64 deadline, bytes calldata signature)
        external
        whenNotPaused
    {
        if (to == address(0)) revert ZeroAddress();
        if (to == from) revert SelfTip();
        if (amount == 0) revert ZeroAmount();
        if (deadline <= block.timestamp) revert TipExpired(from, id, deadline);

        Tip storage record = _tips[from][id];
        if (record.to != address(0)) revert TipUsed(from, id);

        record.to = to;
        record.givenAt = uint64(block.timestamp);
        record.amount = amount;

        emit Tipped(from, id, to, amount);
        diamonds.receiveWithAuthorization(from, address(this), amount, 0, deadline, nonceOf(id, to), signature);
        diamonds.safeTransfer(to, amount);
    }

    /// @notice Stops new gifts.
    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    /// @notice Lets gifts start again.
    function unpause() external onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    /// @notice One gift: whom it went to, how much, and when. A receiver of the zero address means
    ///         that giver never used that id.
    function tipOf(address from, bytes32 id) external view returns (address to, uint256 amount, uint64 givenAt) {
        Tip storage record = _tips[from][id];
        return (record.to, record.amount, record.givenAt);
    }

    /// @notice The nonce a giver signs their payment with: what binds it to this gift and this player.
    function nonceOf(bytes32 id, address to) public pure returns (bytes32) {
        return keccak256(abi.encode(id, to));
    }

    function _acceptDefaultAdminTransfer() internal override {
        address previous = defaultAdmin();
        super._acceptDefaultAdminTransfer();
        _revokeRole(PAUSER_ROLE, previous);
        _grantRole(PAUSER_ROLE, defaultAdmin());
    }
}
