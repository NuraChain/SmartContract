// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

import {IDiamonds} from "./IDiamonds.sol";

/**
 * @title ArcadeDiamonds
 * @notice Diamonds, Arcade's in-game currency, as an ERC-20 on Nurachain. Nothing exists at
 *         deployment: every Diamond is minted by the owner, and destroyed only by the owner.
 *
 * Players buy Diamonds in packs on Arcade's shop page, paying through Shaparak or an app store.
 * Once a payment clears, the Arcade server sends the pack, bonus included, from its own treasury
 * wallet to the buyer with a plain `transfer`. The owner keeps that treasury stocked by minting
 * into it:
 *
 *   owner     ── mint(treasury, amount) ──▶ treasury
 *   treasury  ── transfer(player, pack) ──▶ player      // the server, per paid order
 *
 * A player spends them without holding any NURA. They sign a payment (EIP-3009,
 * `ReceiveWithAuthorization`) naming the contract it goes to, the exact amount and a deadline,
 * and the Arcade server sends it to that contract and pays the network's fee:
 *
 *   player    ── signs(to: shop, value, nonce) ──▶ server ──▶ shop ── receiveWithAuthorization ──▶ this
 *
 * Only the contract named in the signature can use it, once, and for that amount. Each of Arcade's
 * contracts derives the nonce from everything else the payment is for - the order, the player a
 * gift goes to, the game a stake is for - so one signature binds the whole payment.
 *
 * Amounts carry 18 decimals, as NURA's do: a pack of 200 Diamonds and its 10 free ones is
 * `210n * 10n ** 18n` on-chain.
 *
 * @dev Kept to what Arcade needs, on purpose:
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
 *      - **Of EIP-3009, only what is used.** `transferWithAuthorization` is left out: anybody may
 *        send one, so whoever sees it first can use it outside the call it was signed for. A
 *        signature may be a contract wallet's (ERC-1271), so it is `bytes`, not v, r and s.
 *
 *      Deliberate omissions: no pause, no permit, no blocklist, no upgradeability. Holders'
 *      transfers and approvals are the standard ERC-20 ones.
 */
contract ArcadeDiamonds is ERC20, Ownable2Step, EIP712, IDiamonds {
    bytes32 public constant RECEIVE_WITH_AUTHORIZATION_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );

    bytes32 public constant CANCEL_AUTHORIZATION_TYPEHASH =
        keccak256("CancelAuthorization(address authorizer,bytes32 nonce)");

    /// @inheritdoc IDiamonds
    mapping(address authorizer => mapping(bytes32 nonce => bool used)) public authorizationState;

    event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce);
    event AuthorizationCanceled(address indexed authorizer, bytes32 indexed nonce);

    error RenounceDisabled();
    error CallerNotPayee(address caller, address payee);
    error AuthorizationNotYetValid(uint256 validAfter);
    error AuthorizationExpired(uint256 validBefore);
    error AuthorizationUsedOrCanceled(address authorizer, bytes32 nonce);
    error InvalidAuthorization(address authorizer);

    /**
     * @param owner_ Receives ownership: the only key that mints and burns. Cannot be the zero
     *               address. Not the treasury the server sends from; see the README.
     */
    constructor(address owner_)
        ERC20("Baziche Diamonds", "BD")
        Ownable(owner_)
        EIP712("Baziche Diamonds", "1")
    {}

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

    /**
     * @notice Takes a payment its payer signed. Only the payee it names may call this.
     * @param from        Who pays, and who signed.
     * @param to          Who is paid: must be the caller.
     * @param value       Exactly how much.
     * @param validAfter  Unix time after which it may be used.
     * @param validBefore Unix time from which it may not.
     * @param nonce       Makes it good once; what the payment is for, when one of Arcade's
     *                    contracts takes it.
     * @param signature   `from`'s EIP-712 signature over all of the above, or an ERC-1271 one.
     */
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata signature
    ) external {
        if (to != _msgSender()) revert CallerNotPayee(_msgSender(), to);
        if (block.timestamp <= validAfter) revert AuthorizationNotYetValid(validAfter);
        if (block.timestamp >= validBefore) revert AuthorizationExpired(validBefore);

        _useAuthorization(
            from,
            nonce,
            keccak256(
                abi.encode(RECEIVE_WITH_AUTHORIZATION_TYPEHASH, from, to, value, validAfter, validBefore, nonce)
            ),
            signature
        );

        emit AuthorizationUsed(from, nonce);
        _transfer(from, to, value);
    }

    /// @notice Makes one of `authorizer`'s signed payments unusable, on their signature.
    function cancelAuthorization(address authorizer, bytes32 nonce, bytes calldata signature) external {
        _useAuthorization(
            authorizer, nonce, keccak256(abi.encode(CANCEL_AUTHORIZATION_TYPEHASH, authorizer, nonce)), signature
        );

        emit AuthorizationCanceled(authorizer, nonce);
    }

    /// @notice The EIP-712 domain separator payments are signed under. For servers and tests.
    function DOMAIN_SEPARATOR() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @notice Always reverts: a token nobody owns could never mint again.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    function _useAuthorization(address authorizer, bytes32 nonce, bytes32 structHash, bytes calldata signature)
        private
    {
        if (authorizationState[authorizer][nonce]) revert AuthorizationUsedOrCanceled(authorizer, nonce);
        if (!SignatureChecker.isValidSignatureNowCalldata(authorizer, _hashTypedDataV4(structHash), signature)) {
            revert InvalidAuthorization(authorizer);
        }

        authorizationState[authorizer][nonce] = true;
    }
}
