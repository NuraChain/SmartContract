// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/**
 * @title IDiamonds
 * @notice What the vault, the shop, the gifts and the markets ask of `ArcadeDiamonds`: an ERC-20
 *         that also takes a payment its payer signed instead of sent (EIP-3009).
 */
interface IDiamonds is IERC20 {
    /// @notice Moves `value` from `from` to the caller, which must be `to`, on `from`'s signature.
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata signature
    ) external;

    /// @notice Whether an authorization of `authorizer`'s was used or cancelled.
    function authorizationState(address authorizer, bytes32 nonce) external view returns (bool);
}
