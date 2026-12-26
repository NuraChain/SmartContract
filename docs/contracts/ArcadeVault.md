# ArcadeVault

## Contract Overview

| Property | Value |
| --- | --- |
| Contract name | `ArcadeVault` |
| Solidity file | `contracts/baziche/ArcadeVault.sol` |
| Solidity version | `^0.8.28` (solc 0.8.28, cancun) |
| Contract type | Concrete, standalone (constructor-deployed) |
| Purpose | Holds the **Diamonds** (`ArcadeDiamonds`) players stake on Arcade's paid tables, for as long as a game lasts: each stake comes from its player's own wallet when the game opens, and leaves only to that game's winners or back to its players |
| Upgradeable / Proxy | No / No |
| License | MIT |

Nobody keeps a balance here. Playing a game costs a player no transaction and no NURA: they sign a
payment of Diamonds for that one game, whose nonce is the hash of the `Stake` it is for, and the
Arcade server, holding `REFEREE_ROLE`, opens the game with every player's signature and later pays
it. The games are played on the Arcade server, so the referee is trusted to say who won, and the
contract bounds everything else it can do (see **Security Analysis**).

## Inheritance

```text
ArcadeVault
├── AccessControlDefaultAdminRules -- one owner (DEFAULT_ADMIN_ROLE), handed on in two steps; PAUSER_ROLE, REFEREE_ROLE
├── Pausable         -- stops new games, nothing else
├── ReentrancyGuard  -- guards every call that moves Diamonds (open, settle, refund, reclaim, withdrawFees)
└── EIP712           -- domain separator for the stakes payments are signed for ("ArcadeVault", "1")
```

| Base | Why inherited |
| --- | --- |
| `AccessControlDefaultAdminRules` | Role gating for the owner, the pauser and the referee, with one owner handed on in two steps. |
| `Pausable` | `whenNotPaused` on `open` only. |
| `ReentrancyGuard` | `nonReentrant` around `open`, `settle`, `refund`, `reclaim` and `withdrawFees`, the calls that move Diamonds. |
| `EIP712` | Binds every stake to this contract and this chain, so it cannot be replayed against another deployment or a fork. |

## Interfaces

- `IDiamonds`, the one contract it calls, fixed at deployment: `receiveWithAuthorization` takes each
  stake in `open`, on its player's signature or, for a contract wallet, when the wallet's ERC-1271
  `isValidSignature` says so; `authorizationState` and `balanceOf` say beforehand why one would fail.
- Pays out with ERC-20 transfers (`SafeERC20`), and only from `settle`, `refund`, `reclaim` and
  `withdrawFees`. A transfer runs no code of its receiver's and no receiver can refuse one.
- No `receive` and no `fallback`: it takes no NURA.

## State Variables

| Variable | Type | Visibility | Mutability | Purpose |
| --- | --- | --- | --- | --- |
| `REFEREE_ROLE` | `bytes32` | public | constant | May open, settle and refund games. The Arcade server's key. |
| `PAUSER_ROLE` | `bytes32` | public | constant | May pause and unpause. |
| `diamonds` | `IDiamonds` | public | immutable | The Diamonds games are played for: `ArcadeDiamonds`. |
| `reclaimAfter` | `uint256` | public | immutable | Seconds after `open` from which anybody may `reclaim` an unpaid game. |
| `fee` | `uint16` | public | mutable | Basis points a game opened now pays, unless its game has its own `gameFee`. |
| `gameFee` | `mapping(bytes32 => uint16)` | public | mutable | One game's own fee, keyed by `keccak256(bytes(game))`; 0 means it pays `fee`. |
| `referee` | `address` | public | mutable | The Arcade server's key, as last set by the constructor or `setReferee`. |
| `maxStake` | `uint256` | public | mutable | The most one player may stake on one game. |
| `fees` | `uint256` | public | mutable | Fees taken and not yet withdrawn. |
| `totalLocked` | `uint256` | public | mutable | Sum of every stake in play. |
| `lockedOf` | `mapping(address => uint256)` | public | mutable | A player's stakes in play. |
| `_games` | `mapping(bytes32 => Game)` | private | mutable | Every game ever opened, read through `gameOf`. |

## Structs / Enums

- `Status { None, Open, Settled, Refunded, Reclaimed }`. An id is used once, whatever became of it.
- `Seat { address player; bytes32 commit; bytes32 nonce; uint64 deadline; bytes signature }`,
  what `open` receives for each player, in seat order. `signature` is the player's over their payment.
