# ArcadeShop

## Contract Overview

| Property | Value |
| --- | --- |
| Contract name | `ArcadeShop` |
| Solidity file | `contracts/baziche/ArcadeShop.sol` |
| Solidity version | `^0.8.28` (solc 0.8.28, cancun) |
| Contract type | Concrete, standalone (constructor-deployed) |
| Purpose | Sells Arcade's looks for **Diamonds** (`ArcadeDiamonds`): a buyer pays from their own wallet a quote the Arcade server signed, the price becomes the owner's revenue less a share for whoever brought the buyer in, and the sale is what the server reads before it hands the look over |
| Upgradeable / Proxy | No / No |
| License | MIT |

The Arcade server prices every sale. It signs an EIP-712 `Quote` for one order, one buyer and
one price, good for a short while, with the key that holds `SELLER_ROLE`; the buyer signs a payment
of exactly that price whose nonce is the quote's hash. Anybody may send the two to `buy`: the server
does, and pays the network's fee, so the buyer needs no NURA. The contract takes the payment only as
it was signed, so a wrong one - another buyer's, another price, another order, an expired quote, an
order already sold - never leaves the buyer's wallet. The server then reads `saleOf(order)` and
delivers. It never holds the buyer's Diamonds and never takes the browser's word for a payment.

## Inheritance

```text
ArcadeShop
├── AccessControlDefaultAdminRules -- one owner (DEFAULT_ADMIN_ROLE), handed on in two steps; PAUSER_ROLE, SELLER_ROLE
├── Pausable         -- stops new sales, nothing else
├── ReentrancyGuard  -- guards the three outward transfers (refund, withdraw, claim)
└── EIP712           -- domain separator for signed quotes ("ArcadeShop", "1")
```

| Base | Why inherited |
| --- | --- |
| `AccessControlDefaultAdminRules` | Role gating for the owner, the pauser and the seller, with one owner handed on in two steps. |
| `Pausable` | `whenNotPaused` on `buy` only. |
| `ReentrancyGuard` | `nonReentrant` around `refund`, `withdraw` and `claim`, the only calls that send Diamonds. |
| `EIP712` | Binds every quote to this contract and this chain, so it cannot be replayed against another deployment or a fork. |

## Interfaces

- `ECDSA` (OpenZeppelin): a quote is good when it recovers, without malleability, to an address
  holding `SELLER_ROLE`. The seller is the server's own key, never a contract wallet.
- `IDiamonds`, the one contract it calls, fixed at deployment: `receiveWithAuthorization` takes the
  price in `buy`, on the buyer's signature or, for a contract wallet, when the wallet's ERC-1271
  `isValidSignature` says so.
- Pays out with ERC-20 transfers (`SafeERC20`), and only from `refund`, `withdraw` and `claim`. A
  transfer runs no code of its receiver's and no receiver can refuse one.
- No `receive` and no `fallback`: it takes no NURA. Diamonds come in through `buy`, and through the
  owner's `fund`.

## State Variables

| Variable | Type | Visibility | Mutability | Purpose |
| --- | --- | --- | --- | --- |
| `SELLER_ROLE` | `bytes32` | public | constant | May sign quotes. The Arcade server's key. |
| `PAUSER_ROLE` | `bytes32` | public | constant | May pause and unpause new sales. |
| `diamonds` | `IDiamonds` | public | immutable | The Diamonds looks are paid for in: `ArcadeDiamonds`. |
| `seller` | `address` | public | mutable | The seller as last set by the constructor or `setSeller`. |
| `referralBps` | `uint16` | public | mutable | Basis points of a sale credited to its buyer's inviter, for sales from now on. |
| `revenue` | `uint256` | public | mutable | The owner's: every price less its inviter's cut, less refunds and withdrawals, plus top-ups. |
| `totalEarnings` | `uint256` | public | mutable | Sum of every inviter's unclaimed credit. |
| `earnings` | `mapping(address => uint256)` | public | mutable | What each inviter can claim now. |
| `_sales` | `mapping(bytes32 => Sale)` | private | mutable | Every order ever sold, read through `saleOf`. |

