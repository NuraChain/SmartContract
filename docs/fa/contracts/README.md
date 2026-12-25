# سیستم قراردادهای هوشمند — نمای کلی

> نسخهٔ انگلیسی: [../../contracts/README.md](../../contracts/README.md)

مستندسازی همهٔ قراردادهای این مخزن، تولیدشده از سورس واقعی زیر `contracts/`.
برای هر قرارداد first-party یک فایل مستقل؛ کتابخانه‌ها، ماک‌ها و کد وندور در فایل‌های
جدا پوشش داده شده‌اند.

## فهرست اسناد

| سند | قرارداد | فایل | نوع |
| --- | --- | --- | --- |
| [BridgeToken.md](BridgeToken.md) | ‏`BridgeToken` | ‏token/BridgeToken.sol | پایهٔ abstract ERC20 |
| [BridgeUSDT.md](BridgeUSDT.md) | ‏`BridgeUSDT` | token/BridgeUSDT.sol | توکن ERC20 |
| [BridgeBNB.md](BridgeBNB.md) | ‏`BridgeBNB` | token/BridgeBNB.sol | توکن ERC20 |
| [BridgeETH.md](BridgeETH.md) | ‏`BridgeETH` | token/BridgeETH.sol | توکن ERC20 |
| [BridgeBTC.md](BridgeBTC.md) | ‏`BridgeBTC` | token/BridgeBTC.sol | توکن ERC20 |
| [WNURA.md](WNURA.md) | ‏`WNURA` | token/WNURA.sol | wrapped-native |
| [PredictionFactory.md](PredictionFactory.md) | ‏`PredictionFactory` | forecast/PredictionFactory.sol | کارخانهٔ کلون + رجیستری |
| [PredictionMarket.md](PredictionMarket.md) | ‏`PredictionMarket` | forecast/PredictionMarket.sol | بازار CPMM (ERC-1155) |
| [PredictionPool.md](PredictionPool.md) | ‏`PredictionPool` | forecast/PredictionPool.sol | بازار پاری‌موچل |
| [PredictionTreasury.md](PredictionTreasury.md) | ‏`PredictionTreasury` | forecast/PredictionTreasury.sol | مخزن کارمزد |
| [FeeMath.md](FeeMath.md) / [MarketMath.md](MarketMath.md) | کتابخانه‌ها | forecast/libraries | library |
| [MockToken.md](MockToken.md) | ‏`MockToken` | mocks/MockToken.sol | توکن dev/test |
| [TestAndVendoredContracts.md](TestAndVendoredContracts.md) | ماک‌ها + یونی‌سواپ V3 | various | تستی/vendored |

اینترفیس‌ها (`IPredictionFactory`, `IPredictionMarket`, `IPredictionPool`,
`IPredictionTreasury`) داخل بخش *Interfaces* قراردادهای پیاده‌ساز
مستند شده‌اند. انواع مشترک: ‏`PredictionTypes.sol` (‏`MarketKind`، ‏`MarketStatus`،
‏`MarketParams`، ‏`MarketRecord`)، ‏`PredictionErrors.sol` و `PredictionEvents.sol`
(اعلام سطح فایل — یک نقطهٔ اعلام، topicهای یکسان در همهٔ قراردادها).

## معماری هسته

```text
 گروه Bridge                    گروه Forecast
 ───────────                    ─────────────
 رله(minter/burner)             ADMIN_ROLE
      │                               │
 BridgeUSDT/BridgeBNB        PredictionFactory
      ▲                            │        └─createMarket2▶ کلون EIP-1167
      │ mint/adminBurn             │ ساخت کلون‌های EIP-1167
      │                       PredictionMarket  PredictionPool
 کاربران ◀──────── Transfer ──────────│──────────────────│
                                      ▼                  ▼
                              معامله CPMM/شرط‌بندی    شرط‌بندی/claim
                                      │ کارمزد پروتکل/خانه
                                      ▼
                                PredictionTreasury ──withdraw──▶ feeRecipient
```

