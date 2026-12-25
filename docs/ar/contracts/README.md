# نظام العقود الذكية — نظرة عامة

> **English:** [`docs/contracts/README.md`](../../contracts/README.md) · **فارسی:** [`docs/fa/contracts/README.md`](../../fa/contracts/README.md)
> الوثائق التفصيلية لكل عقد (الدوال، الأحداث، الأخطاء، الأمان) متوفرة بالإنجليزية في `docs/contracts/`.

توثيق لكل عقود هذا المستودع، مُولَّد من الشيفرة المصدرية الفعلية تحت `contracts/`.
العقود من الطرف الأول لكل منها ملف مستقل بالإنجليزية؛ هذه الصفحة ملخص شامل للنظام كله.

## فهرس العقود

| العقد | الملف | النوع |
| --- | --- | --- |
| `BridgeToken` | ‏contracts/token/BridgeToken.sol | أساس ERC20 مجرّد (abstract) |
| `BridgeUSDT` / `BridgeBNB` / `BridgeETH` / `BridgeBTC` | token/*.sol | رموز ممثلة للجسر (18 رقمًا عشريًا) |
| `WNURA` | token/WNURA.sol | العملة الأصلية المغلّفة (WETH9) |
| `PredictionFactory` | forecast/PredictionFactory.sol | مصنع استنساخ + سجل |
| `PredictionMarket` | forecast/PredictionMarket.sol | سوق تنبؤ CPMM (‏ERC-1155) |
| `PredictionPool` | forecast/PredictionPool.sol | سوق تنبؤ باريموتيول |
| `PredictionTreasury` | forecast/PredictionTreasury.sol | خزانة الرسوم |
| `FeeMath` / `MarketMath` | forecast/libraries | مكتبات رياضية |
| `MockToken` | mocks/MockToken.sol | رمز تجريبي للاختبار |
| Uniswap V3 (مُورَّد) | contracts/univ3 | شجرة طرف ثالث موثقة كمجموعة |

الواجهات (`IPredictionFactory`, `IPredictionMarket`, `IPredictionPool`,
`IPredictionTreasury`) والأنواع المشتركة (`MarketKind`, `MarketStatus`,
`MarketParams`, `MarketRecord`) موثقة داخل عقودها في النسخة الإنجليزية.

## البنية الأساسية

```text
   BridgeUSDT/BridgeBNB          PredictionFactory
        ▲                             │        └─createMarket2▶ EIP-1167 clone
        │ mint/adminBurn              │ clones
   users ◀── Transfer ──── PredictionMarket   PredictionPool
                                   ▼                  ▼
                            CPMM trading/bets     betting/claims
                                   ▼
                          PredictionTreasury ──withdraw──▶ feeRecipient
```

### محركا التنبؤ

كلاهما مسجل في سجل واحد ويشتركان في حالات الدورة الحياتية والخزينة وسطح الأحداث:

| | ‏PredictionMarket (‏createMarket) | ‏PredictionPool (‏createMarket2) |
| --- | --- | --- |
| النموذج | AMM بمنتج ثابت على احتياطيات افتراضية | مجمّع باريموتيول |
| الأدوات | حصص ERC-1155 + حصص مزوّدي السيولة | محاسبة رهانات مباشرة |
| سيولة أولية | مطلوبة (إنشاء payable) | لا شيء (رفض القيمة المرفقة) |
| الحل المبكر | ممكن **قبل** lockTime (فرض ثقة) | مستحيل — ‏`LockNotReached` |
| الرسوم | تقسيم بروتوكول/LP لكل صفقة | رسم منزل واحد عند الحل |

## نموذج الصلاحيات

| العقد | الأدوار | صلاحيات حرجة |
| --- | --- | --- |
| رموز الجسر | DEFAULT_ADMIN/MINTER/BURNER/PAUSER | ضرب بلا دعم، إحراق مصادَر، إيقاف شامل، إنقاذ |
| مصنع Forecast | ADMIN_ROLE | إنشاء الأسواق (رسوم ≤ 10%)، حل/إلغاء كل سوق، تغيير الخزينة |
| الأسواق | تثق بـ controller (المصنع) | دورة الحياة عبر رلي المصنع فقط |
| Treasury | مالك Ownable2Step | سحب كل الرسوم، تغيير المستلم |

تمنح كل وحدة نشر Ignition أدوار المسؤول للمُنشر افتراضيًا — انقلها إلى multisig قبل أي قيمة حقيقية.

## تدفقات المستخدم الرئيسية

```text
تداول CPMM:  buy{value}(i,minOut,deadline) ─▶ رسوم ─▶ Treasury ؛ بعد MarketResolved(w): redeem()
رهان Pool:   bet{value}(i) حتى lockTime ─▶ حل الأدمين ─▶ claim() تناسبيًا للفائزين
الجسر:       الرلّي يضرب عند الإيداع؛ BURNER يحرق عند الخروج
```

## معلومات النشر المسجلة

نُشرت في ديسمبر 2026 (الكتل 8156–8287) بعد إعادة إطلاق Nurachain من genesis جديد. العناوين أدناه وحدها هي الحالية: بعض العناوين القديمة تحمل الآن عقدًا آخر.

| العقد | الشبكة | العنوان |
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
| PredictionFactory, PredictionMarket, PredictionPool, PredictionTreasury | Nurachain 1020 | لم يُنشر منذ إعادة الإطلاق |
| Multicall3 | Nurachain 1020 | لم يُنشر منذ إعادة الإطلاق |

## الأمان الشامل

- لا بروكسيات ولا ترقيات في أي مكان؛ السلوك يتحدد عند النشر.
- تطبيقات الاستنساخ تستدعي `_disableInitializers()` والتهيئة ذرّية مع الإنشاء.
- مسارات الأموال تتبع checks-effects-interactions مع أقفال reentrancy قائمة على التخزين.
- التقريب دائمًا لمصلحة المجمعات/الخزينة.
- الخطر الدائم هو المركزية: الحل والسك والإيقاف والتصفية كلها تعود لمفاتيح الأدمن.

```text
Documentation completed.  (ملخص النظام بالعربية؛ المرجع الكامل بالإنجليزية)

Missing documentation:    0
```
