// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/**
 * @title ArcadeDiamonds
 * @notice Diamonds, Arcade's in-game currency, as an ERC-20 on Nurachain. Nothing exists at
 *         deployment: every Diamond is minted by the owner, and destroyed only by the owner.
 *
 * Players buy Diamonds in packs on Arcade's shop page, paying through Shaparak or NOWPayments.
 * Once a payment clears, the Arcade server sends the pack, bonus included, from its own treasury
 * wallet to the buyer with a plain `transfer`. The owner keeps that treasury stocked by minting
 * into it:
 *
 *   owner     ── mint(treasury, amount) ──▶ treasury
 *   treasury  ── transfer(player, pack) ──▶ player      // the server, per paid order
 *
 * Amounts carry 18 decimals, as NURA's do in the server (`WEI_PER_NURA = 10n ** 18n`): a pack of
 * 200 Diamonds and its 10 free ones is `210n * 10n ** 18n` on-chain.
 *
 * @dev Kept to what the shop needs, on purpose:
 *
 *      - **The owner mints, and nobody else.** No minter role, no cap: the owner key is the whole
 *        supply policy, so it belongs in cold storage or a multisig, not in the server's env. The
 *        server needs only the treasury's key, and that key cannot mint.
 *      - **The owner burns, and nobody else.** `burn` destroys from the owner's own balance;
 *        `adminBurn` from any holder's, without their approval, as `BridgeToken.adminBurn` does:
 *        Diamonds sent by mistake or taken from a stolen treasury can be destroyed, and minted
 *        again where they belong. That is a deliberate owner power over every balance, and
 *        another reason the owner key stays off the server. Holders cannot burn their own.
 *      - **Ownership moves in two steps** (`transferOwnership`, then `acceptOwnership` from the
 *        next owner), and cannot be renounced: an ownerless token could never mint again, which
 *        would close the shop for good.
 *
 *      Deliberate omissions: no pause, no permit, no blocklist, no upgradeability. Holders'
 *      transfers and approvals are the standard ERC-20 ones.
 */
contract ArcadeDiamonds is ERC20, Ownable2Step {
    error RenounceDisabled();

    /**
     * @param owner_ Receives ownership: the only key that mints and burns. Cannot be the zero
     *               address. Not the treasury the server sends from; see the README.
     */
    constructor(address owner_) ERC20("Baziche Diamonds", "BD") Ownable(owner_) {}

    /// @notice Creates `amount` Diamonds in `to`'s wallet, normally the server's treasury.
    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }

    /// @notice Destroys `amount` of the owner's own Diamonds.
    function burn(uint256 amount) external onlyOwner {
        _burn(_msgSender(), amount);
    }

    /**
     * @notice Destroys `amount` of `from`'s Diamonds, without needing their approval.
     * @dev Named apart from ERC20Burnable's `burnFrom`, which spends an allowance: wallets and
     *      tools that see `burnFrom` expect that, and this does not.
     */
    function adminBurn(address from, uint256 amount) external onlyOwner {
        _burn(from, amount);
    }

    /// @notice Always reverts: a token nobody owns could never mint again.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }
}
