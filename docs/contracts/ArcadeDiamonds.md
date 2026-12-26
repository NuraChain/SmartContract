# ArcadeDiamonds

## Contract Overview

| Property | Value |
| --- | --- |
| Contract name | `ArcadeDiamonds` |
| Solidity file | `contracts/baziche/ArcadeDiamonds.sol` |
| Solidity version | `^0.8.28` (solc 0.8.28, cancun) |
| Contract type | Concrete, standalone (constructor-deployed) |
| Token | name `Baziche Diamonds`, symbol `BD`, 18 decimals |
| Purpose | Diamonds, Arcade's in-game currency, as an ERC-20 that only its owner mints and burns, and that a player spends by signing a payment (EIP-3009) |
| Initial supply | 0 |
| Upgradeable / Proxy | No / No |
| License | MIT |

Players buy Diamonds in packs on Arcade's shop page and pay through Shaparak or NOWPayments. The
payment happens off-chain. The token holds what the payment bought: once an order is paid, the
Arcade server sends the pack, bonus included, from its own treasury wallet to the player's wallet
with a plain ERC-20 `transfer`. The owner keeps that treasury stocked by minting into it.

Players spend them at the vault, the shop, the gifts and the markets without holding any NURA: they
sign a payment to the contract, and the Arcade server sends it and pays the network's fee (see
**Signed payments**).

The symbol keeps clear of `DMD`, which another, unrelated token already uses.

## Inheritance

```text
ArcadeDiamonds
├── ERC20         -- balances, transfers, allowances; 18 decimals
├── Ownable2Step  -- one owner, handed on in two steps; renouncing is disabled
├── EIP712        -- domain separator for signed payments ("Baziche Diamonds", "1")
└── IDiamonds     -- what the vault, the shop, the gifts and the markets ask of it
```

## Keys

Two wallets, and they should never be the same one:

| Key | Held by | May | If it leaks |
| --- | --- | --- | --- |
| **owner** | a hardware wallet or a multisig, offline | `mint`, `burn`, `adminBurn`, hand the token on | anybody can mint without limit and burn any balance: every Diamond is worthless |
| **treasury** | the Arcade server's env | what any holder may: `transfer`, `approve` | the thief takes what the treasury holds now, and nothing more |

The treasury key is hot by necessity, because the server signs a transaction for every paid order.
The owner key is not: minting happens now and then, by hand, when the treasury runs low. Keeping them
apart is what limits a server breach to the treasury's balance. Keep the treasury stocked for days of
sales, not years, and it limits that too.

The treasury also pays gas, so it needs native NURA as well as Diamonds.

## Functions

| Function | Who | Reverts |
| --- | --- | --- |
| `mint(to, amount)` | owner | `OwnableUnauthorizedAccount`, `ERC20InvalidReceiver` for the zero address |
| `burn(amount)` | owner, from its own balance | `OwnableUnauthorizedAccount`, `ERC20InsufficientBalance` |
| `adminBurn(from, amount)` | owner, from any holder, without their approval | `OwnableUnauthorizedAccount`, `ERC20InsufficientBalance`, `ERC20InvalidSender` for the zero address |
| `transferOwnership(next)` | owner | `OwnableUnauthorizedAccount` |
| `acceptOwnership()` | the pending owner | `OwnableUnauthorizedAccount` |
| `renounceOwnership()` | nobody | `RenounceDisabled` for the owner, `OwnableUnauthorizedAccount` for anybody else |
| `transfer`, `approve`, `transferFrom`, views | anybody | standard ERC-20 |
| `receiveWithAuthorization(from, to, value, validAfter, validBefore, nonce, signature)` | `to`, on `from`'s signature | `CallerNotPayee`, `AuthorizationNotYetValid`, `AuthorizationExpired`, `AuthorizationUsedOrCanceled`, `InvalidAuthorization`, `ERC20InsufficientBalance` |
| `cancelAuthorization(authorizer, nonce, signature)` | anybody, on `authorizer`'s signature | `AuthorizationUsedOrCanceled`, `InvalidAuthorization` |
| `authorizationState(authorizer, nonce)` | anybody | nothing: whether that payment was used or cancelled |
| `DOMAIN_SEPARATOR()` | anybody | nothing: the domain payments are signed under |

`adminBurn` needs no approval and touches no allowance, like `BridgeToken.adminBurn`. It is named
apart from ERC-20's usual `burnFrom` on purpose, since wallets and tools expect `burnFrom` to spend an
allowance. There is no `burnFrom`, and holders cannot burn their own Diamonds.

## Signed payments

EIP-3009's `receiveWithAuthorization`, and nothing else of it but `cancelAuthorization`:

```text
ReceiveWithAuthorization(address from, address to, uint256 value, uint256 validAfter,
                         uint256 validBefore, bytes32 nonce)
CancelAuthorization(address authorizer, bytes32 nonce)
```

