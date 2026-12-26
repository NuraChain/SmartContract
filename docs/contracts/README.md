# Smart Contract System — Overview

> **Languages / زبان‌ها / اللغات / Idiomas / Línguas / भाषाएँ / 语言 / Языки / Langues / Diller:**
> English (this folder, full reference) ·
> [فارسی](../fa/contracts/README.md) (full mirror) ·
> [العربية](../ar/contracts/README.md) ·
> [Español](../es/contracts/README.md) ·
> [Português](../pt/contracts/README.md) ·
> [हिन्दी](../hi/contracts/README.md) ·
> [中文](../zh/contracts/README.md) ·
> [Русский](../ru/contracts/README.md) ·
> [Français](../fr/contracts/README.md) ·
> [Türkçe](../tr/contracts/README.md)
>
> The English folder is the canonical, per-contract deep reference. `docs/fa/` mirrors it
> file-for-file; every other language ships a translated system overview pointing back here.

Documentation for every contract in this repository, generated from the actual source
under `contracts/`. One file per concrete first-party contract; libraries, mocks and
vendored code are covered by dedicated files as noted below.

## Contract Index

| Document | Contract | File | Kind |
| --- | --- | --- | --- |
| [BridgeToken.md](BridgeToken.md) | `BridgeToken` | `contracts/token/BridgeToken.sol` | abstract ERC20 base |
| [BridgeUSDT.md](BridgeUSDT.md) | `BridgeUSDT` | `contracts/token/BridgeUSDT.sol` | ERC20 token |
| [BridgeBNB.md](BridgeBNB.md) | `BridgeBNB` | `contracts/token/BridgeBNB.sol` | ERC20 token |
| [BridgeETH.md](BridgeETH.md) | `BridgeETH` | `contracts/token/BridgeETH.sol` | ERC20 token |
| [BridgeBTC.md](BridgeBTC.md) | `BridgeBTC` | `contracts/token/BridgeBTC.sol` | ERC20 token |
| [WNURA.md](WNURA.md) | `WNURA` | `contracts/token/WNURA.sol` | wrapped-native token |
| [PredictionFactory.md](PredictionFactory.md) | `PredictionFactory` | `contracts/forecast/PredictionFactory.sol` | clone factory + registry |
| [PredictionMarket.md](PredictionMarket.md) | `PredictionMarket` | `contracts/forecast/PredictionMarket.sol` | CPMM market (ERC-1155) |
| [PredictionPool.md](PredictionPool.md) | `PredictionPool` | `contracts/forecast/PredictionPool.sol` | parimutuel market |
| [PredictionTreasury.md](PredictionTreasury.md) | `PredictionTreasury` | `contracts/forecast/PredictionTreasury.sol` | fee sink |
| [FeeMath.md](FeeMath.md) | `FeeMath` | `contracts/forecast/libraries/FeeMath.sol` | library |
| [MarketMath.md](MarketMath.md) | `MarketMath` | `contracts/forecast/libraries/MarketMath.sol` | library |
| [ArcadeVault.md](ArcadeVault.md) | `ArcadeVault` | `contracts/baziche/ArcadeVault.sol` | Diamond stakes for Arcade's paid tables |
| [ArcadeShop.md](ArcadeShop.md) | `ArcadeShop` | `contracts/baziche/ArcadeShop.sol` | Diamond sales of Arcade's looks |
| [ArcadeTips.md](ArcadeTips.md) | `ArcadeTips` | `contracts/baziche/ArcadeTips.sol` | Diamond gifts to a game's players |
| [ArcadeMarkets.md](ArcadeMarkets.md) | `ArcadeMarkets` | `contracts/baziche/ArcadeMarkets.sol` | pari-mutuel markets in Diamonds |
| [ArcadeDiamonds.md](ArcadeDiamonds.md) | `ArcadeDiamonds` | `contracts/baziche/ArcadeDiamonds.sol` | ERC20 token: Diamonds, Arcade's in-game currency, spent by signed payments (EIP-3009) |
| [MockToken.md](MockToken.md) | `MockToken` | `contracts/mocks/MockToken.sol` | dev/test token |
| [TestAndVendoredContracts.md](TestAndVendoredContracts.md) | mocks + Uniswap V3 tree | various | test-only / vendored |

Interfaces (`IPredictionFactory`, `IPredictionMarket`, `IPredictionPool`,
`IPredictionTreasury`) are documented within their implementing
contracts' *Interfaces* sections. Shared types: `PredictionTypes.sol`
(`MarketKind`, `MarketStatus`, `MarketParams`, `MarketRecord`),
`PredictionErrors.sol` (file-level custom errors), `PredictionEvents.sol`
(file-level events — one declaration site keeps topics identical across contracts).

## Core Architecture

