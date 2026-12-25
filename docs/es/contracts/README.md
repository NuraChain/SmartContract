# Sistema de Contratos Inteligentes — Resumen

> **English:** [`docs/contracts/README.md`](../../contracts/README.md) · **فارسی:** [`docs/fa/contracts/README.md`](../../fa/contracts/README.md)
> La documentación detallada de cada contrato (funciones, eventos, errores, seguridad) está en inglés en `docs/contracts/`.

Documentación de todos los contratos del repositorio, generada del código fuente real bajo `contracts/`. Cada contrato propio tiene su archivo completo en inglés; esta página resume todo el sistema.

## Índice de contratos

| Contrato | Archivo | Tipo |
| --- | --- | --- |
| `BridgeToken` | contracts/token/BridgeToken.sol | base abstracta ERC20 |
| `BridgeUSDT` / `BridgeBNB` / `BridgeETH` / `BridgeBTC` | token/*.sol | tokens puente (18 decimales) |
| `Airdrop` | airdrop/Airdrop.sol | reparto de moneda nativa firmado con EIP-712 |
| `PredictionFactory` | forecast/PredictionFactory.sol | fábrica de clones + registro |
| `PredictionMarket` | forecast/PredictionMarket.sol | mercado de predicción CPMM (ERC-1155) |
| `PredictionPool` | forecast/PredictionPool.sol | mercado parimutual |
| `PredictionTreasury` | forecast/PredictionTreasury.sol | tesorería de comisiones |
| `FeeMath` / `MarketMath` | forecast/libraries | librerías matemáticas |
| `WNURA` | token/WNURA.sol | nativo envuelto (WETH9) |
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
| Airdrop | DEFAULT_ADMIN/PAUSER/SIGNER | drenar, reprecificar, pausar; el firmante decide la elegibilidad |
| Fábrica Forecast | ADMIN_ROLE | crear mercados (comisión ≤ 10 %), resolver/cancelar todos, redirigir tesoros |
| Mercados | confían en su controller (la fábrica) | ciclo de vida solo vía la fábrica |
| Tesorería | dueño Ownable2Step | retirar todas las comisiones, cambiar destinatario |

Cada módulo de Ignition otorga el rol admin al desplegador por defecto — muévelos a un multisig antes de valor real.

## Flujos principales de usuario

```text
Operar CPMM:  buy{value}(i,minOut,deadline) ─▶ fee ─▶ Treasury ; tras MarketResolved(w): redeem()
Apostar Pool: bet{value}(i) hasta lockTime ─▶ resolve del admin ─▶ claim() proporcional
Puente:       el relayer acuña en entrada; BURNER quema en salida
Airdrop:      el backend firma Claim(account,deadline) ─▶ getReward() ─▶ pago nativo
```

## Información de despliegue registrada

| Contrato | Red | Dirección |
| --- | --- | --- |
| BridgeUSDT | Nurachain 1020 | 0x4E0DB0B1Da408faF5637202CF48b0bc7733bE6dC |
| BridgeBNB | Nurachain 1020 | 0xD4221Ad9772BF5bA7423a044bBBEe6af2154A5Fc |
| WNURA | Nurachain 1020 | 0xf0a4eC07916feBa4432121Ed5969887D9b939cD0 |
| Multicall3 | Nurachain 1020 | 0xf58884FCf45d8F5Cc8A73c618D23EB27b732CA24 |
| PredictionFactory | Nurachain 1020 | 0xf0Af7cb99605Ec40F217Dd9c80AF4AF8F86e21c0 |
| PredictionMarket (implementación; los mercados son clones) | Nurachain 1020 | 0x5b24628a7bB7d9c7c091650A1737ab94Cc9496b3 |
| PredictionPool (implementación; los pools son clones) | Nurachain 1020 | 0x18e35954D826565AD7E1d0bB95c743c883fB9aaf |
| PredictionTreasury | Nurachain 1020 | 0x785090fF1b50EaB9943284FF835eD67a9ea617Ba |
| resto | Nurachain 1020 | No consta en el repositorio — se registra al desplegar |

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
