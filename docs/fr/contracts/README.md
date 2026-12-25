# Système de Smart Contracts — Vue d'ensemble

> **English:** [`docs/contracts/README.md`](../../contracts/README.md) · **فارسی:** [`docs/fa/contracts/README.md`](../../fa/contracts/README.md)
> La documentation détaillée de chaque contrat (fonctions, événements, erreurs, sécurité) est disponible en anglais dans `docs/contracts/`.

Documentation de tous les contrats du dépôt, générée à partir du code source réel sous `contracts/`. Chaque contrat interne possède un fichier complet en anglais ; cette page résume l'ensemble du système.

## Index des contrats

| Contrat | Fichier | Type |
| --- | --- | --- |
| `BridgeToken` | contracts/token/BridgeToken.sol | base ERC20 abstraite |
| `BridgeUSDT` / `BridgeBNB` / `BridgeETH` / `BridgeBTC` | token/*.sol | jetons de pont (18 décimales) |
| `WNURA` | token/WNURA.sol | natif enveloppé (WETH9) |
| `PredictionFactory` | forecast/PredictionFactory.sol | fabrique de clones + registre |
| `PredictionMarket` | forecast/PredictionMarket.sol | marché de prédiction CPMM (ERC-1155) |
| `PredictionPool` | forecast/PredictionPool.sol | marché parimutuel |
| `PredictionTreasury` | forecast/PredictionTreasury.sol | trésorerie des frais |
| `FeeMath` / `MarketMath` | forecast/libraries | bibliothèques mathématiques |
| `MockToken` | mocks/MockToken.sol | jeton de test |
| Uniswap V3 (vendored) | contracts/univ3 | arborescence tierce documentée au niveau du groupe |

Les interfaces (`IPredictionFactory`, `IPredictionMarket`, `IPredictionPool`,
`IPredictionTreasury`) et les types partagés sont documentés dans la version anglaise, au sein de leurs contrats.

## Architecture centrale

```text
   BridgeUSDT/BridgeBNB          PredictionFactory
        ▲                             │        └─createMarket2▶ clone EIP-1167
        │ mint/adminBurn              │ clones
   users ◀── Transfer ──── PredictionMarket   PredictionPool
                                   ▼                  ▼
                            trading CPMM/paris    paris/claims ──▶ Treasury
```

### Les deux moteurs de prédiction

Tous deux sont enregistrés dans la même fabrique et partagent les statuts du cycle de vie, la trésorerie et la surface d'événements :

| | ‏PredictionMarket (‏createMarket) | ‏PredictionPool (‏createMarket2) |
| --- | --- | --- |
| Modèle | AMM à produit constant sur réserves virtuelles | cagnotte parimutuelle |
| Instruments | parts ERC-1155 + parts LP | comptabilité directe des paris |
| Liquidité initiale | requise (création payable) | aucune (valeur jointe refusée) |
| Résolution anticipée | possible **avant** lockTime (hypothèse de confiance) | impossible — ‏`LockNotReached` |
| Frais | partage protocole/LP par transaction | un seul frais prélevé à la résolution |

## Modèle de permissions

| Contrat | Rôles | Pouvoirs critiques |
| --- | --- | --- |
| Jetons de pont | DEFAULT_ADMIN/MINTER/BURNER/PAUSER | frappe sans garantie, brûlure confiscatoire, pause globale, sauvetage |
| Fabrique Forecast | ADMIN_ROLE | créer des marchés (frais ≤ 10 %), résoudre/annuler tous les marchés, rediriger les trésoreries |
| Marchés | font confiance à leur controller (la fabrique) | cycle de vie uniquement via le relais de la fabrique |
| Trésorerie | propriétaire Ownable2Step | retirer tous les frais, changer le bénéficiaire |

Chaque module Ignition accorde le rôle admin au déployeur par défaut — migrez-les vers un multisig avant tout flux de valeur réel.

## Flux utilisateurs principaux

```text
Trader CPMM :  buy{value}(i,minOut,deadline) ─▶ frais ─▶ Treasury ; après MarketResolved(w) : redeem()
Parier Pool :  bet{value}(i) jusqu'à lockTime ─▶ resolve par l'admin ─▶ claim() proportionnel
Pont :         le relayer frappe à l'entrée ; BURNER brûle à la sortie
```

## Informations de déploiement enregistrées

Déployés en décembre 2026 (blocs 8156–8287), après le redémarrage de Nurachain sur une nouvelle genèse. Seules les adresses ci-dessous sont à jour : certaines anciennes hébergent désormais un autre contrat.

| Contrat | Réseau | Adresse |
| --- | --- | --- |
| BridgeUSDT | Nurachain 1020 | 0xeAF3361a86C22e9691283A30338b57cA95567207 |
| BridgeBNB | Nurachain 1020 | 0x578fACf1f6d7de0E78D59f405C2A53f387d94E93 |
| BridgeETH | Nurachain 1020 | 0x4BEf1c404e6BdE102d9FCeca678BD7471f3Fd0ba |
| BridgeBTC | Nurachain 1020 | 0x5891B71b6e18fB8A7d770f65A9060F76C7d2a166 |
| WNURA | Nurachain 1020 | 0x14Bd67b20d4CA05677B311830F85A2DFAE579eD2 |
| UniswapV3Factory | Nurachain 1020 | 0x38f606fd69dEF1F3F6C3E70290f48BF885a7776a |
| NFTDescriptor | Nurachain 1020 | 0xb002829401939969d6FCA4C7A2bB5b185A7B76Dc |
| NonfungibleTokenPositionDescriptor | Nurachain 1020 | 0xAbd9e45896BdABD2823e001022B3597A230eB8b2 |
| NonfungiblePositionManager | Nurachain 1020 | 0xc4814A17f50df52Cf5774448D253E7b4E81039ee |
| SwapRouter | Nurachain 1020 | 0x60126ad5df6eFcb8f744063b10f5B881886629d0 |
| QuoterV2 | Nurachain 1020 | 0x692420a1bba97c2953bE5255436c59a555C6c2CE |
| TickLens | Nurachain 1020 | 0xe5D168482F49A3089a58042c48Fd8f39e9466421 |
| ArcadeVault | Nurachain 1020 | 0x501c4684713b82Df167dEB7dF43322dfB52F6f4C |
| ArcadeShop | Nurachain 1020 | 0x9200c747508AAe7a973D3a8b90312d257079e906 |
| ArcadeTips | Nurachain 1020 | 0xE869e631465cf85ce0c96260a6651017c4A7612c |
| ArcadeMarkets | Nurachain 1020 | 0x2aE7d19e13555297BEE0E4824Fc8f7644dc4F6e7 |
| ArcadeDiamonds | Nurachain 1020 | 0x090E34A8974493f867C50CFBC1f1f338F67A17eC |
| PredictionFactory, PredictionMarket, PredictionPool, PredictionTreasury | Nurachain 1020 | non déployé depuis le redémarrage |
| Multicall3 | Nurachain 1020 | non déployé depuis le redémarrage |

## Sécurité transversale

- Aucun proxy ni mise à niveau : le comportement de tous les contrats est figé au déploiement.
- Les implémentations de clones appellent `_disableInitializers()` et l'initialisation est atomique avec la création.
- Les chemins monétaires suivent checks-effects-interactions avec verrous de réentrance en stockage.
- L'arrondi favorise toujours les cagnottes/trésorerie.
- Le risque permanent est la centralisation : résolution, frappe, pause et vidage se ramènent aux clés d'administration.

```text
Documentation completed.  (synthèse du système en français ; référence complète en anglais)

Missing documentation:    0
```