## Structs

- `Quote { bytes32 order; address buyer; bytes32 item; uint256 price; address referrer; uint64 deadline }`,
  what the seller signs and `buy` receives.
- `Sale { address buyer; uint64 paidAt; bool refunded; address referrer; uint256 price; uint256 cut }`.
  A buyer of the zero address means the order was never sold; an order is sold once ever,
  refunded or not.

## Constants

| Constant | Value | Meaning |
| --- | --- | --- |
| `MAX_REFERRAL_BPS` | 3,000 | The most of a sale an inviter can ever be credited (30%). |
| `MAX_QUOTE_LIFE` | 1 day | The longest a quote may still have to run when it is used. |

## The signed quote

```text
Quote(bytes32 order, address buyer, bytes32 item, uint256 price, address referrer,
      uint64 deadline)
```

Domain: `name "ArcadeShop"`, `version "1"`, the chain id and this contract's address. `order` is
the server's id for one order, `item` the server's name for what is bought (recorded in
`Bought`), `referrer` whoever brought the buyer in or the zero address. `quoteDigest` returns the
digest for any quote, for servers and tests.

## The signed payment

The buyer signs under the token's own domain (`name "Baziche Diamonds"`, `version "1"`, the chain id
and the token's address):

```text
ReceiveWithAuthorization(address from,          // the quote's buyer
                         address to,            // this shop
                         uint256 value,         // the quote's price
                         uint256 validAfter,    // 0
                         uint256 validBefore,   // the quote's deadline
                         bytes32 nonce)         // quoteDigest(quote)
```

Its nonce is the quote's digest, so it is good for that order alone, down to the item and the
inviter. The token takes it once, only from this shop, and `cancelAuthorization` on the token takes
it back before then.

## Events

| Event | When |
| --- | --- |
| `Bought(order, buyer, item, price, referrer, cut)` | A sale; `referrer` is zero and `cut` nothing when nobody is credited. |
| `Refunded(order, buyer, price, fromEarnings)` | A sale given back in full; `fromEarnings` is the part taken back from the inviter's unclaimed credit. |
| `Claimed(referrer, amount)` | An inviter took their credit. |
| `Withdrawn(to, amount)` | The owner took revenue. |
| `Funded(from, amount)` | The owner topped revenue up. |
| `SellerChanged(previousSeller, newSeller)` | At deploy and on `setSeller`. |
| `ReferralBpsChanged(previousBps, newBps)` | At deploy and on `setReferralBps`. |

## Errors

| Error | Raised by |
| --- | --- |
| `ZeroAddress()` | no Diamonds or a zero seller at deployment, a zero `setSeller`, a quote for nobody, a zero `withdraw` receiver |
| `ZeroAmount()` | a quote priced at nothing, a withdrawal or a top-up of nothing |
| `ReferralBpsOutOfRange(bps)` | a share over `MAX_REFERRAL_BPS` |
| `OrderSold(order)` | `buy` of an order already sold, refunded or not |
| `QuoteExpired(order, deadline)` | `buy` from the quote's deadline on |
| `QuoteTooLong(order, deadline)` | `buy` of a quote still good for more than `MAX_QUOTE_LIFE` |
| `InvalidSignature(order)` | a quote not signed, without malleability, by a holder of `SELLER_ROLE` |
| `NotSold(order)` | `refund` of an order never sold |
| `AlreadyRefunded(order)` | `refund` of a sale already refunded |
| `InsufficientRevenue(available, required)` | a `refund` or `withdraw` revenue cannot cover |
| `NothingToClaim()` | `claim` by somebody with no credit |
| the token's `InvalidAuthorization(buyer)` | `buy` with a payment the buyer did not sign for exactly this quote |
| the token's `AuthorizationUsedOrCanceled(buyer, nonce)` | `buy` with a payment the buyer cancelled |
| the token's `ERC20InsufficientBalance(buyer, balance, needed)` | `buy` when the buyer's wallet does not hold the price |
| the token's `ERC20InsufficientAllowance(shop, allowance, needed)` | `fund` of more than the owner approved |

## Functions

### Classification

