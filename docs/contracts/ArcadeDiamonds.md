# ArcadeDiamonds

## Contract Overview

| Property | Value |
| --- | --- |
| Contract name | `ArcadeDiamonds` |
| Solidity file | `contracts/baziche/ArcadeDiamonds.sol` |
| Solidity version | `^0.8.28` (solc 0.8.28, cancun) |
| Contract type | Concrete, standalone (constructor-deployed) |
| Token | name `Baziche Diamonds`, symbol `BD`, 18 decimals |
| Purpose | Diamonds, Arcade's in-game currency, as an ERC-20 that only its owner mints and burns |
| Initial supply | 0 |
| Upgradeable / Proxy | No / No |
| License | MIT |

Players buy Diamonds in packs on Arcade's shop page and pay through Shaparak or NOWPayments. The
payment happens off-chain. The token holds what the payment bought: once an order is paid, the
Arcade server sends the pack, bonus included, from its own treasury wallet to the player's wallet
with a plain ERC-20 `transfer`. The owner keeps that treasury stocked by minting into it.

The symbol carries the `BZ` prefix the Baziche contracts share (`BZLOOK` for the looks). It also
keeps clear of `DMD`, which another, unrelated token already uses.

## Inheritance

```text
ArcadeDiamonds
├── ERC20         -- balances, transfers, allowances; 18 decimals
└── Ownable2Step  -- one owner, handed on in two steps; renouncing is disabled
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

`adminBurn` needs no approval and touches no allowance, like `BridgeToken.adminBurn`. It is named
apart from ERC-20's usual `burnFrom` on purpose, since wallets and tools expect `burnFrom` to spend an
allowance. There is no `burnFrom`, and holders cannot burn their own Diamonds.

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
- No pause, no blocklist, no permit, no upgradeability.
- The contract holds no balance of its own and has no rescue function. Diamonds sent to the
  contract's own address stay there.

## Deployment

The `bazichediamonds` Ignition group, alone, so a chain that already holds the other Baziche
contracts is not given a second of each:

```bash
npx hardhat deploy --sc bazichediamonds --network nurachain --parameters ./ignition/params.json
```

```json
{ "bazichediamonds": { "owner": "0xYourOwnerWallet" } }
```

`owner` defaults to the deployer. Then, from the owner: `mint(treasury, amount)` for the address of
the server's treasury key.
