# Sistema de Contratos Inteligentes — Resumen

> **English:** [`docs/contracts/README.md`](../../contracts/README.md) · **فارسی:** [`docs/fa/contracts/README.md`](../../fa/contracts/README.md)
> La documentación detallada de cada contrato (funciones, eventos, errores, seguridad) está en inglés en `docs/contracts/`.

Documentación de todos los contratos del repositorio, generada del código fuente real bajo `contracts/`. Cada contrato propio tiene su archivo completo en inglés; esta página resume todo el sistema.

## Índice de contratos

| Contrato | Archivo | Tipo |
| --- | --- | --- |
| `BridgeToken` | contracts/token/BridgeToken.sol | base abstracta ERC20 |
| `BridgeUSDT` / `BridgeBNB` / `BridgeETH` / `BridgeBTC` | token/*.sol | tokens puente (18 decimales) |
| `WNURA` | token/WNURA.sol | nativo envuelto (WETH9) |
| `PredictionFactory` | forecast/PredictionFactory.sol | fábrica de clones + registro |
| `PredictionMarket` | forecast/PredictionMarket.sol | mercado de predicción CPMM (ERC-1155) |
| `PredictionPool` | forecast/PredictionPool.sol | mercado parimutual |
| `PredictionTreasury` | forecast/PredictionTreasury.sol | tesorería de comisiones |
| `FeeMath` / `MarketMath` | forecast/libraries | librerías matemáticas |
| `MockToken` | mocks/MockToken.sol | token de prueba |
| Uniswap V3 (vendido) | contracts/univ3 | árbol de terceros documentado como grupo |

Las interfaces (`IPredictionFactory`, `IPredictionMarket`, `IPredictionPool`,
`IPredictionTreasury`) y los tipos compartidos están documentados dentro de sus contratos en la versión inglesa.

## Arquitectura central

```text
   BridgeUSDT/BridgeBNB          PredictionFactory
        ▲                             │        └─createMarket2▶ clon EIP-1167
        │ mint/adminBurn              │ clones
   users ◀── Transfer ──── PredictionMarket   PredictionPool
                                   ▼                  ▼
                            trading CPMM/apuestas  apuestas/reclamos
                          PredictionTreasury ──withdraw──▶ feeRecipient
```

### Los dos motores de predicción

Ambos se registran en la misma fábrica y comparten estados, tesorería y eventos:

| | ‏PredictionMarket (‏createMarket) | ‏PredictionPool (‏createMarket2) |
| --- | --- | --- |
| Modelo | AMM de producto constante sobre reservas virtuales | pozo parimutual |
| Instrumentos | participaciones ERC-1155 + LP | contabilidad directa de apuestas |
| Liquidez inicial | requerida (creación payable) | ninguna (rechaza valor adjunto) |
| Resolución anticipada | posible **antes** de lockTime (supuesto de confianza) | imposible — ‏`LockNotReached` |
| Comisiones | reparto protocolo/LP por operación | una sola comisión al resolver |

## Modelo de permisos

| Contrato | Roles | Poderes críticos |
| --- | --- | --- |
| Tokens puente | DEFAULT_ADMIN/MINTER/BURNER/PAUSER | acuñar sin respaldo, quemar arbitrario, pausa global, rescate |
| Fábrica Forecast | ADMIN_ROLE | crear mercados (comisión ≤ 10 %), resolver/cancelar todos, redirigir tesoros |
| Mercados | confían en su controller (la fábrica) | ciclo de vida solo vía la fábrica |
| Tesorería | dueño Ownable2Step | retirar todas las comisiones, cambiar destinatario |

Cada módulo de Ignition otorga el rol admin al desplegador por defecto — muévelos a un multisig antes de valor real.

## Flujos principales de usuario

```text
Operar CPMM:  buy{value}(i,minOut,deadline) ─▶ fee ─▶ Treasury ; tras MarketResolved(w): redeem()
Apostar Pool: bet{value}(i) hasta lockTime ─▶ resolve del admin ─▶ claim() proporcional
Puente:       el relayer acuña en entrada; BURNER quema en salida
```

## Información de despliegue registrada

Desplegados en diciembre de 2026 (bloques 8156–8287), tras el relanzamiento de Nurachain con un génesis nuevo. Solo las direcciones de abajo están vigentes: algunas antiguas contienen ahora otro contrato.

| Contrato | Red | Dirección |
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
| PredictionFactory, PredictionMarket, PredictionPool, PredictionTreasury | Nurachain 1020 | sin desplegar desde el relanzamiento |
| Multicall3 | Nurachain 1020 | sin desplegar desde el relanzamiento |

## Seguridad transversal

- Sin proxies ni actualizaciones: el comportamiento de todos los contratos queda fijado al desplegar.
- Las implementaciones de clones llaman `_disableInitializers()`; la inicialización es atómica con la creación.
- Rutas de dinero con checks-effects-interactions y cerrojos de reentrancia en almacenamiento.
- El redondeo siempre favorece a los pozos/tesorería.
- El riesgo permanente es la centralización: resolución, acuñación, pausa y drenaje reducen a claves de administrador.

```text
Documentation completed.  (resumen del sistema en español; referencia completa en inglés)

Missing documentation:    0
```
