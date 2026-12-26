# Nura Chain Smart Contracts

This repository contains the Solidity smart contracts and deployment modules used across the **Nura Chain** ecosystem. It brings together ERC-20 bridge tokens, wrapped NURA, Uniswap V3 infrastructure, on-chain forecasting and the Baziche gaming contracts.

The project uses **Hardhat 3**, **ethers.js** and **OpenZeppelin Contracts 5.x**. It includes deployment scripts, preflight checks, automated tests and security-focused fuzz and invariant suites.

## Contract modules

| Module | Purpose |
| --- | --- |
| Bridge tokens | ERC-20 contracts for bridged USDT, BNB, ETH and BTC |
| WNURA | Wrapped representation of the NURA native asset |
| UniV3 | Uniswap V3-style factory, pools, router, positions and oracle |
| Forecast | On-chain forecast and market-related contracts |
| Baziche | Arcade vault, shop, tips, markets and Diamonds contracts |

Deployments are separated into Hardhat Ignition modules so individual contract groups can be built and deployed independently. Review the network configuration and run the preflight checks before sending a deployment transaction.

- **Network:** [Nura Chain](https://nurachain.net)
- **Explorer:** [explorer.nurachain.net](https://explorer.nurachain.net)
- **Source organisation:** [github.com/NuraChain](https://github.com/NuraChain)

## Bridge Tokens — BridgeUSDT, BridgeBNB, BridgeETH & BridgeBTC

Four bridged (wrapped) ERC20 tokens built on OpenZeppelin Contracts 5.x, where the
deployer is the admin and can mint and burn.

| Contract     | Name        | Symbol | Decimals |
| ------------ | ----------- | ------ | -------- |
| `BridgeUSDT` | Bridge USDT | `USDT` | 18       |
| `BridgeBNB`  | Bridge BNB  | `BNB`  | 18       |
| `BridgeETH`  | Bridge ETH  | `ETH`  | 18       |
| `BridgeBTC`  | Bridge BTC  | `BTC`  | 18       |

All four inherit everything from `contracts/token/BridgeToken.sol`; the child contracts
only fix the name, symbol and decimals.

## What the tokens do

Built from OpenZeppelin `ERC20`, `ERC20Burnable`, `ERC20Pausable`, `ERC20Permit`
and `AccessControl`:

- **Mint** — `mint(to, amount)` and `mintBatch(recipients[], amounts[])`, gated on `MINTER_ROLE`.
- **Burn** — `adminBurn(from, amount)` destroys any account's balance with no allowance, gated on `BURNER_ROLE`.
- **Holder burn** — the standard `burn(amount)` and `burnFrom(owner, amount)` stay allowance-based, so holders can exit the bridge themselves.
- **Pause** — `pause()` / `unpause()` freeze all transfers, mints and burns, gated on `PAUSER_ROLE`.
- **Permit** — EIP-2612 gasless approvals.
- **Rescue** — `rescueERC20(token, to, amount)` sweeps tokens sent to the contract by mistake, gated on `DEFAULT_ADMIN_ROLE`.

### Roles

The address you pass to the constructor receives all four roles at deployment:

| Role                 | Can do                                            |
| -------------------- | ------------------------------------------------- |
| `DEFAULT_ADMIN_ROLE` | Grant/revoke every role, call `rescueERC20`       |
| `MINTER_ROLE`        | `mint`, `mintBatch`                               |
| `BURNER_ROLE`        | `adminBurn` on any account                        |
| `PAUSER_ROLE`        | `pause`, `unpause`                                |

Because roles are separable, you can keep `DEFAULT_ADMIN_ROLE` on your own wallet
and later grant `MINTER_ROLE` / `BURNER_ROLE` to the bridge relayer contract:

```solidity
token.grantRole(token.MINTER_ROLE(), bridgeRelayer);
token.revokeRole(token.MINTER_ROLE(), myOldWallet);
```

## Setup

```bash
npm install
cp .env.example .env    # then fill it in
npm run build
npm test
```

Requires Node 22+. Tested here on Node 24 / Windows.

`npm run build` is `compile`, then `node scripts/write-init-code-hash.ts`, then `compile`
again. The second pass is not superstition: the AMM in `contracts/univ3` hardcodes a hash
of its own compiled pool bytecode, so the first compile is what the hash is computed
from and the second is what picks it up. Use `npm run build` rather than
`hardhat compile` after touching anything under `contracts/univ3` — see
[The V3 swap](#the-v3-swap).

## Deploy

Contracts are grouped by folder under `contracts/`, and each folder has one Ignition
module of the same name in `ignition/modules/`. The exceptions are the `baziche*` groups, each
of which deploys one contract of `contracts/baziche`. You deploy one group at a time with `--sc`:

```bash
npx hardhat deploy --sc token    --network nurachain   # only contracts/token (bridge tokens and WNURA)
npx hardhat deploy --sc univ3    --network nurachain   # only contracts/univ3
npx hardhat deploy --sc forecast --network nurachain   # only contracts/forecast
npx hardhat deploy --sc bazichediamonds --network nurachain   # only contracts/baziche/ArcadeDiamonds.sol
npx hardhat deploy --sc baziche  --network nurachain   # only contracts/baziche/ArcadeVault.sol
npx hardhat deploy --sc bazicheshop --network nurachain   # only contracts/baziche/ArcadeShop.sol
npx hardhat deploy --sc bazichetips --network nurachain   # only contracts/baziche/ArcadeTips.sol
npx hardhat deploy --sc bazichemarkets --network nurachain   # only contracts/baziche/ArcadeMarkets.sol
```

`bazichediamonds` is deployed before the other four `baziche*` groups: each of them is given its
address as the `diamonds` parameter, which has no default and cannot be changed afterwards (see
[Deploy parameters](#deploy-parameters)).

`--sc token` deploys WNURA with the bridge tokens, and `univ3` needs its address: pass
`{ "univ3": { "wnura": "0x..." } }` in `--parameters`. The live WNURA is
`0x14Bd67b20d4CA05677B311830F85A2DFAE579eD2`. Left out, `univ3` falls back to
`0xf0a4eC07916feBa4432121Ed5969887D9b939cD0`, the WNURA from before Nurachain's relaunch in
December 2026, which holds no code on the new chain.

Or through npm:

```bash
npm run deploy:nurachain:token
npm run deploy:nurachain:univ3
npm run deploy:nurachain:forecast
npm run deploy:nurachain:bazichediamonds
npm run deploy:nurachain:baziche -- --parameters ./ignition/params.json
npm run deploy:nurachain:bazicheshop -- --parameters ./ignition/params.json
npm run deploy:nurachain:bazichetips -- --parameters ./ignition/params.json
npm run deploy:nurachain:bazichemarkets -- --parameters ./ignition/params.json

# equivalent, passing the flag through npm — note the extra --
npm run deploy:nurachain -- --sc token
```

> `npm run deploy:nurachain --sc token` (without the `--`) does **not** work. npm 11
> parses `--sc` as an abbreviation of its own `--scope` config and drops it, so the
> flag never reaches Hardhat. The `--` is what forwards it.

Adding a new group is three steps: create `contracts/<name>/`, add
`ignition/modules/<name>.ts`, then add `"<name>"` to the `DEPLOYABLE` list at the top
of `hardhat.config.ts`. `--sc` validates against that list and errors with the valid
choices if you mistype it.

`--reset` wipes the previous deployment state before redeploying. That state is kept
per deployment id (`ignition/deployments/chain-<chainId>/` by default), **not** per group,
so `--reset` also forgets the addresses of every other group deployed to that chain.
To redeploy one group from scratch, give it its own folder instead:

```bash
npx hardhat deploy --sc token --network nurachain --deployment-id token-v2
```

### Deploy parameters

The modules default the admin to the deploying account. To override that, or any other
parameter a module takes, create `ignition/params.json` (gitignored) keyed by module name:

```json
{
  "token":   { "admin": "0xYourMultisig" },
  "baziche": {
    "diamonds": "0xArcadeDiamonds",
    "admin":    "0xYourMultisig",
    "referee":  "0xTheArcadeServersKey",
    "maxStake": "1000000000000000000000n"
  },
  "bazicheshop":    { "diamonds": "0xArcadeDiamonds", "seller": "0xTheArcadeServersKey" },
  "bazichetips":    { "diamonds": "0xArcadeDiamonds" },
  "bazichemarkets": { "diamonds": "0xArcadeDiamonds", "operator": "0xTheArcadeServersKey" }
}
```

then pass it:

```bash
npx hardhat deploy --sc token --network nurachain --parameters ./ignition/params.json
```

`diamonds` is what `bazichediamonds` deployed to on the same chain. The four groups that take it
deploy nothing without it.

Amounts in this file are in **wei** (a Diamond has 18 decimals too), in Ignition's `"<digits>n"` spelling for bigints. Each
module's parameters are described at the top of its file in `ignition/modules/`.

## Deploying to Nurachain

Nurachain is the only network this repo targets. `hardhat.config.ts` defines
`nurachain` and the in-process `hardhatMainnet` used by the tests, and nothing else.

Nurachain is not in any public chain registry, so its RPC URL and chain ID have to
come from Nurachain's own docs and go in your `.env`:

```bash
NURACHAIN_RPC_URL=https://...
NURACHAIN_CHAIN_ID=...
```

The `nurachain` network is already defined in `hardhat.config.ts` and reads both.
Then:

```bash
# 1. Check the RPC, chain id, balance, and that the bytecode runs there
npm run preflight:nurachain

# 2. Deploy one group at a time
npm run deploy:nurachain:token
npm run deploy:nurachain:univ3
npm run deploy:nurachain:forecast
npm run deploy:nurachain:bazichediamonds   # first: the next four take its address as `diamonds`
npm run deploy:nurachain:baziche -- --parameters ./ignition/params.json
npm run deploy:nurachain:bazicheshop -- --parameters ./ignition/params.json
npm run deploy:nurachain:bazichetips -- --parameters ./ignition/params.json
npm run deploy:nurachain:bazichemarkets -- --parameters ./ignition/params.json
```

Run the preflight first. It estimates deployment gas against the actual node, which
executes the constructor — so if Nurachain does not support the Cancun opcodes this
build targets, it fails there instead of after you have spent gas on a reverted
deploy. It also refuses to continue if the deployer cannot cover the cost.

For Arcade's paid tables it measures what the vault will ask of the chain once it is
live: the block time over the last hundred blocks and how old the newest one is, the gas
price the Arcade referee will pay (never under 47 gwei), what one nine-seat game costs it
to lock and pay, and whether the node takes an `open` and a `settle` at two, three, four,
six and nine seats. Those are the largest requests the referee sends, a nine-seat `open`
being about 3 KB of calldata, and Nurachain's rpc once dropped request bodies over about
1.2 KB. A size the node refuses stops the preflight, because the referee could not lock or
pay a game that large there. It asks the same of the shop's `buy`, which the server sends too.

**If preflight fails on opcodes**, the fix is to drop to an older OpenZeppelin that
does not use `mcopy` (5.1.x) and set `evmVersion: "paris"` in `hardhat.config.ts`.
Ask and I'll do that downgrade.

**Fund the deployer first** with Nurachain's native gas token — the deployer is
whatever address `DEPLOYER_PRIVATE_KEY` corresponds to, and preflight prints it.

**Deploying from a seed phrase** instead of a private key: set `DEPLOYER_MNEMONIC`
(quoted, space-separated words) in `.env`. It takes precedence over
`DEPLOYER_PRIVATE_KEY`. The deployer is the account at
`m/44'/60'/0'/0/<DEPLOYER_MNEMONIC_INDEX>`, which defaults to index 0, the same address as
MetaMask's first account. Set `DEPLOYER_MNEMONIC_PASSPHRASE` only if the wallet uses a
BIP-39 passphrase. Run preflight to confirm the derived address before funding it.

### Verification

Nurachain's explorer is [explorer.nurachain.net](https://explorer.nurachain.net) — its
own software ("Nura Explorer", built on AzerothJS), not Blockscout and not an Etherscan
clone. `hardhat.config.ts` describes it under `chainDescriptors`, keyed by
`NURACHAIN_CHAIN_ID`, in the `blockscout` slot because that is the provider
hardhat-verify drives without an API key — and this explorer has no key to give. That
is also why `ETHERSCAN_API_KEY` is gone: nothing here uses it.

**Automated verification does not work yet, and that is the explorer's side, not
this repo's.** Its `/api` answers in the Etherscan shape but implements only the
`account` module; `module=contract&action=verifysourcecode` comes back
`Error! Missing or unsupported module`, so `npx hardhat verify --network nurachain`
and `deploy --verify` have nothing to talk to. Verified against the live endpoint —
recheck it if Nurachain announces verification support, at which point the config is
already pointed at the right place.

Until then, verify by hand — flatten the source and paste it into the explorer UI:

```bash
npx hardhat flatten contracts/token/BridgeUSDT.sol > flat.sol
```

## The V3 swap

`contracts/univ3` is UniswapV3, vendored verbatim — the only AMM in this repo. Provenance
and every local modification are in
[`contracts/univ3/VENDORED.md`](contracts/univ3/VENDORED.md); it is GPL-2.0 and carries its own
[`LICENSE`](contracts/univ3/LICENSE), unlike the MIT contracts elsewhere here.

`--sc univ3` deploys seven contracts:

| Contract | What it is |
| --- | --- |
| `UniswapV3Factory` | Creates one pool per (token pair, fee tier), with CREATE2 |
| `NFTDescriptor` | Library, linked into the descriptor below |
| `NonfungibleTokenPositionDescriptor` | Draws the position NFT's on-chain SVG |
| `NonfungiblePositionManager` | Liquidity positions as ERC721 tokens |
| `SwapRouter` | What wallets call: single and multi-hop swaps |
| `QuoterV2` | Quotes, by simulating a swap and reverting with the result |
| `TickLens` | Bulk tick reads, for depth charts |

It deploys neither WNURA nor Multicall3. WNURA comes from `--sc token`, and its address goes in
as the `wnura` parameter — a second wrapped-native contract would split every native pool in
half. Multicall3 is chain-wide infrastructure rather than part of V3.
Pools are not deployed here either; `createAndInitializePoolIfNecessary` makes them on
demand, the way pairs appear on the first `addLiquidity` anywhere else.

### Fee tiers

Concentrated liquidity means an LP picks a price range, so the fee is fixed per pool and
immutable. The canonical four are enabled:

| Fee | Tick spacing | For |
| --- | --- | --- |
| 0.01% | 1 | stablecoin pairs |
| 0.05% | 10 | correlated, high volume |
| 0.30% | 60 | the default for most pairs |
| 1.00% | 200 | exotic or volatile |

The factory's constructor enables 0.05/0.30/1.00; the module adds 0.01%. `enableFeeAmount`
is **one-way** — a tier can never be removed and its spacing can never be changed — so
the set enabled at launch is the set this chain lives with. Deviating from Uniswap's
pairing would fragment liquidity *and* break every V3 SDK, subgraph and aggregator that
assumes these four.

### 24576 bytes, and why the compiler settings are copied not chosen

Nurachain enforces EIP-170 exactly. Simulating a deploy against the node returns
`max code size exceeded: code size 24577 limit 24576`, and:

```
UniswapV3Factory              24535 bytes    41 spare
NFTDescriptor                 24541 bytes    35 spare
NonfungiblePositionManager    24384 bytes   192 spare
```

`metadata.bytecodeHash: "none"` alone is worth about 40 of those bytes. So the solc 0.7.6
settings in `hardhat.config.ts` — the per-file optimizer runs, the istanbul target, the
metadata flag — are copied from upstream's own configs rather than picked, and changing
any of them can make the factory undeployable. `test/univ3/Build.test.ts` asserts every
contract against the limit and `npm run preflight:nurachain` prints the margin, so this
fails in the test suite rather than on-chain.

The same settings are why our `UniswapV3Pool` hashes to
`0xe34f199b…8b8b54` — **byte-for-byte Uniswap's own published `POOL_INIT_CODE_HASH`**.
`npm run initcodehash` regenerates it from our build, and equality with the published
constant is a free proof that nothing has drifted.

### The oracle needs a bigger buffer here than on Ethereum

Every pool keeps a ring buffer of observations, **one slot** until someone pays to grow
it. Nurachain's blocks are ~3.02s against Ethereum's ~12s, so the same TWAP window needs
four times the slots:

```
30-minute TWAP    Nurachain ~600 observations    Ethereum ~150
```

`pool.increaseObservationCardinalityNext(600)` costs about 13.4M gas — comfortable inside
the 150M block limit, but not something that happens by accident. Copying mainnet's
cardinality onto this chain would silently give a seven-minute TWAP. And a deep buffer is
capacity, not history: a pool grown a second ago still has a second of history.

**Do not price anything off these TWAPs yet.** The chain's pools are shallow, so a V3
TWAP here is manipulable for near-zero capital until real liquidity exists.

### Deploying it

```bash
npm run preflight:nurachain      # gas estimates AND the per-contract size check
npm run deploy:nurachain:univ3
```

> **Never pass `--reset`.** Ignition keys a deployment by chain id, so the `v3` module
> writes into the same `ignition/deployments/chain-1020/` folder that holds the **live
> addresses of everything deployed before it** (WNURA, Multicall3, the bridge tokens).
> `--reset` wipes that record; the contracts stay deployed but nothing in the repo knows
> where they are any more, and the folder is gitignored. Back it up first.

`UniswapV3Factory` sets `owner` to whoever deploys it, and that key can enable fee tiers
and switch on the protocol's cut of swap fees (up to 1/4). Moving it to a multisig is a
deliberate manual step — `factory.setOwner(multisig)`: handing away control should not be
a side effect of a deploy script.

## The arcade vault

`contracts/baziche/ArcadeVault.sol` holds the Diamonds that Arcade's players stake on paid tables,
for as long as a game lasts. Playing costs a player no transaction and no NURA. For each paid game
they sign a payment of Diamonds to the vault, whose nonce is the hash of the `Stake` it is for, and
the Arcade server, holding `REFEREE_ROLE`, opens the game with every player's signature: that takes
each stake from its player's own wallet. When the game ends the server pays it: the pot less the
fee into the winners' wallets, evenly, with whatever the split leaves joining the fee. Nobody keeps
a balance in the vault.

```solidity
// the Arcade server, with every player's signed payment
vault.open(id, "ludo", 10 ether, 500, seats);       // takes 10 Diamonds of each, all or nothing
vault.settle(id, 0b0101, secrets);                   // seats 0 and 2 split the pot, less 5%
vault.refund(id);                                    // or every stake back, no fee

// anybody, three days after a game opened and was never paid
vault.reclaim(id);
```

| Function | Who | What |
| --- | --- | --- |
| `open(id, game, amount, feeBps, seats)` | `REFEREE_ROLE` | takes one game's stakes: every signature valid, unexpired and unused, every wallet holding enough, the fee the game's `feeOf` |
| `settle(id, winners, secrets)` | `REFEREE_ROLE` | pays one game into its winners' wallets; every secret must open the commit its player signed |
| `refund(id)` | `REFEREE_ROLE` | every stake back, no fee |
| `reclaim(id)` | anybody | every stake back, from `reclaimAfter` after the game opened |
| `setFee` / `setGameFee` / `setMaxStake` / `withdrawFees` | `DEFAULT_ADMIN_ROLE` | the fee (1% to 15%, shared or per game) and the ceiling for games not yet opened; the fees taken |
| `setReferee(next)` | `DEFAULT_ADMIN_ROLE` | moves `REFEREE_ROLE` from the current referee to `next` in one call |
| `beginDefaultAdminTransfer(next)` / `acceptDefaultAdminTransfer()` | the owner, then `next` | hands the vault and its pauser role to a new owner; `cancelDefaultAdminTransfer()` takes the naming back |
| `pause()` / `unpause()` | `PAUSER_ROLE` | stops new games, nothing else |

The referee is trusted to say who won, because the games are played on Arcade's server, and
the contract bounds the rest: it can take only stakes their players signed, each once and
before its deadline (never more than a day out), at the amount and fee they signed, and pay a
pot only to that game's players, with the secrets that open their commits. It cannot touch a
wallet beyond the stake its owner signed, and if it never pays a game anybody can reclaim it. A
player takes back a stake they signed, before it is used, with the token's `cancelAuthorization`.
The commits are what make a paid game's dice and cards checkable afterwards: the secrets `settle`
reveals, with the players' signatures from `open`, give the seed the game was drawn from.

It is not upgradeable. Deploy with `npm run deploy:nurachain:baziche` and the `baziche`
parameters (`diamonds`, `referee`, `fee`, `maxStake`, `reclaimAfter`; see
`ignition/modules/baziche.ts`), after `bazichediamonds`.
The per-function reference, roles, flows and security analysis are in
[`docs/contracts/ArcadeVault.md`](docs/contracts/ArcadeVault.md).

## The arcade shop

`contracts/baziche/ArcadeShop.sol` sells Arcade's looks (dice, pawns, card backs, avatar
decorations and the rest) for Diamonds. The Arcade server prices every sale: it signs an
EIP-712 `Quote` for one order, one buyer and one price, good for a short while, with the key
that holds `SELLER_ROLE`. The buyer signs a payment of exactly that price whose nonce is the
quote's hash, and anybody may send the two together: the server does, and pays the network's fee.
It then reads the sale back with `saleOf(order)` before it hands the look over, so it never holds
the buyer's Diamonds and a closed tab loses nothing.

```solidity
// the Arcade server, with its own signature over the quote and the buyer's over the payment
shop.buy(quote, signature, payment);     // exactly the quote's price, before its deadline

// whoever brought the buyer in
shop.claim();                            // their share of every sale they were named on

// the owner
shop.withdraw(treasury, amount);         // revenue only, never an inviter's credit
shop.refund(order);                      // the whole price back to the buyer
```

| Function | Who | What |
| --- | --- | --- |
| `buy(quote, signature, payment)` | anybody, for the quote's buyer | pays one order at exactly its price out of the buyer's wallet, once, before its deadline (never more than a day out), the quote signed by a holder of `SELLER_ROLE` and the payment by the buyer; credits the inviter `referralBps` of it and the owner the rest |
| `claim()` | an inviter | sends them their credit; never paused |
| `refund(order)` | `DEFAULT_ADMIN_ROLE` | the whole price back to the buyer, the inviter's cut taken back while unclaimed |
| `withdraw(to, amount)` / `fund(amount)` | `DEFAULT_ADMIN_ROLE` | revenue out to the owner's choice; revenue topped up for a refund, with Diamonds the owner approved first |
| `setSeller(next)` | `DEFAULT_ADMIN_ROLE` | moves `SELLER_ROLE` to `next` in one call; the old key's quotes stop at once |
| `setReferralBps(bps)` | `DEFAULT_ADMIN_ROLE` | the inviters' share of a sale, 0 to 30%, for sales from then on |
| `beginDefaultAdminTransfer(next)` / `acceptDefaultAdminTransfer()` | the owner, then `next` | hands the shop and its pauser role to a new owner |
| `pause()` / `unpause()` | `PAUSER_ROLE` | stops new sales, nothing else |

A wrong payment never leaves the buyer's wallet: a payment somebody else signed, one of another
price or for another order, an expired quote, an order already sold and a quote the seller did not
sign are each refused by name. The seller's key can sign quotes and nothing else, so a leaked key
gives looks away and never moves a Diamond.

It is not upgradeable. Deploy with `npm run deploy:nurachain:bazicheshop` and the
`bazicheshop` parameters (`diamonds`, `seller`, `admin`, `referralBps`; see
`ignition/modules/bazicheshop.ts`), after `bazichediamonds`: a group of its own, so the vault a chain
already holds is not deployed again. The per-function reference, roles, flows and
security analysis are in [`docs/contracts/ArcadeShop.md`](docs/contracts/ArcadeShop.md).

## The arcade gifts

`contracts/baziche/ArcadeTips.sol` passes Diamonds from somebody watching a game on Arcade to a
player of it. The Arcade server decides whether a gift may be made and writes it with an id of its
own; the giver signs a payment whose nonce is made of that id and the player, and the server sends
it. The contract passes the whole amount to the player in that call and records it under the giver
and the id, which is how the server confirms it (`tipOf(giver, id)`), never by a transaction's
hash. It keeps nothing and takes no fee.

```solidity
// the Arcade server, with the payment the giver signed under nonceOf(id, player)
tips.tip(giver, id, player, 5 ether, deadline, signature);   // all of it to the player, now, before the deadline
```

| Function | Who | What |
| --- | --- | --- |
| `tip(from, id, to, amount, deadline, signature)` | anybody, for the giver who signed | sends `amount` of `from`'s Diamonds to `to`, recorded under `from` and `id`; refuses nobody, oneself, nothing, a call from its deadline on, an id the giver already used and a gift the giver did not sign |
| `tipOf(from, id)` | anybody | one gift: to whom, how much, when |
| `nonceOf(id, to)` | anybody | the nonce the giver signs that gift's payment with |
| `pause()` / `unpause()` | `PAUSER_ROLE` | stops new gifts, nothing else |

Keyed by the giver as well as the id, so nobody can spend a giver's id first. It is not
upgradeable. Deploy with `npm run deploy:nurachain:bazichetips` and the `bazichetips` parameters
(`diamonds`, `admin`; see `ignition/modules/bazichetips.ts`), after `bazichediamonds`: a group of its
own. The reference, roles, flows and security analysis are in
[`docs/contracts/ArcadeTips.md`](docs/contracts/ArcadeTips.md).

## The arcade markets

`contracts/baziche/ArcadeMarkets.sol` holds pari-mutuel markets on Arcade's games in Diamonds:
many people back the outcomes of one game, each with a stake of their own, and when it is over
whoever backed the outcome that happened shares everything staked, by their stakes, less the fee
the market names (at most 5%, nothing unless the owner sets one). Nobody is matched with anybody
and nobody offers odds. The Arcade server decides who may bet: every position comes with a ticket
its key signed for one bettor, one market, one outcome and one exact amount, and names its
market's terms by their hash. The bettor signs a payment of that amount whose nonce is the
ticket's hash, and the server sends the two together. The server settles a market from the game's result as it recorded
it, after the market closes; the contract cannot see a game and trusts its operator for that, and
a market nobody settles can be expired by anybody a week after its close, which refunds it.

```solidity
// the Arcade server, with its own signature over the ticket and the bettor's over the payment
markets.place(terms, ticket, signature, payment);

// the server's key, once the game is over and the market closed
markets.settle(market, outcome);   // or cancel(market) for a game with no result

// anybody, for one bettor's positions, whenever they like: it pays that bettor
markets.claim(tickets);            // a winner's share, or a stake back
```

| Function | Who | What |
| --- | --- | --- |
| `place(terms, ticket, signature, payment)` | anybody, for the ticket's bettor | stakes exactly the ticket's amount on its outcome, out of the bettor's wallet and on their signature, once, before its deadline (never more than an hour out) and the market's close, within the position's, the bettor's and the pool's limits; the first ticket opens the market |
| `settle(market, outcome)` | `OPERATOR_ROLE` | after the close: the backers of `outcome` share the pool less the fee; every stake back, no fee, when nobody backed it or too few people or outcomes were backed |
| `cancel(market)` | `OPERATOR_ROLE` | every stake back, for a game with no result |
| `expire(market)` | anybody | a week after the close of a market nobody resolved: every stake back |
| `claim(tickets)` | anybody, for one bettor | pays the positions' own bettor, whoever sends it, for one or many: `left * stake / backingLeft`, the last winner the exact remainder, once the market's dispute window has passed; a refund at once; never paused |
| `overturn(market)` | `DEFAULT_ADMIN_ROLE` | in a settled market's dispute window: undoes the settlement, every stake and the fee back |
| `withdrawFees(to, amount)` / `fund(amount)` | `DEFAULT_ADMIN_ROLE` | fees out to the owner's choice, never a stake, a share or a refund; fees topped up, with Diamonds the owner approved first, so a settlement can be overturned after its fee went |
| `setDisputeWindow(seconds)` | `DEFAULT_ADMIN_ROLE` | how long winners of markets settled from then on wait to claim, at most a day |
| `setOperator(next)` | `DEFAULT_ADMIN_ROLE` | moves `OPERATOR_ROLE` to `next` in one call; the old key's tickets stop at once |
| `beginDefaultAdminTransfer(next)` / `acceptDefaultAdminTransfer()` | the owner, then `next` | hands the contract and its pauser role to a new owner |
| `pause()` / `unpause()` | `PAUSER_ROLE` | stops new positions, nothing else |

What the operator's key can do is sign tickets, settle and cancel: it can name the wrong outcome,
and it can never send a stake anywhere but to its own market's bettors. A wrong outcome is what
the dispute window is for: winners claim only once it has passed, and in it the owner can overturn
the settlement, which refunds everyone. A share nobody claims is never swept. It is not
upgradeable. Deploy with `npm run deploy:nurachain:bazichemarkets` and the `bazichemarkets`
parameters (`diamonds`, `admin`, `operator`, `disputeWindow`; see
`ignition/modules/bazichemarkets.ts`), after `bazichediamonds`: a group of its own. The reference, roles, flows and security analysis are in
[`docs/contracts/ArcadeMarkets.md`](docs/contracts/ArcadeMarkets.md).

## The arcade diamonds

`contracts/baziche/ArcadeDiamonds.sol` is **Baziche Diamonds** (`BD`), Arcade's in-game currency, as an
ERC-20 with 18 decimals. Nothing is minted at deployment. The owner mints and burns, and
nobody else does: no minter role, no cap, no pause. Players buy Diamonds in packs on Arcade's shop
page (Shaparak or NOWPayments). Once a payment clears, the Arcade server sends the pack, bonus
included, from its **treasury** wallet with a plain `transfer`. The owner keeps that wallet stocked.

A player spends Diamonds without holding any NURA. They sign a payment (EIP-3009,
`ReceiveWithAuthorization`) that names the contract it goes to, the exact amount and a deadline, and
the Arcade server sends it to that contract. Only the contract named can use it, once. The vault, the
shop, the gifts and the markets each make its nonce from everything else the payment is for, so one
signature binds the whole of it.

```solidity
// the owner, now and then
diamonds.mint(treasury, amount);    // stock for the shop
// the Arcade server's treasury wallet, once per paid order
diamonds.transfer(player, pack);    // 200 Diamonds + 10 free = 210n * 10n ** 18n
// the vault, the shop, the gifts or the markets, with what a player signed to them
diamonds.receiveWithAuthorization(player, address(this), amount, 0, deadline, nonce, signature);
```

| Function | Who | What |
| --- | --- | --- |
| `mint(to, amount)` | the owner | creates Diamonds in any wallet, normally the treasury |
| `burn(amount)` | the owner | destroys the owner's own Diamonds |
| `adminBurn(from, amount)` | the owner | destroys any holder's Diamonds, without their approval |
| `transferOwnership(next)` / `acceptOwnership()` | the owner, then `next` | hands the token on in two steps |
| `renounceOwnership()` | nobody | always reverts (`RenounceDisabled`): an ownerless token could never mint again |
| `transfer` / `approve` / `transferFrom` | any holder | standard ERC-20 |
| `receiveWithAuthorization(from, to, value, validAfter, validBefore, nonce, signature)` | `to`, on `from`'s signature | takes a payment its payer signed, once, after `validAfter` and before `validBefore`; a contract wallet signs through ERC-1271 |
| `cancelAuthorization(authorizer, nonce, signature)` | anybody, on the payer's signature | makes a signed payment unusable before it is used |
| `authorizationState(authorizer, nonce)` | anybody | whether a payment was used or cancelled |

**Keep the owner and the treasury apart.** The treasury key sits in the server's env, because the
server signs a `transfer` for every order. If it leaks, the thief gets what the treasury holds and
nothing more, so keep it stocked for days of sales, not years. The owner key can mint without
limit and burn any holder's balance, so it never goes on the server: use a hardware wallet or a
multisig, and mint from there when the treasury runs low. It is not upgradeable. Deploy with `npm run deploy:nurachain:bazichediamonds`
and the `bazichediamonds` parameter (`owner`; see `ignition/modules/bazichediamonds.ts`): a group
of its own, and the first of the five, because the other four are given its address as `diamonds`. The reference and the server's side of the flow are in
[`docs/contracts/ArcadeDiamonds.md`](docs/contracts/ArcadeDiamonds.md).

## Tests

```bash
npm test              # everything: Mocha suite + Solidity fuzz/invariant suite
npm run test:mocha    # TypeScript suite only, ~1 min
npm run test:solidity # Solidity property + invariant suite only, ~4 min
npm run coverage      # line/branch coverage for the contracts in this repo
npm run typecheck     # tsc --noEmit over config, scripts, modules and tests
```

Narrower slices, for when you are working on one thing:

```bash
npm run test:fuzz      # property tests only (256 randomised runs each)
npm run test:invariant # stateful invariant runs over the arcade vault, shop, tips and markets
npm run test:security  # signature binding, reentrancy, access control, admin bounds
npm run test:scripts   # the deployment layer: every Ignition module

npx hardhat test mocha test/BridgeToken.test.ts    # one file
npx hardhat test mocha --grep "protocol fee"       # one describe
npx hardhat test solidity --grep testFuzz_capacity # one property
```

### What runs where

Two runners, because they are good at different things.

| Suite | Files | Covers |
| ----- | ----- | ------ |
| Mocha / TypeScript | `test/**/*.test.ts` | Behaviour, events, revert reasons, access control, signature binding, reentrancy, AMM integration, and the deployment layer |
| Solidity | `contracts/**/test/*.t.sol` | Property tests over the arcade contracts' inputs, plus stateful invariant runs over what they hold and owe |

The Solidity suite is Hardhat 3's native runner. It needs no Foundry install and no
`forge-std` dependency — cheatcodes are reached through the hevm address directly, and
`targetContracts()` restricts the invariant fuzzer the way `StdInvariant` would.

One group is worth knowing about specifically:

- **`test/scripts/modules.test.ts`** — every Ignition module, actually deployed to the
  in-process chain and inspected. Without these a module could name a contract that no
  longer exists or pass constructor arguments in the wrong order and the whole suite would
  still be green, because everything else deploys with `ethers.deployContract`.

### Determinism

Every test runs against Hardhat's in-process chain. Nothing reaches the network, reads a
key, or depends on the clock except through `networkHelpers.time`, which sets block
timestamps explicitly. Fixtures go through `loadFixture`, which snapshots and reverts
rather than re-running setup, so tests cannot leak state into each other.

Two rules worth keeping, both learned from breakage rather than taste:

- **Never build an array of already-invoked contract calls.** `for (const c of [a(), b()])`
  creates every promise up front, so the later rejections sit unhandled until the loop
  reaches them — Node reports an unhandled rejection and kills the run, intermittently.
  Use thunks: `for (const c of [() => a(), () => b()]) await expect(c())...`.
- **Do not chain two async chai matchers.** `.to.emit(...).and.to.changeTokenBalance(...)`
  does not work; capture the transaction and assert against it twice.

### Coverage

```
contracts/token/BridgeToken.sol         100.00% lines   100.00% branches
contracts/baziche/ArcadeVault.sol       100.00% lines   100.00% statements
contracts/baziche/ArcadeShop.sol        100.00% lines   100.00% statements
```

`npm run coverage` is scoped to the contracts in this repo on purpose. Coverage instruments
the bytecode, which changes the `UniswapV3Pool` init code hash that
`PoolAddress` hardcodes — so every CREATE2-derived address moves and
the router computes addresses with no contract at them. Running coverage over the whole
tree fails the vendored-AMM tests for that reason alone. It is a property of the technique,
not a broken test: those suites run in full under `npm run test:mocha`.

### CI

`.github/workflows/ci.yml` runs four jobs on push and pull request: build and typecheck,
the Mocha suite, the Solidity suite, and coverage. None of them needs a secret — the
`nurachain` network reads its URL and key through `configVariable()`, which is lazy, so the
config loads without them as long as no job selects that network.

The build job also re-runs `npm run initcodehash` and fails if it changes anything. That is
the guard on the load-bearing constant: the pool init code hash is generated, so drift shows
up as a modified file. A change means a compiler setting moved, and every pool address a
router computes moves with it.

## Notes before you put real value behind this

- **The tokens are only as good as the backing.** Nothing on-chain enforces that
  minted supply matches assets locked on the source chain. A minter can create
  unbacked supply at will. That trust sits entirely with whoever holds `MINTER_ROLE`.
- **`adminBurn` can destroy anyone's balance** and `pause` can freeze the token.
  Those are intentional operator powers, but they are also what an attacker gets if
  your admin key leaks. Move the roles to a multisig — and ideally a timelock — before
  the token holds meaningful value.
- **No replay protection on mints.** If a relayer submits the same source-chain
  deposit twice, it mints twice. Either make the relayer idempotent off-chain, or add
  a `mapping(bytes32 => bool) processed` keyed by source tx hash to `mint`. Ask if you
  want that added.
- **`BridgeUSDT` uses 18 decimals** to match USDT on BNB Chain. USDT on Ethereum and
  Tron uses 6 — bridging from either means the relayer must scale amounts by `1e12`.
- **`BridgeBTC` uses 18 decimals** to match BTCB on BNB Chain. Native Bitcoin and WBTC
  use 8 — bridging from either means the relayer must scale amounts by `1e10`.
- **EVM target is `cancun`** for the 0.8.28 contracts. OpenZeppelin 5.6 uses the `mcopy`
  opcode, so those cannot target `paris`. The vendored AMM is a separate matter: it is
  pinned to `istanbul` on purpose and must stay there.
- **UniswapV3 supports neither fee-on-transfer nor rebasing tokens, and has no variants.**
  Its pools account by balance delta, so a token that moves a different amount than it was
  told to breaks them outright.
- **The V3 factory owner is a key with real power.** It can enable fee tiers permanently
  and take up to a quarter of every pool's swap fees. It starts as the deployer EOA and
  belongs behind a multisig before the pools hold anything.
- **V3 TWAPs are not safe to price against yet.** The oracle is only as expensive to
  manipulate as the liquidity behind it, and this chain's pools are shallow.
  See the oracle note under [The V3 swap](#the-oracle-needs-a-bigger-buffer-here-than-on-ethereum).
- **The arcade contracts hold Diamonds, and the Diamonds' owner can burn any balance.** That
  includes the vault's, the shop's and the markets': each would then owe more than it holds, which
  its `solvent()` reports. The token's owner belongs behind a multisig for that reason too.
- **The arcade vault's referee says who won.** Its key lives on the Arcade server. The
  contract keeps it to stakes players signed and to the players of each game, but whoever
  holds it can pay a locked pot to the wrong player among those seated. Revoking
  `REFEREE_ROLE` stops it at once, and an unpaid game can be reclaimed after the delay. The
  vault's admin can grant itself that role, so the admin belongs behind a multisig before the
  vault holds real value.
- **Playing for money is regulated or banned in many places.** The vault is the mechanism, not
  a licence; check where the product is offered before the vault holds real value.
- **Not audited.**

## Layout

```
contracts/token/
  BridgeToken.sol            shared base: roles, mint, burn, pause, permit, rescue
  BridgeUSDT.sol             Bridge USDT / USDT, 18 decimals
  BridgeBNB.sol              Bridge BNB / BNB, 18 decimals
  BridgeETH.sol              Bridge ETH / ETH, 18 decimals
  BridgeBTC.sol              Bridge BTC / BTC, 18 decimals
  WNURA.sol                  wrapped native coin (Dapphub WETH9, renamed), 18 decimals
contracts/univ3/
  core/**                    vendored UniswapV3 core, solc 0.7.6
  periphery/**               router, position manager, quoter, descriptor, lenses
  vendor/**                  OpenZeppelin 3.4.2 subset, @uniswap/lib, base64-sol
  test/**                    v3-core's own callback harnesses, dev-chain only
  VENDORED.md, LICENSE       upstream versions, the GPL-2.0, and the expired BUSL
contracts/mocks/
  MockToken.sol              dev-chain stand-in asset with optional faucet, tests only
contracts/baziche/
  IDiamonds.sol              what the four contracts below ask of ArcadeDiamonds
  ArcadeDiamonds.sol         Diamonds, an ERC-20: owner-only mint and burn, payments signed by their payer (EIP-3009)
  ArcadeVault.sol            Diamond stakes for Arcade's paid tables: signed stakes, referee-paid pots, reclaim
  ArcadeShop.sol             Diamond sales of Arcade's looks: server-signed quotes, inviters' shares, refunds
  ArcadeTips.sol             Diamond gifts to players: signed by the giver, passed on whole in one call
  ArcadeMarkets.sol          pari-mutuel markets in Diamonds: server-signed tickets, disputes, refunds
  mocks/ContractWallet.sol   an ERC-1271 wallet, tests only
  test/Payments.sol          signs a payment of Diamonds, for the Solidity suites beside it
  test/VaultFuzz.t.sol       properties over stakes, fees, seat counts and winners
  test/VaultInvariant.t.sol  the vault holds every wei it owes under random sequences
  test/ShopFuzz.t.sol        properties over prices, shares, refunds and forged quotes
  test/ShopInvariant.t.sol   the shop holds every wei it owes under random sequences
  test/TipsFuzz.t.sol        properties over amounts, ids, players and what a payment is good for
  test/TipsInvariant.t.sol   the gifts' contract keeps nothing under random sequences
  test/MarketsFuzz.t.sol     properties over stakes, fees, refunds and forged tickets and payments
  test/MarketsInvariant.t.sol  the markets hold every wei they owe under random sequences
ignition/modules/
  token.ts                   deploys contracts/token   (--sc token): the bridge tokens and WNURA
  univ3.ts                   deploys contracts/univ3   (--sc univ3)
  forecast.ts                deploys contracts/forecast (--sc forecast)
  baziche.ts                 deploys contracts/baziche/ArcadeVault.sol alone (--sc baziche)
  bazicheshop.ts            deploys contracts/baziche/ArcadeShop.sol alone (--sc bazicheshop)
  bazichetips.ts            deploys contracts/baziche/ArcadeTips.sol alone (--sc bazichetips)
  bazichemarkets.ts         deploys contracts/baziche/ArcadeMarkets.sol alone (--sc bazichemarkets)
  bazichediamonds.ts        deploys contracts/baziche/ArcadeDiamonds.sol alone (--sc bazichediamonds)
scripts/
  preflight.ts               pre-deploy check: chain id, funding, gas, contract sizes, paid tables
  write-init-code-hash.ts    regenerates the V3 pool init code hash
test/
  BridgeToken.test.ts        49 tests: roles, mint, burn, pause, permit security, rescue
  diamonds.ts                signs and cancels payments of Diamonds, for the Arcade suites
  ArcadeVault.test.ts        42 tests: signed stakes, payouts, refunds, reclaims, roles, gas
  ArcadeShop.test.ts         39 tests: quotes, payments, inviters, claims, refunds, roles, gas
  ArcadeTips.test.ts         20 tests: gifts, their signatures, refusals, pausing, gas
  ArcadeMarkets.test.ts      53 tests: tickets, payments, terms, limits, settling, refunds, disputes, claims, roles, gas
  ArcadeDiamonds.test.ts     36 tests: zero supply, mint, the shop's transfer, burn, adminBurn, signed payments, ownership
  univ3/Build.test.ts        EIP-170 sizes and the pool init code hash
  univ3/Factory.test.ts      18 tests: fee tiers, createPool, ownership
  univ3/Pool.test.ts         26 tests: initialize, mint, burn, swap, flash, fees
  univ3/Liquidity.test.ts    15 tests: ranges, tick crossing, fee shares, TickMath
  univ3/Router.test.ts       20 tests: single/multi-hop, slippage, native, quoter
  univ3/Positions.test.ts    20 tests: NFT lifecycle, permit, tokenURI
  univ3/Oracle.test.ts       12 tests: observations, TWAP, cardinality at 3s blocks
  scripts/modules.test.ts    Ignition module deployments: every module deployed and inspected
.github/workflows/ci.yml     build, Mocha, Solidity fuzz/invariant, coverage
hardhat.config.ts            three solc versions, networks, and the `deploy --sc` task
```

Each `contracts/<folder>` maps to `ignition/modules/<folder>.ts` and is deployed
independently with `--sc <folder>`. `contracts/baziche` is the exception: `baziche`, `bazicheshop`,
`bazichetips`, `bazichemarkets` and `bazichediamonds` each deploy one of its contracts.
