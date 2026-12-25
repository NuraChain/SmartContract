# Система смарт-контрактов — Обзор

> **English:** [`docs/contracts/README.md`](../../contracts/README.md) · **فارسی:** [`docs/fa/contracts/README.md`](../../fa/contracts/README.md)
> Подробная документация по каждому контракту (функции, события, ошибки, безопасность) доступна на английском в `docs/contracts/`.

Документация по всем контрактам репозитория, созданная на основе фактического исходного кода в `contracts/`. Для каждого собственного контракта есть полный файл на английском; эта страница — сводка всей системы.

## Индекс контрактов

| Контракт | Файл | Тип |
| --- | --- | --- |
| `BridgeToken` | contracts/token/BridgeToken.sol | абстрактная база ERC20 |
| `BridgeUSDT` / `BridgeBNB` / `BridgeETH` / `BridgeBTC` | token/*.sol | мостовые токены (18 знаков) |
| `WNURA` | token/WNURA.sol | обёртка нативной монеты (WETH9) |
| `PredictionFactory` | forecast/PredictionFactory.sol | фабрика клонов + реестр |
| `PredictionMarket` | forecast/PredictionMarket.sol | рынок предсказаний CPMM (ERC-1155) |
| `PredictionPool` | forecast/PredictionPool.sol | пари-мютуэль рынок |
| `PredictionTreasury` | forecast/PredictionTreasury.sol | казначейство комиссий |
| `FeeMath` / `MarketMath` | forecast/libraries | математические библиотеки |
| `MockToken` | mocks/MockToken.sol | тестовый токен |
| Uniswap V3 (vendored) | contracts/univ3 | стороннее дерево, описано на уровне группы |

Интерфейсы (`IPredictionFactory`, `IPredictionMarket`, `IPredictionPool`,
`IPredictionTreasury`) и общие типы задокументированы в английской версии внутри соответствующих контрактов.

## Основная архитектура

```text
   BridgeUSDT/BridgeBNB          PredictionFactory
        ▲                             │        └─createMarket2▶ клон EIP-1167
        │ mint/adminBurn              │ clones
   users ◀── Transfer ──── PredictionMarket   PredictionPool
                                   ▼                  ▼
                            торговля CPMM/ставки  ставки/claims ─▶ Treasury
```

### Два движка предсказаний

Оба регистрируются в одной фабрике и разделяют статусы жизненного цикла, казначейство и поверхность событий:

| | ‏PredictionMarket (‏createMarket) | ‏PredictionPool (‏createMarket2) |
| --- | --- | --- |
| Модель | AMM постоянного произведения на виртуальных резервах | пул пари-мютуэль |
| Инструменты | доли ERC-1155 + доли LP | прямой учёт ставок |
| Начальная ликвидность | требуется (payable создание) | отсутствует (прикреплённое значение отклоняется) |
| Досрочное разрешение | возможно **до** lockTime (предположение доверия) | невозможно — ‏`LockNotReached` |
| Комиссии | разделение протокол/LP с каждой сделки | единая комиссия при разрешении |

## Модель разрешений

| Контракт | Роли | Критичные полномочия |
| --- | --- | --- |
| Мостовые токены | DEFAULT_ADMIN/MINTER/BURNER/PAUSER | эмиссия без обеспечения, конфискационное сжигание, глобальная пауза, спасение |
| Фабрика Forecast | ADMIN_ROLE | создание рынков (комиссия ≤ 10%), разрешение/отмена всех, перенаправление казначейств |
| Рынки | доверяют controller (фабрика) | жизненный цикл только через релей фабрики |
| Казначейство | владелец Ownable2Step | вывод всех комиссий, смена получателя |

Каждый модуль Ignition по умолчанию выдаёт роль администратора деплойеру — переведите их на multisig до реальных средств.

## Основные пользовательские сценарии

```text
Торговля CPMM: buy{value}(i,minOut,deadline) ─▶ fee ─▶ Treasury ; после MarketResolved(w): redeem()
Ставка Pool:   bet{value}(i) до lockTime ─▶ resolve админом ─▶ claim() пропорционально
Мост:          релей минтит на входе; BURNER сжигает на выходе
```

## Записанные данные деплоя

Развёрнуты в декабре 2026 года (блоки 8156–8287), после перезапуска Nurachain с новым генезисом. Актуальны только адреса ниже: по некоторым старым адресам теперь находится другой контракт.

| Контракт | Сеть | Адрес |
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
| PredictionFactory, PredictionMarket, PredictionPool, PredictionTreasury | Nurachain 1020 | не развёрнут после перезапуска |
| Multicall3 | Nurachain 1020 | не развёрнут после перезапуска |

## Сквозной уровень безопасности

- Прокси и обновлений нет нигде: поведение всех контрактов фиксируется при деплое.
- Реализации клонов вызывают `_disableInitializers()`; инициализация атомарна с созданием.
- Денежные пути следуют checks-effects-interactions со storage-блокировками от реентерабельности.
- Округление всегда в пользу пулов/казначейства.
- Постоянный риск — централизация: разрешение, эмиссия, пауза и слив сведены к ключам администратора.

```text
Documentation completed.  (обзор системы на русском; полная справка на английском)

Missing documentation:    0
```
