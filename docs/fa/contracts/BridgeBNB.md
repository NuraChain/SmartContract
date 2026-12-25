# BridgeBNB

> نسخهٔ انگلیسی: [../../contracts/BridgeBNB.md](../../contracts/BridgeBNB.md)

## نمای کلی قرارداد

| ویژگی | مقدار |
| --- | --- |
| نام قرارداد | `BridgeBNB` |
| فایل سولیدیتی | `contracts/token/BridgeBNB.sol` |
| نسخهٔ سولیدیتی | `^0.8.28` (solc 0.8.28، cancun) |
| نوع قرارداد | توکن ERC20 واقعی |
| هدف | بازنمایی پل‌زدهٔ BNB روی Nurachain |
| ارتقاءپذیر / پروکسی | خیر / خیر |
| وراثت | [`BridgeToken`](BridgeToken.md) |

پوستهٔ باریک و مشخص: نام `"Bridge BNB"`، نماد `"BNB"`، **۱۸ رقم اعشار** (هم‌تراز با BNB
بومی)؛ همهٔ رفتار از [`BridgeToken`](BridgeToken.md) می‌آید.

```solidity
constructor(address admin) BridgeToken("Bridge BNB", "BNB", 18, admin) {}
```

## توابع

تابع اضافه‌ای ندارد. API کامل = [`BridgeToken`](BridgeToken.md) + سطح استاندارد ERC20.

| تابع | Visibility | Mutability | دسترسی | هدف |
| --- | --- | --- | --- | --- |
| constructor(admin) | public | — | — | اعطای DEFAULT_ADMIN/MINTER/BURNER/PAUSER به `admin` |

## اطلاعات دیپلوی

- شبکه: Nurachain، شناسهٔ 1020
- آدرس: `0x578fACf1f6d7de0E78D59f405C2A53f387d94E93`
- اسکریپت دیپلوی: `ignition/modules/token.ts`
- بلاک/تراکنش دیپلوی: 8156 / `0x5bce5324a5abdc1634b44a246e8b644a2b3beb97dbfe3a2c86b28016d0016c76`

## یکپارچه‌سازی

ABI:‏ آرایهٔ `abi` در `artifacts/contracts/token/BridgeBNB.sol/BridgeBNB.json`.
