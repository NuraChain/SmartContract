# Sistema de Contratos Inteligentes — Visão Geral

> **English:** [`docs/contracts/README.md`](../../contracts/README.md) · **فارسی:** [`docs/fa/contracts/README.md`](../../fa/contracts/README.md)
> A documentação detalhada de cada contrato (funções, eventos, erros, segurança) está em inglês em `docs/contracts/`.

Documentação de todos os contratos do repositório, gerada a partir do código-fonte real em `contracts/`. Cada contrato próprio tem um arquivo completo em inglês; esta página resume o sistema inteiro.

## Índice de contratos

| Contrato | Arquivo | Tipo |
| --- | --- | --- |
| `BridgeToken` | contracts/token/BridgeToken.sol | base ERC20 abstrata |
| `BridgeUSDT` / `BridgeBNB` / `BridgeETH` / `BridgeBTC` | token/*.sol | tokens de ponte (18 decimais) |
| `WNURA` | token/WNURA.sol | nativo embrulhado (WETH9) |
| `PredictionFactory` | forecast/PredictionFactory.sol | fábrica de clones + registro |
| `PredictionMarket` | forecast/PredictionMarket.sol | mercado de previsão CPMM (ERC-1155) |
| `PredictionPool` | forecast/PredictionPool.sol | mercado parimutuel |
| `PredictionTreasury` | forecast/PredictionTreasury.sol | tesouraria de taxas |
| `FeeMath` / `MarketMath` | forecast/libraries | bibliotecas matemáticas |
| `MockToken` | mocks/MockToken.sol | token de teste |
| Uniswap V3 (vendored) | contracts/univ3 | árvore de terceiros documentada como grupo |

As interfaces (`IPredictionFactory`, `IPredictionMarket`, `IPredictionPool`,
`IPredictionTreasury`) e os tipos compartilhados estão documentados dentro dos contratos na versão inglesa.

## Arquitetura central

```text
   BridgeUSDT/BridgeBNB          PredictionFactory
        ▲                             │        └─createMarket2▶ clone EIP-1167
        │ mint/adminBurn              │ clones
   users ◀── Transfer ──── PredictionMarket   PredictionPool
                                   ▼                  ▼
                            trading CPMM/apostas  apostas/claims ─▶ Treasury
```

### Os dois motores de previsão

Ambos são registrados na mesma fábrica e compartilham estados, tesouraria e superfície de eventos:

| | ‏PredictionMarket (‏createMarket) | ‏PredictionPool (‏createMarket2) |
| --- | --- | --- |
| Modelo | AMM de produto constante sobre reservas virtuais | poço parimutuel |
| Instrumentos | participações ERC-1155 + LP | contabilidade direta de apostas |
| Liquidez inicial | exigida (criação payable) | nenhuma (rejeita valor anexado) |
| Resolução antecipada | possível **antes** de lockTime (pressuposto de confiança) | impossível — ‏`LockNotReached` |
| Taxas | divisão protocolo/LP por operação | uma taxa única ao resolver |

## Modelo de permissões

| Contrato | Papéis | Poderes críticos |
| --- | --- | --- |
| Tokens de ponte | DEFAULT_ADMIN/MINTER/BURNER/PAUSER | mint sem lastro, queima confiscatória, pausa global, resgate |
| Fábrica Forecast | ADMIN_ROLE | criar mercados (taxa ≤ 10%), resolver/cancelar todos, redirecionar tesourarias |
| Mercados | confiam no controller (fábrica) | ciclo de vida só via relé da fábrica |
| Tesouraria | dono Ownable2Step | sacar todas as taxas, mudar destinatário |

Cada módulo Ignition concede o papel admin ao implantador por padrão — mova-os para um multisig antes de valor real.

## Fluxos principais do usuário

```text
Operar CPMM:  buy{value}(i,minOut,deadline) ─▶ fee ─▶ Treasury ; após MarketResolved(w): redeem()
Apostar Pool: bet{value}(i) até lockTime ─▶ resolve do admin ─▶ claim() proporcional
Ponte:        o relayer faz mint na entrada; BURNER queima na saída
```

## Informações de implantação registradas

Implantados em dezembro de 2026 (blocos 8156–8287), após o relançamento da Nurachain com um novo gênesis. Somente os endereços abaixo são válidos: alguns antigos agora contêm outro contrato.

| Contrato | Rede | Endereço |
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
| PredictionFactory, PredictionMarket, PredictionPool, PredictionTreasury | Nurachain 1020 | não implantado desde o relançamento |
| Multicall3 | Nurachain 1020 | não implantado desde o relançamento |

## Segurança transversal

- Sem proxies nem upgrades: o comportamento de todos os contratos fica fixado na implantação.
- Implementações de clones chamam `_disableInitializers()`; inicialização é atômica com a criação.
- Caminhos de dinheiro usam checks-effects-interactions com travas de reentrância em storage.
- O arredondamento sempre favorece os poços/tesouraria.
- O risco permanente é centralização: resolução, cunhagem, pausa e drenagem reduzem-se a chaves de administrador.

```text
Documentation completed.  (resumo do sistema em português; referência completa em inglês)

Missing documentation:    0
```
