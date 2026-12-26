// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ArcadeDiamonds} from "../ArcadeDiamonds.sol";

interface SigningVm {
    function sign(uint256 privateKey, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
}

/// Signs a payment of Diamonds the way a player's wallet does, for the property and invariant tests beside it.
library Payments {
    SigningVm private constant vm = SigningVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @dev `key` is `from`'s own unless a test is about somebody else having signed.
    function sign(
        ArcadeDiamonds diamonds,
        uint256 key,
        address from,
        address to,
        uint256 value,
        uint256 validBefore,
        bytes32 nonce
    ) internal view returns (bytes memory) {
        bytes32 structHash = keccak256(
            abi.encode(
                diamonds.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(), from, to, value, uint256(0), validBefore, nonce
            )
        );
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(key, keccak256(abi.encodePacked(hex"1901", diamonds.DOMAIN_SEPARATOR(), structHash)));

        return abi.encodePacked(r, s, v);
    }
}
