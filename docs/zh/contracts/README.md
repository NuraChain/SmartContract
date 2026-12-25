# 智能合约系统 — 总览

> **English:** [`docs/contracts/README.md`](../../contracts/README.md) · **فارسی:** [`docs/fa/contracts/README.md`](../../fa/contracts/README.md)
> 每个合约的详细文档（函数、事件、错误、安全分析）以英文存放在 `docs/contracts/`。

本文档基于 `contracts/` 下的实际源码生成，覆盖仓库中的所有合约。每个一方合约在英文目录中都有完整独立文件；本页是整个系统的概要。

## 合约索引

| 合约 | 文件 | 类型 |
| --- | --- | --- |
| `BridgeToken` | contracts/token/BridgeToken.sol | 抽象 ERC20 基类 |
| `BridgeUSDT` / `BridgeBNB` / `BridgeETH` / `BridgeBTC` | token/*.sol | 跨链桥代币（18 位小数） |
| `WNURA` | token/WNURA.sol | 原生币封装 (WETH9) |
| `PredictionFactory` | forecast/PredictionFactory.sol | 克隆工厂 + 注册表 |
| `PredictionMarket` | forecast/PredictionMarket.sol | CPMM 预测市场 (ERC-1155) |
| `PredictionPool` | forecast/PredictionPool.sol | 帕里穆彻尔预测市场 |
| `PredictionTreasury` | forecast/PredictionTreasury.sol | 手续费金库 |
| `FeeMath` / `MarketMath` | forecast/libraries | 数学库 |
| `MockToken` | mocks/MockToken.sol | 测试代币 |
| Uniswap V3（第三方引入） | contracts/univ3 | 以组为单位记录的外部代码树 |

接口（`IPredictionFactory`、`IPredictionMarket`、`IPredictionPool`、
`IPredictionTreasury`）与共享类型已在英文版的对应合约文档中说明。

## 核心架构

```text
   BridgeUSDT/BridgeBNB          PredictionFactory
        ▲                             │        └─createMarket2▶ EIP-1167 克隆
        │ mint/adminBurn              │ clones
   users ◀── Transfer ──── PredictionMarket   PredictionPool
                                   ▼                  ▼
                            CPMM 交易/投注        投注/领取 ─▶ Treasury
```

### 两种预测引擎

二者注册于同一工厂，共享生命周期状态、金库与事件面：

| | ‏PredictionMarket（createMarket） | ‏PredictionPool（createMarket2） |
| --- | --- | --- |
| 模型 | 基于虚拟储备的恒定乘积 AMM | 帕里穆彻尔奖池 |
| 工具 | ERC-1155 结果份额 + LP 份额 | 直接下注记账 |
| 初始流动性 | 需要（payable 创建） | 无（拒绝附带价值） |
| 提前结算 | 可在 lockTime **之前**（信任假设） | 不可能 — ‏`LockNotReached` |
| 费用 | 每笔交易按 协议/LP 分成 | 结算时一次性抽成 |

## 权限模型

| 合约 | 角色 | 关键权限 |
| --- | --- | --- |
| 桥接代币 | DEFAULT_ADMIN/MINTER/BURNER/PAUSER | 无支撑增发、没收性销毁、全局暂停、救援转移 |
| Forecast 工厂 | ADMIN_ROLE | 创建市场（费率 ≤ 10%）、结算/取消全部市场、重定向金库 |
| 各市场 | 信任其 controller（工厂） | 生命周期仅能经工厂中继 |
| Treasury | Ownable2Step 所有者 | 提取全部手续费、更换收款人 |

每个 Ignition 模块默认把管理员角色授予部署者 — 在承载真实价值前请迁移到多签钱包。

## 主要用户流程

```text
CPMM 交易：   buy{value}(i,minOut,deadline) ─▶ fee ─▶ Treasury ；MarketResolved(w) 后：redeem()
奖池下注：    bet{value}(i) 直至 lockTime ─▶ 管理员 resolve ─▶ 获胜者 claim() 按比例分配
跨链桥：      中继者在入金时 mint；BURNER 在出金时 burn
```

## 已记录的部署信息

2026 年 12 月部署（区块 8156–8287），在 Nurachain 以新的创世区块重新启动之后。仅以下地址有效：部分旧地址现在是其他合约。

| 合约 | 网络 | 地址 |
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
| PredictionFactory, PredictionMarket, PredictionPool, PredictionTreasury | Nurachain 1020 | 重新启动后尚未部署 |
| Multicall3 | Nurachain 1020 | 重新启动后尚未部署 |

## 整体安全态势

- 全库无代理/升级机制：所有合约的行为在部署时固定。
- 克隆实现调用 `_disableInitializers()`，初始化与创建原子完成。
- 资金路径遵循 checks-effects-interactions 并使用存储型重入锁。
- 舍入始终有利于资金池/金库。
- 持续存在的风险是中心化：结算、增发、暂停与提现最终都归结于管理员密钥。

```text
Documentation completed.  （中文为系统概要；完整参考见英文文档）

Missing documentation:    0
```
