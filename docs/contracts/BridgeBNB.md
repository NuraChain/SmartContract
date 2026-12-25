# BridgeBNB

## Contract Overview

| Property | Value |
| --- | --- |
| Contract name | `BridgeBNB` |
| Solidity file | `contracts/token/BridgeBNB.sol` |
| Solidity version | `^0.8.28` (solc 0.8.28, cancun) |
| Contract type | Concrete ERC20 token |
| Purpose | Bridged representation of BNB on Nurachain |
| Upgradeable / Proxy | No / No |
| Inherits | [`BridgeToken`](BridgeToken.md) |

Thin concrete wrapper: fixes name `"Bridge BNB"`, symbol `"BNB"`, **18 decimals** (matching
native BNB), delegating all behaviour to [`BridgeToken`](BridgeToken.md).

```solidity
constructor(address admin) BridgeToken("Bridge BNB", "BNB", 18, admin) {}
```

## Functions

No additional functions. Full API = [`BridgeToken`](BridgeToken.md) + standard ERC20 surface.

| Function | Visibility | Mutability | Access | Purpose |
| --- | --- | --- | --- | --- |
| constructor(admin) | public | — | — | Grants DEFAULT_ADMIN/MINTER/BURNER/PAUSER to `admin` |

## Deployment Information

- Network: Nurachain, chain ID 1020
- Address: `0x578fACf1f6d7de0E78D59f405C2A53f387d94E93`
- Deployment script: `ignition/modules/token.ts`
- Deployment block / tx: 8156 / `0x5bce5324a5abdc1634b44a246e8b644a2b3beb97dbfe3a2c86b28016d0016c76`

## Integration

ABI: the `abi` array of `artifacts/contracts/token/BridgeBNB.sol/BridgeBNB.json`.
