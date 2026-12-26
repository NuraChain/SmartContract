# ArcadeTips

## Contract Overview

| Property | Value |
| --- | --- |
| Contract name | `ArcadeTips` |
| Solidity file | `contracts/baziche/ArcadeTips.sol` |
| Solidity version | `^0.8.28` (solc 0.8.28, cancun) |
| Contract type | Concrete, standalone (constructor-deployed) |
| Purpose | Passes **Diamonds** (`ArcadeDiamonds`) from somebody watching a game on Arcade to a player of it, in one call, and records the gift under its giver and the id the Arcade server gave it |
| Upgradeable / Proxy | No / No |
| License | MIT |

A watcher gives Diamonds to a player of the game they watch. The Arcade server decides whether that
gift may be made (who gives, to whom, how much), writes the donation with an id of its own and asks
the giver's wallet to sign a payment of the amount to this contract, whose nonce is `nonceOf(id,
player)`. The server then sends it with `tip` and pays the network's fee; the giver needs no NURA.
The contract passes the whole amount to the player in that call and records `{ to, amount, givenAt }`
under `(giver, id)`. The server confirms the gift by asking `tipOf(giver, id)`, never by a
transaction's hash, so a transaction sent again is found all the same. Nothing stays in the contract
and no fee is taken.

## Inheritance

```text
ArcadeTips
├── AccessControlDefaultAdminRules -- one owner (DEFAULT_ADMIN_ROLE), handed on in two steps; PAUSER_ROLE
└── Pausable                       -- stops new gifts, nothing else
```

## State Variables

| Name | Type | What it holds |
| --- | --- | --- |
| `diamonds` | `IDiamonds` (immutable) | the Diamonds gifts are made in: `ArcadeDiamonds` |
| `_tips` | `mapping(address => mapping(bytes32 => Tip))` | every gift, by its giver and its id |

## Structs

| Name | Fields |
| --- | --- |
| `Tip` | `to` (the player), `givenAt` (the block's time), `amount` (in the smallest unit of a Diamond) |

## Constants

| Name | Value |
| --- | --- |
| `PAUSER_ROLE` | `keccak256("PAUSER_ROLE")` |

## Events

| Event | When |
| --- | --- |
| `Tipped(from, id, to, amount)` | a gift is recorded, just before its Diamonds move |
| the AccessControl and Pausable events | roles granted, revoked and handed on; pause and unpause |

## Errors

| Error | When |
| --- | --- |
| `ZeroAddress()` | a gift to the zero address; no Diamonds at deployment |
| `SelfTip()` | a gift to oneself |
| `ZeroAmount()` | a gift of nothing |
| `TipUsed(from, id)` | the giver has used that id before |
| `TipExpired(from, id, deadline)` | a call from the deadline it carries on |
| the token's `InvalidAuthorization(from)` | the giver did not sign exactly this gift |
| the token's `AuthorizationUsedOrCanceled(from, nonce)` | the giver cancelled the payment |
| the token's `ERC20InsufficientBalance(from, balance, needed)` | the giver's wallet does not hold the amount |
| `EnforcedPause()` | a gift while paused |
| `AccessControlUnauthorizedAccount(account, role)` | a pause or unpause by anybody but a pauser |

## Functions

### tip

`tip(address from, bytes32 id, address to, uint256 amount, uint64 deadline, bytes signature)`:
refuses the zero address, oneself, nothing, a call from its deadline on and an id the giver already
used, then records the gift, takes `amount` from `from` with the token's `receiveWithAuthorization`
and passes it to `to`. Anybody may send it: `signature` is the giver's, over the payment

```text
ReceiveWithAuthorization(from, to: this contract, value: amount, validAfter: 0,
                         validBefore: deadline, nonce: nonceOf(id, to))