```text
                        ┌──────────────────────────────────────────────┐
                        │                Nurachain 1020                │
                        └──────────────────────────────────────────────┘

 Bridge group                    Forecast group
 ────────────                    ──────────────
 relayer(minter/burner)          ADMIN_ROLE
      │                               │
 BridgeUSDT/BridgeBNB        PredictionFactory
      ▲                            │        └─createMarket2▶ EIP-1167 clone
      │ mint/adminBurn             │ create EIP-1167 clones
      │                       PredictionMarket  PredictionPool
 users ◀──────── Transfer ────────────│──────────────────│
                                      ▼                  ▼
                              CPMM trading/bets    betting/claims
                                      │ protocol/house fee
                                      ▼
                                PredictionTreasury ──withdraw──▶ feeRecipient
```

### The two prediction engines

Both are registered in one factory registry, share status buckets, treasury plumbing and
the event surface, and differ only in engine:

| | `createMarket` → PredictionMarket | `createMarket2` → PredictionPool |
| --- | --- | --- |
| Model | CPMM AMM over virtual reserves | Parimutuel pool |
| Instruments | ERC-1155 outcome shares + LP shares | plain stake accounting |
| Seed liquidity | required (payable creation) | none (creation reverts on value) |
| Early resolution | possible **before** lockTime (trust assumption) | impossible — `LockNotReached` |
| Fees | feeBps per trade, escrowed until resolve; refunded on cancel | one house fee off the whole pool at resolve; none on cancel |

## Dependency Graph

```text
PredictionFactory
├── Clones (OZ)
├── AccessControl (OZ)
├── PredictionMarket (implementation, cloned)
│   ├── ERC1155Supply/Initializable (OZ upgradeable)
│   ├── MarketMath, FeeMath
│   ├── IPredictionTreasury ──▶ PredictionTreasury
│   └── PredictionTypes/Events/Errors
└── PredictionPool (implementation, cloned)
    ├── Initializable (OZ upgradeable)
    ├── FeeMath
    ├── IPredictionTreasury ──▶ PredictionTreasury
    └── PredictionTypes/Events/Errors

BridgeUSDT / BridgeBNB ──▶ BridgeToken ──▶ OZ ERC20 stack (Burnable/Pausable/Permit/AccessControl)

WNURA (standalone Dapphub WETH9 lineage), MockToken ──▶ OZ ERC20 (tests)
```

## Permission Model (system-wide)

| Contract | Roles / keys | Critical powers |
| --- | --- | --- |
| Bridge tokens | `DEFAULT_ADMIN_ROLE`, `MINTER_ROLE`, `BURNER_ROLE`, `PAUSER_ROLE` | unbacked mint, confiscating burn, global pause, rescue sweep |
| Forecast factory | `ADMIN_ROLE` (+ DEFAULT admin of roles) | create markets (fees ≤ 10%), resolve/cancel every market, re-point treasuries |
| Markets | trust their `controller` (the factory) | lifecycle only reachable through the factory relay |
| Treasury | `Ownable2Step` owner | withdraw all fees, change recipient (two-step ownership) |

Deployment wiring: each Ignition module (`ignition/modules/{token,
forecast,univ3}.ts`) grants its admin role(s) to the deployer by default — move them to
a multisig before real value flows.

## Main User Flows

```text
Trade a CPMM market:
  user ──buy{value}(i,minOut,deadline)──▶ PredictionMarket ──cut──▶ Treasury
  user holds ERC-1155 id i ... after MarketResolved(w): redeem() pays winners 1:1

Bet a pool market:
  user ──bet{value}(i)──▶ PredictionPool (until lockTime)
  signer quorum (e.g. 3-of-5) confirms after lock ─▶ winners claim() pro-rata net of house fee

Bridge in/out:
  relayer mints on inbound proof ──▶ user; BURNER burns on exit
```

## Main Admin Flows

- Deploy groups via `npx hardhat deploy --sc <group> --network nurachain`.
- Categories: register ids with `addCategory(id, langs, meanings)` before creating any
  market; markets carry the id, the display name per language lives in the factory.
- Create markets: `createMarket{value}` / `createMarket2`; end a market early via
  `cancelMarket`; resolution itself is an N-of-M multisig (`confirmResolution` by `resolutionSigners` until `requiredConfirmations` agree).
- Payouts: participants always collect their own share, and nothing else moves the money.
  Settling a market only fixes who is owed what; each account then calls `redeem`
  (CPMM) or `claim` (pool) on the market clone. Cancelling a market refunds everyone what
  they put in rather than settling it.
- Fee policy: factory `setDefaultFees(feeBps)` (default for `feeBps=0` requests; the whole
  fee goes to the treasury),
  treasury `setFeeRecipient`/`withdraw`.
