# BridgeUSDT

> نسخهٔ انگلیسی: [../../contracts/BridgeUSDT.md](../../contracts/BridgeUSDT.md)

## نمای کلی قرارداد

| ویژگی | مقدار |
| --- | --- |
| نام قرارداد | `BridgeUSDT` |
| فایل سولیدیتی | `contracts/token/BridgeUSDT.sol` |
| نسخهٔ سولیدیتی | `^0.8.28` (solc 0.8.28، cancun) |
| نوع قرارداد | توکن ERC20 واقعی |
| هدف | بازنمایی پل‌زدهٔ USDT روی Nurachain |
| ارتقاءپذیر / پروکسی | خیر / خیر |
| وراثت | [`BridgeToken`](BridgeToken.md) |

پوستهٔ باریک و مشخص: نام `"Bridge USDT"`، نماد `"USDT"`، **۱۸ رقم اعشار**؛ آدرس `admin`
را به سازندهٔ `BridgeToken` می‌دهد که هر چهار نقش را به او اعطا می‌کند. تمام رفتار در
[BridgeToken](BridgeToken.md) مستند شده.

```solidity
constructor(address admin) BridgeToken("Bridge USDT", "USDT", 18, admin) {}
```

## نکتهٔ اعشار (اهمیت اقتصادی)

۱۸ رقم با USDT روی **BNB Chain** مطابقت دارد. USDT روی اتریوم/ترون ۶ رقمی است؛ رله باید
هنگام ضرب مقادیر را در `1e12` ضرب کند وگرنه اعتبار ۱۰¹² برابر شارژ می‌شود.

## متغیرهای State / ثابت‌ها

چیزی از خودش ندارد؛ همه از `BridgeToken` ارث می‌رسد
(`MINTER_ROLE`, `BURNER_ROLE`, `PAUSER_ROLE`, ‏`_tokenDecimals = 18`).

## توابع

جز سازنده تابعی ندارد. API کامل = [`BridgeToken`](BridgeToken.md) + سطح استاندارد ERC20.

| تابع | Visibility | Mutability | دسترسی | هدف |
| --- | --- | --- | --- | --- |
| constructor(admin) | public | — | — | اعطای DEFAULT_ADMIN/MINTER/BURNER/PAUSER به `admin` |

## اطلاعات دیپلوی

- شبکه: Nurachain، شناسهٔ 1020
- آدرس: `0xeAF3361a86C22e9691283A30338b57cA95567207`
- اسکریپت دیپلوی: `ignition/modules/token.ts` (`npm run deploy:nurachain:token`)
- بلاک/تراکنش دیپلوی: 8159 / `0x84326e418e2f77d2fce9610bfa43b2fbbddd9c8673ee578bf864e7517be29428`

## یکپارچه‌سازی

ABI:‏ آرایهٔ `abi` در `artifacts/contracts/token/BridgeUSDT.sol/BridgeUSDT.json`. برای
جریان‌ها و رویدادها [BridgeToken](BridgeToken.md) را ببینید.