| Function | Who | Paused? | Sends Diamonds? |
| --- | --- | --- | --- |
| `buy` | anybody, with the buyer's signed payment | stops | no |
| `claim` | an inviter | carries on | to the caller |
| `refund` | the owner | carries on | to the sale's buyer |
| `withdraw` | the owner | carries on | to the owner's choice |
| `fund` | the owner | carries on | no |
| `setSeller`, `setReferralBps` | the owner | carries on | no |
| `pause`, `unpause` | the pauser | - | no |

### buy

Checks, in this order, so a server that simulates the call first knows why: the order has not been
sold (`OrderSold`), the quote names a buyer (`ZeroAddress`), the price is above nothing
(`ZeroAmount`), the deadline has not come (`QuoteExpired`) and is no more than a day away
(`QuoteTooLong`), and the quote recovers to a holder of `SELLER_ROLE` (`InvalidSignature`). A
referrer that is the buyer is no referrer. The inviter is credited `price * referralBps / 10000`,
the rest is revenue. Then it takes the price from the buyer with the token's
`receiveWithAuthorization`, and a payment the token refuses reverts the whole sale. Who sends it
does not matter: the money is the buyer's and so is the sale.

### refund

The owner gives one sale's whole price back to its buyer. The inviter's cut is taken back from
their unclaimed credit as far as it reaches, whichever sale earned it; whatever they already
claimed comes out of revenue, so the buyer is always paid in full. Revenue that cannot cover it
is `InsufficientRevenue` until the owner tops it up with `fund(amount)`, having approved the shop
for that many Diamonds first.

### claim / withdraw

Each sends Diamonds after its state is written and behind `nonReentrant`. `claim` pays its caller, so
an inviter sends it themselves and pays the network's fee in NURA. `withdraw` takes revenue only,
never what inviters have still to claim.

## Access Control

| Role | Granted to at deploy | Can |
| --- | --- | --- |
| `DEFAULT_ADMIN_ROLE` | `admin` | the owner: refund a sale, take and top up revenue, set the inviters' share (0 to 30%), replace the seller, grant and revoke every other role, hand the shop on |
| `PAUSER_ROLE` | `admin` | pause and unpause new sales |
| `SELLER_ROLE` | `seller` | sign quotes |

**Handing the shop to a new owner** takes two transactions, as the vault's does:
`beginDefaultAdminTransfer(next)`, then `acceptDefaultAdminTransfer()` from `next`;
`cancelDefaultAdminTransfer()` takes a naming back. On acceptance the old owner loses
`DEFAULT_ADMIN_ROLE` and `PAUSER_ROLE` and the new one holds both.

**Replacing the seller** is one call: `setSeller(next)` revokes `SELLER_ROLE` from `seller` and
grants it to `next`, and every quote the old key signed stops being good at once. A seller
granted besides with `grantRole` keeps its role until `revokeRole`. Revoking the role is the kill
switch if the server's key leaks.

## Token / Financial Flow

```text
buyer --buy (signed)--> price ─┬─> revenue ──withdraw──> the owner's choice
                               └─> earnings[inviter] ──claim──> inviter
refund: price --> buyer, out of the inviter's unclaimed credit first, then revenue
fund:   owner --> revenue
```

At every moment the contract holds `revenue + totalEarnings` (plus any Diamonds sent to it by a
plain transfer), which `solvent()` reports and the invariant suite holds after every call.

## Security Analysis

| Actor | Can | Cannot |
| --- | --- | --- |
| A buyer | sign the payment of a quote made out to them, at its price, before its deadline; cancel it on the token | pay another price, pay an order twice, pick their own inviter |
| Whoever sends a `buy` | complete a sale its buyer and the seller both signed | change anything about it, use the payment anywhere else, pay with somebody's Diamonds without their signature |
| An inviter | claim what they were credited | touch anybody else's credit or the revenue |
| The seller | sign quotes, and so give looks away at any price above nothing | move Diamonds, refund, withdraw, take revenue or credit |
| The owner | refund a sale to its buyer, take and top up revenue, set the share for future sales, move the roles, pause | take an inviter's credit except through the refund of the sale that earned it, send a refund anywhere but to the buyer, change a sale already made |
| The Diamonds' owner | burn any balance on the token, the shop's own among them | move revenue or a credit to anybody |