- Recovery paths: `rescueERC20` (tokens), treasury `withdraw`, forecast `sweepUnclaimed(marketId)` (a settled market's
  leftover collateral, one year after it settled).

## Deployment Information (recorded in repository)

Deployed in December 2026 (blocks 8156–8287), after Nurachain restarted from a new genesis. Only the
addresses below are current: some older ones now hold a different contract.

| Contract | Network | Address |
| --- | --- | --- |
| BridgeUSDT | Nurachain 1020 | `0xeAF3361a86C22e9691283A30338b57cA95567207` |
| BridgeBNB | Nurachain 1020 | `0x578fACf1f6d7de0E78D59f405C2A53f387d94E93` |
| BridgeETH | Nurachain 1020 | `0x4BEf1c404e6BdE102d9FCeca678BD7471f3Fd0ba` |
| BridgeBTC | Nurachain 1020 | `0x5891B71b6e18fB8A7d770f65A9060F76C7d2a166` |
| WNURA | Nurachain 1020 | `0x14Bd67b20d4CA05677B311830F85A2DFAE579eD2` |
| UniswapV3Factory | Nurachain 1020 | `0x38f606fd69dEF1F3F6C3E70290f48BF885a7776a` |
| NFTDescriptor | Nurachain 1020 | `0xb002829401939969d6FCA4C7A2bB5b185A7B76Dc` |
| NonfungibleTokenPositionDescriptor | Nurachain 1020 | `0xAbd9e45896BdABD2823e001022B3597A230eB8b2` |
| NonfungiblePositionManager | Nurachain 1020 | `0xc4814A17f50df52Cf5774448D253E7b4E81039ee` |
| SwapRouter | Nurachain 1020 | `0x60126ad5df6eFcb8f744063b10f5B881886629d0` |
| QuoterV2 | Nurachain 1020 | `0x692420a1bba97c2953bE5255436c59a555C6c2CE` |
| TickLens | Nurachain 1020 | `0xe5D168482F49A3089a58042c48Fd8f39e9466421` |
| ArcadeVault | Nurachain 1020 | `0x501c4684713b82Df167dEB7dF43322dfB52F6f4C` |
| ArcadeShop | Nurachain 1020 | `0x9200c747508AAe7a973D3a8b90312d257079e906` |
| ArcadeTips | Nurachain 1020 | `0xE869e631465cf85ce0c96260a6651017c4A7612c` |
| ArcadeMarkets | Nurachain 1020 | `0x2aE7d19e13555297BEE0E4824Fc8f7644dc4F6e7` |
| ArcadeDiamonds | Nurachain 1020 | `0x090E34A8974493f867C50CFBC1f1f338F67A17eC` |
| PredictionFactory, PredictionMarket, PredictionPool, PredictionTreasury | Nurachain 1020 | not deployed since the relaunch |
| Multicall3 | Nurachain 1020 | not deployed since the relaunch |

The five Arcade contracts at these addresses are the version before the move to Diamonds: the vault,
the shop, the gifts and the markets there take native NURA, and that `ArcadeDiamonds` has no signed
payments, so it cannot serve the ones described here. All five have to be deployed again,
`bazichediamonds` first, under a `--deployment-id` of their own: under an old one Ignition finds them
already deployed.

## Cross-Cutting Security Posture

- No proxy upgrades: every contract has its behaviour fixed at deployment.
- Clone implementations `_disableInitializers()`; clones initialize atomically at
  creation (no takeover window).
- Money paths use checks-effects-interactions plus storage-based reentrancy locks.
- Rounding always favours pools/treasury (floors payouts, ceils required inputs).
- Centralization is the standing risk: resolution, minting, pausing and draining all
  reduce to admin keys. See each contract's *Security Analysis* section.

## Verification Record

Scanned: all `.sol` under `contracts/` (first-party + mocks + vendored univ3),
interfaces, libraries, mocks, Ignition modules, Hardhat config, tests, ABI extracts.
First-party concrete contracts/interfaces/libraries/mocks: **all documented above**;
vendored Uniswap V3 is documented at group level with provenance pointers
(see [TestAndVendoredContracts.md](TestAndVendoredContracts.md)).

```text
Documentation completed.

Contracts discovered:            12 first-party concrete/library/mock groups
                                 (+ vendored Uniswap V3 tree, group-level doc)
Contracts documented:            12
Functions discovered/documented: all public/external/internal functions of the
                                 12 first-party units are covered by their files
Events documented:               18 shared/file-level events + inherited standards
Errors documented:               17 shared errors + per-contract errors
Modifiers documented:            onlyController, nonReentrant, onlyController-only
                                 lifecycle guards, onlyRole/onlyOwner/whenNotPaused
Interfaces documented:           IPredictionFactory, IPredictionMarket,
                                 IPredictionPool, IPredictionTreasury

Missing documentation:           0
```