### دو موتور پیش‌بینی

هر دو در یک رجیستری ثبت می‌شوند و سطل وضعیت، لوله‌کشی خزانه و سطح رویداد مشترک دارند:

| | ‏createMarket ← PredictionMarket | createMarket2 ← PredictionPool |
| --- | --- | --- |
| مدل | AMM با توان ثابت روی رزروهای مجازی | استخر پاری‌موچل |
| ابزار | سهام ERC-1155 + سهام LP | حسابداری سادهٔ شرط |
| نقدینگی اولیه | لازم (payable) | ندارد (الصاق ارزش revert می‌شود) |
| حل زودهنگام | ممکن **قبل از** lockTime (فرض اعتماد) | ناممکن — ‏`LockNotReached` |
| کارمزد | تفکیک پروتکل/LP به‌ازای هر معامله | یک کارمزد خانه از کل استخر هنگام resolve |

## نمودار وابستگی

```text
PredictionFactory
├── Clones, AccessControl, EnumerableSet (OZ)
├── PredictionMarket (implementation، clone می‌شود)
│   ├── ERC1155Supply/Initializable (OZ upgradeable)
│   ├── MarketMath, FeeMath
│   ├── IPredictionTreasury ──▶ PredictionTreasury
│   └── PredictionTypes/Events/Errors
└── PredictionPool (implementation، clone می‌شود)
    ├── Initializable (OZ upgradeable)
    ├── FeeMath
    ├── IPredictionTreasury ──▶ PredictionTreasury
    └── PredictionTypes/Events/Errors

BridgeUSDT / BridgeBNB ──▶ BridgeToken ──▶ استک OZ ERC20
WNURA (مستقل)، MockToken ──▶ OZ ERC20 (تست)
```

## مدل دسترسی (سراسری)

| قرارداد | نقش‌ها | اختیارات بحرانی |
| --- | --- | --- |
| توکن‌های پل | DEFAULT_ADMIN/MINTER/BURNER/PAUSER | ضرب بدون پشتوانه، سوزاندن مصادره‌ای، pause سراسری، sweep |
| کارخانهٔ Forecast | ADMIN_ROLE + مالک + امضاکننده‌های حل | ساخت بازار (کارمزد ≤ ۱۰٪)، cancel، تغییر خزانه‌ها؛ حل نیازمند حد نصاب N-از-M (مثلاً ۳ از ۵)؛ مالک می‌تواند مجموعه را عوض کند |
| بازارها | به controller (کارخانه) اعتماد دارند | چرخهٔ حیات فقط از طریق رلهٔ کارخانه |
| Treasury | مالک Ownable2Step | برداشت همهٔ کارمزدها، تغییر گیرنده |

سیم‌کشی دیپلوی: هر ماژول Ignition نقش ادمین را پیش‌فرض به دیپلوی‌کننده می‌دهد — پیش از
جریان ارزش واقعی به multisig منتقل شود.

## جریان‌های اصلی کاربر

```text
معامله در بازار CPMM:
  buy{value}(i,minOut,deadline) ─▶ cut ─▶ Treasury ؛ پس از MarketResolved(w): redeem()

شرط‌بندی در بازار استخر:
  bet{value}(i) تا lockTime ─▶ حد نصاب امضاکننده‌ها (مثلاً ۳ از ۵) confirmResolution می‌زند ─▶ claim() تناسبی برندگان

پل ورود/خروج:
  رله روی ورود mint می‌کند؛ BURNER روی خروج می‌سوزاند
```

## اطلاعات دیپلوی ثبت‌شده

در دسامبر ۲۰۲۶ (بلاک‌های 8156–8287) و پس از راه‌اندازی دوبارهٔ Nurachain با genesis جدید دیپلوی شده‌اند.
فقط آدرس‌های زیر معتبرند: روی بعضی از آدرس‌های قدیمی اکنون قرارداد دیگری قرار دارد.

