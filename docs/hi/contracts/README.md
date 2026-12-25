# स्मार्ट कॉन्ट्रैक्ट सिस्टम — अवलोकन

> **English:** [`docs/contracts/README.md`](../../contracts/README.md) · **فارسی:** [`docs/fa/contracts/README.md`](../../fa/contracts/README.md)
> हर कॉन्ट्रैक्ट का विस्तृत दस्तावेज़ीकरण (फ़ंक्शन, इवेंट, एरर, सुरक्षा) अंग्रेज़ी में `docs/contracts/` में उपलब्ध है।

इस रिपॉज़िटरी के सभी कॉन्ट्रैक्ट्स का दस्तावेज़ीकरण, `contracts/` के वास्तविक सोर्स से तैयार। प्रत्येक first-party कॉन्ट्रैक्ट का पूरा फ़ाइल अंग्रेज़ी में है; यह पृष्ठ पूरे सिस्टम का सारांश है।

## कॉन्ट्रैक्ट सूची

| कॉन्ट्रैक्ट | फ़ाइल | प्रकार |
| --- | --- | --- |
| `BridgeToken` | contracts/token/BridgeToken.sol | एब्स्ट्रैक्ट ERC20 आधार |
| `BridgeUSDT` / `BridgeBNB` / `BridgeETH` / `BridgeBTC` | token/*.sol | ब्रिज टोकन (18 दशमलव) |
| `WNURA` | token/WNURA.sol | रैप्ड नेटिव कॉइन (WETH9) |
| `PredictionFactory` | forecast/PredictionFactory.sol | क्लोन फ़ैक्ट्री + रजिस्ट्री |
| `PredictionMarket` | forecast/PredictionMarket.sol | CPMM पूर्वानुमान बाज़ार (ERC-1155) |
| `PredictionPool` | forecast/PredictionPool.sol | पैरिम्युचुअल बाज़ार |
| `PredictionTreasury` | forecast/PredictionTreasury.sol | शुल्क कोष |
| `FeeMath` / `MarketMath` | forecast/libraries | गणित लाइब्रेरीज़ |
| `MockToken` | mocks/MockToken.sol | टेस्ट टोकन |
| Uniswap V3 (vendored) | contracts/univ3 | थर्ड-पार्टी ट्री, समूह-स्तर पर दस्तावेज़ित |

इंटरफेस (`IPredictionFactory`, `IPredictionMarket`, `IPredictionPool`,
`IPredictionTreasury`) और साझा प्रकार अंग्रेज़ी संस्करण में उनके कॉन्ट्रैक्ट्स के भीतर दस्तावेज़ित हैं।

## मुख्य आर्किटेक्चर

```text
   BridgeUSDT/BridgeBNB          PredictionFactory
        ▲                             │        └─createMarket2▶ EIP-1167 clone
        │ mint/adminBurn              │ clones
   users ◀── Transfer ──── PredictionMarket   PredictionPool
                                   ▼                  ▼
                            CPMM trading/bets     betting/claims ─▶ Treasury
```

### दो पूर्वानुमान इंजन

दोनों एक ही फ़ैक्ट्री में रजिस्टर होते हैं और lifecycle, ट्रेज़री व इवेंट सतह साझा करते हैं:

| | ‏PredictionMarket (‏createMarket) | ‏PredictionPool (‏createMarket2) |
| --- | --- | --- |
| मॉडल | आभासी रिज़र्व पर CPMM AMM | पैरिम्युचुअल पूल |
| उपकरण | ERC-1155 शेयर + LP शेयर | सीधी बेट लेखा |
| आरंभिक लिक्विडिटी | आवश्यक (payable निर्माण) | कोई नहीं (संलग्न मूल्य अस्वीकृत) |
| शीघ्र रिज़ॉल्यूशन | lockTime **से पहले** संभव (विश्वास का पूर्वाग्रह) | असंभव — ‏`LockNotReached` |
| शुल्क | प्रति ट्रेड protocol/LP विभाजन | resolve पर एकल हाउस शुल्क |

## अनुमति मॉडल

| कॉन्ट्रैक्ट | भूमिकाएँ | महत्वपूर्ण अधिकार |
| --- | --- | --- |
| ब्रिज टोकन | DEFAULT_ADMIN/MINTER/BURNER/PAUSER | बिना समर्थन मिंट, ज़ब्ती बर्न, वैश्विक पॉज़, रेस्क्यू |
| Forecast फ़ैक्ट्री | ADMIN_ROLE | बाज़ार बनाना (शुल्क ≤ 10%), सबका resolve/cancel, ट्रेज़री पुनर्निर्देशन |
| बाज़ार | controller (फ़ैक्ट्री) पर भरोसा | lifecycle केवल फ़ैक्ट्री रिले से |
| Treasury | Ownable2Step मालिक | सारे शुल्क निकालना, प्राप्तकर्ता बदलना |

प्रत्येक Ignition मॉड्यूल डिफ़ॉल्ट रूप से deployer को एडमिन भूमिका देता है — असली मूल्य से पहले multisig में ले जाएँ।

## मुख्य उपयोगकर्ता प्रवाह

```text
CPMM ट्रेड:    buy{value}(i,minOut,deadline) ─▶ fee ─▶ Treasury ; MarketResolved(w) के बाद: redeem()
Pool बेट:      bet{value}(i) lockTime तक ─▶ एडमिन resolve ─▶ claim() आनुपातिक
Bridge:        रिलेयर आने पर mint करता है; BURNER जाते समय burn करता है
```

## दर्ज डिप्लॉयमेंट जानकारी

दिसंबर 2026 में डिप्लॉय किए गए (ब्लॉक 8156–8287), Nurachain के नए genesis से दोबारा शुरू होने के बाद। केवल नीचे दिए गए पते मान्य हैं: कुछ पुराने पतों पर अब कोई दूसरा कॉन्ट्रैक्ट है।

| कॉन्ट्रैक्ट | नेटवर्क | पता |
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
| PredictionFactory, PredictionMarket, PredictionPool, PredictionTreasury | Nurachain 1020 | दोबारा शुरू होने के बाद डिप्लॉय नहीं हुआ |
| Multicall3 | Nurachain 1020 | दोबारा शुरू होने के बाद डिप्लॉय नहीं हुआ |

## समग्र सुरक्षा

- कहीं भी प्रॉक्सी/अपग्रेड नहीं: सभी कॉन्ट्रैक्ट का व्यवहार डिप्लॉयमेंट पर तय होता है।
- क्लोन implementations `_disableInitializers()` कॉल करते हैं; initialization निर्माण के साथ atomic है।
- पैसों के रास्ते checks-effects-interactions + storage आधारित reentrancy locks का पालन करते हैं।
- राउंडिंग हमेशा पूल/ट्रेज़री के पक्ष में।
- स्थायी जोखिम केंद्रीकरण है: resolution, minting, pause और drainage सब एडमिन कुंजियों तक आते हैं।

```text
Documentation completed.  (सिस्टम सारांश हिन्दी में; पूर्ण संदर्भ अंग्रेज़ी में)

Missing documentation:    0
```