- `Game { Status status; uint16 feeBps; uint64 openedAt; uint256 amount; bytes32 commits; address[] players }`.
  The fee is pinned when the game opens.

## Constants

| Constant | Value | Meaning |
| --- | --- | --- |
| `MIN_FEE_BPS` / `MAX_FEE_BPS` | 100 / 1,500 | The lowest and highest fee the admin can ever set (1% and 15%). |
| `MIN_SEATS` / `MAX_SEATS` | 2 / 9 | Players in one game. |
| `MIN_RECLAIM_AFTER` / `MAX_RECLAIM_AFTER` | 1 day / 30 days | Bounds on `reclaimAfter`. |
| `MAX_STAKE_LIFE` | 1 day | The longest a stake may still have to run when it is used. |

## The signed stake

```text
Stake(address player, string game, uint256 amount, uint16 feeBps, bytes32 commit,
      bytes32 nonce, uint64 deadline)
```

Domain: `name "ArcadeVault"`, `version "1"`, the chain id and this contract's address.
`game` is hashed as EIP-712 hashes any string. `commit` is
`keccak256(abi.encode(secret))` for a 32-byte secret the referee made for this seat; the
secret is revealed by `settle`, which checks it. `stakeDigest` returns the digest for any
values, for servers and tests.

A player does not sign the `Stake` itself. They sign the payment for it, under the token's own
domain (`name "Baziche Diamonds"`, `version "1"`, the chain id and the token's address), with the
stake's digest as its nonce:

```text
ReceiveWithAuthorization(address from,          // the player
                         address to,            // this vault
                         uint256 value,         // the stake's amount
                         uint256 validAfter,    // 0
                         uint256 validBefore,   // the stake's deadline
                         bytes32 nonce)         // stakeDigest(...)
```

So the one signature is good for that amount, to this vault, before that deadline, and for nothing
but that stake: another game, fee, commit or nonce is another digest. The token records the digest
as used, so the signature is good once, and `cancelAuthorization` on the token takes it back before
then.

## Events

| Event | When |
| --- | --- |
| `Opened(id, game, amount, feeBps, players, commits)` | `open` |
| `Staked(id, player, amount)` | `open`, once per seat |
| `Settled(id, winners, share, fee, secrets)` | `settle` |
| `Paid(id, player, amount)` | `settle`, once per winner |
| `Refunded(id)` / `Reclaimed(id, by)` | `refund` / `reclaim` |
| `Returned(id, player, amount)` | `refund` and `reclaim`, once per seat |
| `FeeChanged`, `MaxStakeChanged`, `FeesWithdrawn` | the admin's calls (and the constructor for the first two) |
| `GameFeeChanged(gameHash, game, previousFee, newFee)` | `setGameFee` |
| `RefereeChanged(previousReferee, newReferee)` | `setReferee`, and the constructor |

Every per-player event indexes the player, so one address's whole history is one
`eth_getLogs` per event.

## Errors

| Error | Raised by |
| --- | --- |
| `ZeroAddress`, `ZeroAmount` | constructor, `open`, the admin's calls |
| `FeeOutOfRange(feeBps)` | constructor, `setFee`, `setGameFee` |
| `BadReclaimDelay(reclaimAfter)` | constructor |
| `InsufficientFees(available, required)` | `withdrawFees` |
| `GameExists(id)` | `open` on an id used before |
| `GameNotOpen(id)` | `settle`, `refund`, `reclaim` on a game that is not open |
| `BadSeatCount(seats)` | `open` with fewer than 2 or more than 9 |
| `StakeTooHigh(amount, maxStake)`, `FeeMismatch(signed, current)` | `open` |
| `DuplicatePlayer(player)` | `open` |
| `StakeExpired(player, deadline)`, `StakeTooLong(player, deadline)` | `open` from the deadline on, or more than a day before it |
| `NonceUsed(player, nonce)` | `open` with a stake used already, or whose payment was cancelled |
| `StakeUnfunded(player, available, required)` | `open` when the player's wallet holds less than the stake |
| `InvalidSignature(player)` | `open` when the payment is not one the player signed for exactly this stake |
| `BadWinners(winners)`, `BadSecrets()` | `settle` |
| `TooEarly(id, due)` | `reclaim` before the delay |

`open` refuses a player BY NAME, so a referee that simulates the call first knows whose stake
stopped the game and can ask that player again.

## Functions

### Classification

| Function | Who | Paused? |
| --- | --- | --- |
| `open(id, game, amount, feeBps, seats)` | referee | stopped |
| `settle(id, winners, secrets)` | referee | never |
| `refund(id)` | referee | never |
| `reclaim(id)` | anybody, after `reclaimAfter` | never |
| `setFee`, `setGameFee`, `setMaxStake`, `withdrawFees`, `setReferee` | admin | never |
| `pause`, `unpause` | pauser | |

### open

Takes one game's stakes: for each seat, in order, the player must be distinct, the stake unexpired
and not good for more than `MAX_STAKE_LIFE`, its payment unused, the player's wallet holding at
least `amount`, and the signature the player's own over the payment for
`(player, game, amount, feeBps, commit, nonce, deadline)`. `feeBps` must equal `feeOf(game)` - the
game's own `gameFee`, or `fee` when it has none - and `amount` must be at most `maxStake`. Every
stake moves from its player's wallet to the vault, and the game records its players, its amount,
its fee and the hash of its seats' commits. All or nothing.

### settle

Pays one game. `winners` is a bitmask over the seats (bit i for seat i), non-empty and within
the seat count. Each secret must hash to its seat's commit, in order. The pot is
`amount × seats`, the fee `pot × feeBps / 10000` at the fee the game was opened at, and the rest
is split evenly among the winners; what the split leaves over joins the fee, so the pot is paid
to the last wei. Each winner's share is sent to their own wallet in the same call; nobody has to
withdraw anything.

### refund / reclaim

Both return every stake of an open game to its player's wallet with no fee. `refund` is the
referee's; `reclaim` is anybody's, from `openedAt + reclaimAfter`, and it moves Diamonds only to
that game's own players.

### withdrawFees

Sends fees taken, and never a stake, to the admin's choice.

## Access Control

| Role | Granted to at deploy | Can |
| --- | --- | --- |
| `DEFAULT_ADMIN_ROLE` | `admin` | the owner: set the fee (1% to 15%, shared or per game) and the ceiling, take the fees, replace the referee, grant and revoke every other role, hand the vault on |
| `PAUSER_ROLE` | `admin` | pause and unpause new games |
| `REFEREE_ROLE` | `referee` | open, settle and refund games |

**Handing the vault to a new owner** takes two transactions, so a mistyped address cannot take
it: the owner calls `beginDefaultAdminTransfer(next)`, and nothing changes until `next` calls
`acceptDefaultAdminTransfer()`. Until then the owner can take it back with
`cancelDefaultAdminTransfer()` or name somebody else. On acceptance the old owner loses
`DEFAULT_ADMIN_ROLE` and `PAUSER_ROLE` and the new one holds both. `owner()` reads who holds it.
There is only ever one owner: `grantRole(DEFAULT_ADMIN_ROLE, …)` is refused.

**Fees per game.** `setFee` sets the fee every game pays by default; `setGameFee(game, feeBps)`
gives one game - by the name players sign, e.g. `"hokm"` - its own, and `setGameFee(game, 0)`
sends it back to the default. Both take 1% to 15% and apply to games opened from then on: a game
already open keeps the fee its players signed. `feeOf(game)` reads the fee a new game of it
must carry, which is what the referee asks players to sign.

**Replacing the referee** is one call: `setReferee(next)` revokes `REFEREE_ROLE` from `referee`
and grants it to `next`. Games already open stay payable by the new referee. A referee granted
besides with `grantRole` keeps its role until `revokeRole`.

Revoking `REFEREE_ROLE` is the kill switch if the server's key leaks: no game can be opened or
paid until a new referee is granted, and every open game can be reclaimed after the delay.

## Token / Financial Flow

```text
player's wallet --open (signed)--> locked --settle--> winners' wallets
                                      |       └─> fees --withdrawFees--> the admin's choice
                                      └--refund / reclaim--> back to each player's wallet
```

At every moment the contract holds `totalLocked + fees` (plus any Diamonds sent to it by a plain
transfer), which `solvent()` reports and the invariant suite holds after every call.

## Security Analysis

| Actor | Can | Cannot |
| --- | --- | --- |
| A player | sign a stake, cancel its payment on the token, reclaim an unpaid game after the delay | move anybody else's Diamonds, take a stake back out of a game in play, make `settle` fail |
| The referee | open a game every player signed for, pay its pot to some of its players, refund it | take more from a wallet than the stake its owner signed, change a signed fee, use a stake twice or from its deadline on, pay anybody who was not at that game, settle without the secrets |
| The admin | change the fee and the ceiling for games not yet opened, pause new games, take the fees, move the roles | touch a wallet or a game in play directly |
| The Diamonds' owner | burn any balance on the token, the vault's own among them | move a stake to anybody |

What a player does trust is the referee's word about who won, because the game is played off
chain. The commits make the dice and cards of a paid game checkable afterwards: the secrets
revealed by `settle`, together with the players' signatures from `open`, give the seed
Arcade drew the game from, so a finished game can be replayed and compared.

Known and accepted:

- **The admin can grant itself `REFEREE_ROLE`.** Roles are the admin's to move; the admin belongs
  behind a multisig before the vault holds real value.
- **A player can make `open` fail** by spending their Diamonds or cancelling the payment between
  signing and the open, costing the referee the gas of a failed call; the referee simulates first
  and drops that player's stake.
- **The Diamonds' owner can burn what the vault holds**, as any other balance (`adminBurn`). The
  vault then owes more than it holds, `solvent()` says so, and the last games to be paid revert
  until the Diamonds are minted back to it. Players trust that owner with this already: it can burn
  their wallets too.
- **Diamonds sent to the vault by a plain transfer** are held and accounted to nobody. The token's
  owner can burn them and mint them again where they belong.
- **A re-org that drops an `open`** leaves the referee's record ahead of the chain; `settle` then
  reverts `GameNotOpen`, and the referee opens it again with the same stakes if they are still
  good.

## Deployment Information

Deployed by the `baziche` Ignition group, alone:

```bash
npx hardhat deploy --sc baziche --network nurachain --parameters ./ignition/params.json
```

with `diamonds` (`ArcadeDiamonds`' address on the same chain, from `bazichediamonds`, which is
deployed first; it has no default and cannot be changed afterwards) and `referee` (the Arcade
server's key), and optionally `admin`, `fee` (basis points, default 500), `maxStake` (with 18
decimals, default 1,000 Diamonds) and `reclaimAfter` (seconds, default three days).
See `ignition/modules/baziche.ts`. Gas measured on the in-process chain, all of it paid by the
server: `open` 370k, 545k and 1,029k at 2, 4 and 9 seats; `settle` with one winner 91k, 87k and
122k. The runtime code is 13,350 bytes, 11,226 under EIP-170. Run
`npm run preflight:nurachain` first: besides the deploy gas it reads the chain's block time,
prices a nine-seat game at the referee's gas price, and sends the node an `open` and a
`settle` of every table size, refusing to go on if it will not take one (a nine-seat `open`
is about 3 KB of calldata).

## Integration Guide

1. For each paid game, the server makes a 32-byte secret per seat and writes each player's `Stake`
   with that seat's commit, a fresh nonce and a short deadline (Arcade uses thirty minutes).
2. Each player signs the payment for theirs: `ReceiveWithAuthorization` under the token's domain,
   `to` this vault, `value` the amount, `validAfter` 0, `validBefore` the deadline and `nonce` the
   stake's digest. A wallet that wants to check it hashes the `Stake` itself, or asks `stakeDigest`.
3. The referee simulates `open` and sends it; a refusal names the player.
4. When the game ends the referee sends `settle` with the winners and the secrets, or `refund`
   if nobody won. The Diamonds are in the players' wallets when it is mined.
5. Anybody returns an unpaid game's stakes with `reclaim(id)` once `reclaimAfter` has passed.

## Function Reference

| Function | Signature |
| --- | --- |
| `open` | `open(bytes32 id, string game, uint256 amount, uint16 feeBps, (address,bytes32,bytes32,uint64,bytes)[] seats)` |
| `settle` | `settle(bytes32 id, uint256 winners, bytes32[] secrets)` |
| `refund` | `refund(bytes32 id)` |
| `reclaim` | `reclaim(bytes32 id)` |
| `setFee` | `setFee(uint16 newFee)` |
| `setGameFee` | `setGameFee(string game, uint16 newFee)` |
| `setReferee` | `setReferee(address newReferee)` |
| `setMaxStake` | `setMaxStake(uint256 newMaxStake)` |
| `withdrawFees` | `withdrawFees(address to, uint256 amount)` |
| `pause` / `unpause` | `pause()` / `unpause()` |
| `gameOf` | `gameOf(bytes32 id) view returns (uint8 status, uint16 feeBps, uint64 openedAt, uint256 amount, address[] players)` |
| `feeOf` | `feeOf(string game) view returns (uint16)` |
| `stakeDigest` | `stakeDigest(address player, string game, uint256 amount, uint16 feeBps, bytes32 commit, bytes32 nonce, uint64 deadline) view returns (bytes32)` |
| `solvent` | `solvent() view returns (bool)` |
| `diamonds` | `diamonds() view returns (address)` |