| قرارداد | شبکه | آدرس |
| --- | --- | --- |
| BridgeUSDT | Nurachain 1020 | ‏0xeAF3361a86C22e9691283A30338b57cA95567207 |
| BridgeBNB | Nurachain 1020 | ‏0x578fACf1f6d7de0E78D59f405C2A53f387d94E93 |
| BridgeETH | Nurachain 1020 | ‏0x4BEf1c404e6BdE102d9FCeca678BD7471f3Fd0ba |
| BridgeBTC | Nurachain 1020 | ‏0x5891B71b6e18fB8A7d770f65A9060F76C7d2a166 |
| WNURA | Nurachain 1020 | ‏0x14Bd67b20d4CA05677B311830F85A2DFAE579eD2 |
| UniswapV3Factory | Nurachain 1020 | ‏0x38f606fd69dEF1F3F6C3E70290f48BF885a7776a |
| NFTDescriptor | Nurachain 1020 | ‏0xb002829401939969d6FCA4C7A2bB5b185A7B76Dc |
| NonfungibleTokenPositionDescriptor | Nurachain 1020 | ‏0xAbd9e45896BdABD2823e001022B3597A230eB8b2 |
| NonfungiblePositionManager | Nurachain 1020 | ‏0xc4814A17f50df52Cf5774448D253E7b4E81039ee |
| SwapRouter | Nurachain 1020 | ‏0x60126ad5df6eFcb8f744063b10f5B881886629d0 |
| QuoterV2 | Nurachain 1020 | ‏0x692420a1bba97c2953bE5255436c59a555C6c2CE |
| TickLens | Nurachain 1020 | ‏0xe5D168482F49A3089a58042c48Fd8f39e9466421 |
| ArcadeVault | Nurachain 1020 | ‏0x501c4684713b82Df167dEB7dF43322dfB52F6f4C |
| ArcadeShop | Nurachain 1020 | ‏0x9200c747508AAe7a973D3a8b90312d257079e906 |
| ArcadeTips | Nurachain 1020 | ‏0xE869e631465cf85ce0c96260a6651017c4A7612c |
| ArcadeMarkets | Nurachain 1020 | ‏0x2aE7d19e13555297BEE0E4824Fc8f7644dc4F6e7 |
| ArcadeDiamonds | Nurachain 1020 | ‏0x090E34A8974493f867C50CFBC1f1f338F67A17eC |
| PredictionFactory, PredictionMarket, PredictionPool, PredictionTreasury | Nurachain 1020 | پس از راه‌اندازی دوباره هنوز دیپلوی نشده |
| Multicall3 | Nurachain 1020 | پس از راه‌اندازی دوباره هنوز دیپلوی نشده |

## امنیت سراسری

- هیچ‌جا پروکسی/ارتقاء وجود ندارد: رفتار همهٔ قراردادها هنگام دیپلوی قطعی می‌شود.
- پیاده‌سازی‌های کلون `_disableInitializers()` دارند و initialize هم‌تراکنش با ساخت است.
- مسیرهای پولی CEI + قفل reentrancy مبتنی بر storage.
- گرد کردن همیشه به نفع استخرها/خزانه است.
- ریسک ماندگار تمرکز است: حل، ضرب، توقف و تخلیه همگی به کلیدهای ادمین می‌رسند.

## گزارش راستی‌آزمایی

اسکن کامل `.sol`ها، اینترفیس‌ها، کتابخانه‌ها، ماک‌ها، ماژول‌های Ignition و ABIها انجام شد.
همهٔ واحدهای first-party مستند شدند؛ درخت Uniswap V3 در سطح گروه با ارجاع منشأ پوشش
داده شد.

```text
Documentation completed.  (نسخهٔ فارسی، ترجمهٔ وفادار از اسناد انگلیسی)

Missing documentation:    0
```