Known and accepted:

- **A leaked seller key gives looks away.** It can sign a quote at any price above nothing, so
  whoever holds it can buy looks for next to nothing. It cannot move a Diamond of anybody's. `setSeller` or
  `revokeRole` ends it, and every quote it signed stops being good at once.
- **The owner can grant itself `SELLER_ROLE`.** Roles are the owner's to move; the owner belongs
  behind a multisig before the shop holds real value.
- **Somebody can be their own inviter through a second account**, if the server credits the
  account that brought the second one in: up to `referralBps` back on their own purchases. The
  contract cannot tell two accounts of one person apart; the owner bounds what it is worth with
  `setReferralBps`.
- **A buyer can make the server's `buy` fail** by spending their Diamonds or cancelling the payment
  between signing and the sale, costing the server the gas of a failed call; it simulates first.
- **The Diamonds' owner can burn what the shop holds**, as any other balance (`adminBurn`). The shop
  then owes more than it holds, and `solvent()` says so, until they are minted back to it.
- **Diamonds sent to the shop by a plain transfer** are held and accounted to nobody. The token's
  owner can burn them and mint them again where they belong.
- **A re-org that drops a `buy`** after the server delivered would leave a look delivered and not
  paid for. The server reads a sale only once it is mined; on a chain that can re-organise mined
  blocks it should read it a few blocks deep.

## Deployment Information

Deployed by the `bazicheshop` Ignition group, alone, so a chain that already holds the vault
does not get a second one:

```bash
npx hardhat deploy --sc bazicheshop --network nurachain --parameters ./ignition/params.json
```

with `diamonds` (`ArcadeDiamonds`' address on the same chain, from `bazichediamonds`, which is
deployed first; it has no default and cannot be changed afterwards) and `seller` (the Arcade server's
key, its `NURA_REFEREE_KEY`), and optionally `admin` and `referralBps` (basis points of a sale,
default 1,000). See `ignition/modules/bazicheshop.ts`.
Gas measured on the in-process chain, paid by the server: `buy` 177k for the shop's first sale and
230k for the first sale with an inviter to credit; later sales cost less, since the totals are
already written. Run
`npm run preflight:nurachain` first: it sends the node a `buy` and prices one at the floor.

## Integration Guide

1. The server writes an order and signs its `Quote`: the order's id, the buyer's wallet, the
   item, the price (18 decimals), the buyer's inviter or nobody, and a deadline (Arcade uses thirty
   minutes).
2. The buyer's wallet signs the payment for it (see **The signed payment**), and the server simulates
   and sends `buy(quote, signature, payment)`.
3. The server reads `saleOf(order)`: a buyer that is not the zero address is a sale. It needs no
   transaction hash, so a closed tab loses nothing.
4. The owner refunds a sale with `refund(order)`; the server sees `refunded` and takes the look
   back.
5. An inviter claims with `claim()`; the owner takes revenue with `withdraw(to, amount)`.

## Function Reference

| Function | Signature |
| --- | --- |
| `buy` | `buy((bytes32,address,bytes32,uint256,address,uint64) quote, bytes signature, bytes payment)` |
| `claim` | `claim()` |
| `refund` | `refund(bytes32 order)` |
| `withdraw` | `withdraw(address to, uint256 amount)` |
| `fund` | `fund(uint256 amount)` |
| `setSeller` | `setSeller(address newSeller)` |
| `setReferralBps` | `setReferralBps(uint16 newBps)` |
| `pause` / `unpause` | `pause()` / `unpause()` |
| `saleOf` | `saleOf(bytes32 order) view returns (address buyer, uint64 paidAt, bool refunded, address referrer, uint256 price, uint256 cut)` |
| `quoteDigest` | `quoteDigest((bytes32,address,bytes32,uint256,address,uint64) quote) view returns (bytes32)` |
| `solvent` | `solvent() view returns (bool)` |
| `diamonds` | `diamonds() view returns (address)` |
