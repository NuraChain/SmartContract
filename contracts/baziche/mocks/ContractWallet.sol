// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";

/**
 * A counterparty for the test/Arcade*.test.ts suites, and nothing else. It is deployed by no
 * Ignition module and probed by no script.
 *
 * A smart-contract wallet: a payment of its Diamonds is good when its owner's key signed the
 * digest, as ERC-1271 has it. That is the one place a payer can be a contract. Being paid runs no
 * code of the receiver's, as an ERC-20 transfer never does, so nothing has to stand there.
 */
contract ContractWallet is IERC1271 {
    address public immutable owner;

    constructor(address owner_) {
        owner = owner_;
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        (address recovered, ECDSA.RecoverError err, ) = ECDSA.tryRecover(hash, signature);
        return err == ECDSA.RecoverError.NoError && recovered == owner ? this.isValidSignature.selector : bytes4(0);
    }
}