Domain: `name "Baziche Diamonds"`, `version "1"`, the chain id and this contract's address.

- **Only the payee named in it can use one**, so whoever sees a signature on its way cannot take it
  out of the call it was signed for. `transferWithAuthorization`, which anybody may send, is left out
  for that reason.
- **Once, and in its time**: strictly after `validAfter` and strictly before `validBefore`. The nonce
  is kept per payer, so two payers may use the same one.
- **The signature is `bytes`**, not `v, r, s`, because a contract wallet may be the payer: its
  ERC-1271 `isValidSignature` is asked. From a plain wallet it is the usual 65 bytes.
- **`cancelAuthorization`** spends the nonce before the payment does. Anybody may send it, on the
  payer's signature.

Each of Arcade's contracts makes the nonce from everything else the payment is for, so one signature
binds the whole of it. All of them use `validAfter` 0 and their own deadline as `validBefore`:

| `to` | `value` | `nonce` |
| --- | --- | --- |
| `ArcadeVault` | the stake | `stakeDigest(player, game, amount, feeBps, commit, nonce, deadline)` |
| `ArcadeShop` | the quote's price | `quoteDigest(quote)` |
| `ArcadeTips` | the gift | `nonceOf(id, to)` |
| `ArcadeMarkets` | the ticket's amount | `ticketDigest(ticket)` |

`AuthorizationUsed(authorizer, nonce)` and `AuthorizationCanceled(authorizer, nonce)` say which.

## Amounts

18 decimals, as NURA has in the server (`WEI_PER_NURA = 10n ** 18n`). The server counts Diamonds as
whole numbers (`DIAMOND_PACKS`, `totalOf`), so on-chain amounts are those numbers times `10n ** 18n`:

| Pack | Bonus (5%, rounded down) | Sent on-chain |
| --- | --- | --- |
| 200 | 10 | `210n * 10n ** 18n` |
| 1,400 | 70 | `1470n * 10n ** 18n` |
| 6,500 | 325 | `6825n * 10n ** 18n` |

## The server's side

This is not built in this repository. The Arcade server lives in its own repository and is
described here only so both sides agree.

```ts
// env: the treasury's key, under a name of its own, never the owner's
const treasury = new ethers.Wallet(process.env.DIAMONDS_TREASURY_KEY!, provider);
const diamonds = new ethers.Contract(DIAMONDS_ADDRESS, ["function transfer(address,uint256) returns (bool)"], treasury);

// once per order the provider confirmed paid
const tx = await diamonds.transfer(order.wallet, BigInt(totalOf(order.pack)) * 10n ** 18n);
```

What the server should take care of:

- **Send each order once.** Record the transaction hash, or the nonce it was signed with, against the
  order *before* it is broadcast. On a restart, look that transaction up instead of sending again.
  The token cannot tell a retry from a second sale.
- **Credit on the receipt.** Mark the order credited once the receipt shows `status === 1`, and
  check its `Transfer` event to the player for the expected amount.
- **One sender, one nonce queue.** Orders that pay out at the same time share the treasury's nonce.
  Send through one queue, or let one worker own the treasury key.
- **Watch the treasury.** Alert when its Diamonds or its NURA for gas run low, so the owner can mint
  more before an order fails with `ERC20InsufficientBalance`.

## Security notes

- The owner key is the whole supply policy. There is no cap and no second signer inside the
  contract, so put that check in a multisig owner instead.
- Ownership moves only when the next owner accepts it, so a typo in `transferOwnership` loses
  nothing. It cannot be renounced.
- The owner can burn any holder's Diamonds, without asking. That is a deliberate power, not an
  oversight: Diamonds stolen from the treasury, or sent somewhere by mistake, can be burned where
  they sit and minted again where they belong. Everyone holding Diamonds trusts the owner with it.
  That covers what the vault, the shop and the markets hold too: burned there, it leaves them owing
  more than they have, which their `solvent()` reports.
- A signed payment is money: whoever holds the signature cannot redirect it, but the contract it names
  can take it until it expires. Arcade's payments are good for minutes, and the wallet shows the payee,
  the amount and the times.
- No pause, no blocklist, no permit, no upgradeability.
- The contract holds no balance of its own and has no rescue function. Diamonds sent to the
  contract's own address stay there.

## Deployment

The `bazichediamonds` Ignition group, alone, and before the other Baziche groups: the vault, the shop,
the gifts and the markets are each given this contract's address as their `diamonds` parameter, and
cannot be given another afterwards.

```bash
npx hardhat deploy --sc bazichediamonds --network nurachain --parameters ./ignition/params.json
```

```json
{ "bazichediamonds": { "owner": "0xYourOwnerWallet" } }
```

`owner` defaults to the deployer. Then, from the owner: `mint(treasury, amount)` for the address of
the server's treasury key.
