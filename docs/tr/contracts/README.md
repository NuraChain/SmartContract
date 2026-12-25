# Akıllı Sözleşme Sistemi — Genel Bakış

> **English:** [`docs/contracts/README.md`](../../contracts/README.md) · **فارسی:** [`docs/fa/contracts/README.md`](../../fa/contracts/README.md)
> Her sözleşmenin ayrıntılı dokümantasyonu (fonksiyonlar, olaylar, hatalar, güvenlik) İngilizce olarak `docs/contracts/` içindedir.

Depodaki tüm sözleşmelerin belgeleri, `contracts/` altındaki gerçek kaynaktan üretildi. Her birinci taraf sözleşmenin eksiksiz İngilizce dosyası vardır; bu sayfa tüm sistemin özetidir.

## Sözleşme dizini

| Sözleşme | Dosya | Tür |
| --- | --- | --- |
| `BridgeToken` | contracts/token/BridgeToken.so­l | soyut ERC20 tabanı |
| `BridgeUSDT` / `BridgeBNB` / `BridgeETH` / `BridgeBTC` | token/*.sol | köprü tokenları (18 ondalık) |
| `WNURA` | token/WNURA.sol | sarmalanmış yerel coin (WETH9) |
| `PredictionFactory` | forecast/PredictionFactory.sol | klon fabrikası + kayıt defteri |
| `PredictionMarket` | forecast/PredictionMarket.sol | CPMM tahmin piyasası (ERC-1155) |
| `PredictionPool` | forecast/PredictionPool.sol | parimütüel piyasa |
| `PredictionTreasury` | forecast/PredictionTreasury.sol | komisyon hazinesi |
| `FeeMath` / `MarketMath` | forecast/libraries | matematik kütüphaneleri |
| `MockToken` | mocks/MockToken.sol | test tokeni |
| Uniswap V3 (vendored) | contracts/univ3 | grup düzeyinde belgelenmiş üçüncü taraf ağacı |

Arayüzler (`IPredictionFactory`, `IPredictionMarket`, `IPredictionPool`,
`IPredictionTreasury`) ve paylaşılan tipler İngilizce sürümde kendi sözleşmeleri içinde belgelenmiştir.

## Çekirdek mimari

```text
   BridgeUSDT/BridgeBNB          PredictionFactory
        ▲                             │        └─createMarket2▶ EIP-1167 klonu
        │ mint/adminBurn              │ clones
   users ◀── Transfer ──── PredictionMarket   PredictionPool
                                   ▼                  ▼
                            CPMM alım-satım/bahis  bahis/talep ──▶ Treasury
```

### İki tahmin motoru

İkisi de aynı fabrikada kayıtlıdır; yaşam-döngüsü durumlarını, hazineyi ve olay yüzeyini paylaşır:

| | ‏PredictionMarket (‏createMarket) | ‏PredictionPool (‏createMarket2) |
| --- | --- | --- |
| Model | Sanal rezervler üzerinde sabit çarpım AMM | parimütüel havuz |
| Araçlar | ERC-1155 payları + LP payları | doğrudan bahis muhasebesi |
| Başlangıç likiditesi | gerekli (payable oluşturma) | yok (eklenen değer reddedilir) |
| Erken çözüm | lockTime'dan **önce** mümkün (güven varsayımı) | imkânsız — ‏`LockNotReached` |
| Komisyonlar | işlem başına protokol/LP bölüşümü | çözümde tek seferlik ev sahibi komisyonu |

## Yetki modeli

| Sözleşme | Roller | Kritik yetkiler |
| --- | --- | --- |
| Köprü tokenları | DEFAULT_ADMIN/MINTER/BURNER/PAUSER | karşılıksız mint, el koyma yanması, genel duraklatma, kurtarma |
| Forecast fabrikası | ADMIN_ROLE | piyasa oluşturmak (komisyon ≤ %10), hepsini çözmek/iptal etmek, hazineyi yönlendirmek |
| Piyasalar | controller'larına (fabrika) güvenir | yaşam döngüsü yalnızca fabrika rölesi üzerinden |
| Hazine | Ownable2Step sahibi | tüm komisyonları çekmek, alıcıyı değiştirmek |

Her Ignition modülü varsayılan olarak admin rolünü dağıtana verir — gerçek değer akmadan multisig'e taşıyın.

## Ana kullanıcı akışları

```text
CPMM işlemi:  buy{value}(i,minOut,deadline) ─▶ fee ─▶ Treasury ; MarketResolved(w) sonrası: redeem()
Pool bahsi:   bet{value}(i) lockTime'a kadar ─▶ admin resolve ─▶ claim() oransal
Köprü:        relay girişte mint yapar; BURNER çıkışta yakar
```

## Kayıtlı dağıtım bilgileri

Nurachain yeni bir genesis ile yeniden başlatıldıktan sonra Aralık 2026'da dağıtıldı (bloklar 8156–8287). Yalnızca aşağıdaki adresler günceldir: bazı eski adreslerde artık başka bir sözleşme var.

| Sözleşme | Ağ | Adres |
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
| PredictionFactory, PredictionMarket, PredictionPool, PredictionTreasury | Nurachain 1020 | yeniden başlatmadan beri dağıtılmadı |
| Multicall3 | Nurachain 1020 | yeniden başlatmadan beri dağıtılmadı |

## Bütünsel güvenlik

- Hiçbir yerde proxy/yükseltme yok: tüm sözleşmelerin davranışı dağıtımda kesinleşir.
- Klon uygulamaları `_disableInitializers()` çağırır; başlatma, oluşturmayla atomiktir.
- Para yolları checks-effects-interactions + storage tabanlı reentrancy kilitleri kullanır.
- Yuvarlama her zaman havuzlar/hazine lehinedir.
- Kalıcı risk merkeziyetsizlik değil merkezileşmedir: çözüm, mint, duraklatma ve boşaltma yönetici anahtarlarına dayanır.

```text
Documentation completed.  (sistem özeti Türkçe; eksiksiz referans İngilizce)

Missing documentation:    0
```