```

under the token's own EIP-712 domain, so whoever sends it can change neither the player, the amount,
the id nor the deadline. A contract wallet signs through ERC-1271. A payment the token refuses
reverts the whole gift, so nothing is recorded and nothing moved.

### nonceOf

`nonceOf(bytes32 id, address to) pure returns (bytes32)`: `keccak256(abi.encode(id, to))`, the nonce
a giver signs their payment with.

### tipOf

`tipOf(address from, bytes32 id) view returns (address to, uint256 amount, uint64 givenAt)`: one gift;
a receiver of the zero address means that giver never used that id.

### pause / unpause

`PAUSER_ROLE` only. Stops new gifts and starts them again. Reading a gift is never paused.

## Access Control

| Role | Held by | May |
| --- | --- | --- |
| `DEFAULT_ADMIN_ROLE` | the owner, handed on in two steps (`beginDefaultAdminTransfer`, `acceptDefaultAdminTransfer`) | grant and revoke roles |
| `PAUSER_ROLE` | the owner, moved with the contract when it is handed on | pause and unpause |

Nobody may move a gift: there is nothing here to move.

## Token / Financial Flow

```text
giver's wallet --receiveWithAuthorization(amount)--> ArcadeTips --transfer(amount)--> player
                                                        └── records (giver, id) -> { player, amount, time }
```

The contract's balance is nothing before a call and nothing after it. No fee, no withdrawal, no
refund: a gift that cannot be made reverts and stays in the giver's wallet.

## Security Analysis

- **Somebody spending a giver's id first.** A gift is keyed by its giver as well as its id, so
  the same id signed by another wallet is recorded under that wallet and the real gift still
  goes through. The server reads the record under the giver's own wallet.
- **Somebody sending a gift in the server's place.** Whoever sees the signature may send it, and the
  gift is made exactly as signed; the server's own transaction then reverts `TipUsed`, and `tipOf`
  answers it. Sent to the token directly, the signature is refused: only the contract it names may
  use it.
- **A giver who changes their mind.** Spending the Diamonds or cancelling the payment between signing
  and the gift makes the server's `tip` fail, at the cost of its gas; it simulates first.
- **A hostile receiver.** An ERC-20 transfer runs no code of its receiver's, so a player can neither
  refuse a gift nor call back in from one.
- **A call made late.** The server gives every gift a deadline and lets go of one that has run out;
  without the deadline in the payment, one sent an hour later would make a gift the server had
  already called expired. The contract refuses it instead, so the server's word stands.
- **No server signature.** Whether a gift may be made is the server's to decide before it asks for
  the giver's signature; the contract checks only what it can (somebody, not oneself, something, an
  id once). A gift made without the server, by somebody calling the contract directly, is a gift
  nobody counts: the server reads only ids it made.
- **Diamonds sent to the contract by a plain transfer** are held and accounted to nobody. The token's
  owner can burn them and mint them again where they belong.
- **A re-org that drops a `tip`** after the server confirmed it would leave a gift told and not
  given. The server reads a gift only once it is mined; on a chain that can re-organise mined
  blocks it should read it a few blocks deep.

## Deployment Information

Deployed by the `bazichetips` Ignition group, alone, so a chain that already holds the vault and
the shop does not get a second of either:

```bash
npx hardhat deploy --sc bazichetips --network nurachain --parameters ./ignition/params.json
```

with `diamonds` (`ArcadeDiamonds`' address on the same chain, from `bazichediamonds`, which is
deployed first; it has no default and cannot be changed afterwards) and `admin` (the owner's wallet,
default the deployer). See `ignition/modules/bazichetips.ts`.
Gas measured on the in-process chain: `tip` 145k for a gift to a player who held no Diamonds, paid
by the server. Run
`npm run preflight:nurachain` first: it estimates the deployment with the rest.

## Integration Guide

1. The server writes the donation with an id (32 bytes) and a deadline, and hands the browser the
   payment to sign: `ReceiveWithAuthorization` under the token's domain, `to` this contract, `value`
   the amount, `validAfter` 0, `validBefore` the deadline and `nonce` `nonceOf(id, player)`.
2. The giver signs it, and the server simulates `tip` and sends it.
3. The server reads `tipOf(giver, id)`: a receiver that is not the zero address is a gift. It
   checks the receiver and the amount against what it wrote before it believes it.
4. A donation not made can be sent again until its deadline, or signed again under the same id: an
   id is paid once, however many payments were signed for it.

## Function Reference

| Function | Signature |
| --- | --- |
| `tip` | `tip(address from, bytes32 id, address to, uint256 amount, uint64 deadline, bytes signature)` |
| `nonceOf` | `nonceOf(bytes32 id, address to) pure returns (bytes32)` |
| `diamonds` | `diamonds() view returns (address)` |
| `tipOf` | `tipOf(address from, bytes32 id) view returns (address to, uint256 amount, uint64 givenAt)` |
| `pause` | `pause()` |
| `unpause` | `unpause()` |
