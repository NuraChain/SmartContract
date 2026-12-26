import { expect } from "chai";
import { network } from "hardhat";

import bazicheModule from "../../ignition/modules/baziche.ts";
import bazicheShopModule from "../../ignition/modules/bazicheshop.ts";
import bazicheTipsModule from "../../ignition/modules/bazichetips.ts";
import bazicheMarketsModule from "../../ignition/modules/bazichemarkets.ts";
import bazicheDiamondsModule from "../../ignition/modules/bazichediamonds.ts";
import tokenModule from "../../ignition/modules/token.ts";
import univ3Module from "../../ignition/modules/univ3.ts";

const { ethers, ignition } = await network.getOrCreate();

/** ArcadeDiamonds, deployed by its own module first, whose address the vault, the shop, the gifts and the markets are given. */
async function deployDiamonds() {
  const { diamonds } = await ignition.deploy(bazicheDiamondsModule);

  return diamonds.getAddress();
}

/**
 * Deployment smoke tests: every Ignition module is actually deployed to the in-process
 * chain and the result inspected.
 *
 * These are the only tests that exercise ignition/modules/**. Everything else in the suite
 * deploys contracts directly with `ethers.deployContract`, which means a module could name a
 * contract that no longer exists, pass constructor arguments in the wrong order, or lose a
 * parameter, and the whole suite would still be green — the mistake would surface on a real
 * network, after gas had been spent.
 *
 * @dev These deploy for real, so they are slower than the unit tests. Deliberately so: a
 *      module is a deployment plan, and the only honest way to test a plan is to run it.
 */

describe("ignition modules", () => {
  describe("token", () => {
    it("deploys every bridged token with the deployer as admin", async () => {
      const [deployer] = await ethers.getSigners();
      const { bridgeUSDT, bridgeBNB, bridgeETH, bridgeBTC } = await ignition.deploy(tokenModule);
      const tokens = { USDT: bridgeUSDT, BNB: bridgeBNB, ETH: bridgeETH, BTC: bridgeBTC };

      for (const [symbol, token] of Object.entries(tokens)) {
        expect(await token.name()).to.equal(`Bridge ${symbol}`);
        expect(await token.symbol()).to.equal(symbol);
        expect(await token.decimals()).to.equal(18n);
      }

      // Every role lands on one address, which is what the module's docs promise.
      for (const token of Object.values(tokens)) {
        for (const role of [
          await token.DEFAULT_ADMIN_ROLE(),
          await token.MINTER_ROLE(),
          await token.BURNER_ROLE(),
          await token.PAUSER_ROLE(),
        ]) {
          expect(await token.hasRole(role, deployer.address)).to.equal(true);
        }
      }
    });

    it("routes the admin parameter through to the roles", async () => {
      const [, other] = await ethers.getSigners();
      const { bridgeUSDT } = await ignition.deploy(tokenModule, {
        parameters: { token: { admin: other.address } },
      });

      const adminRole = await bridgeUSDT.DEFAULT_ADMIN_ROLE();
      expect(await bridgeUSDT.hasRole(adminRole, other.address)).to.equal(true);
    });

    it("deploys a working WNURA beside the bridged tokens", async () => {
      const [deployer] = await ethers.getSigners();
      const { wnura } = await ignition.deploy(tokenModule);

      expect(await wnura.name()).to.equal("Wrapped NURA");
      expect(await wnura.symbol()).to.equal("WNURA");
      expect(await wnura.decimals()).to.equal(18n);

      await wnura["deposit()"]({ value: 1n });
      expect(await wnura.balanceOf(deployer.address)).to.equal(1n);
    });
  });

  describe("univ3", () => {
    it("deploys the whole periphery pointing at one factory and one WNURA", async () => {
      const [deployer] = await ethers.getSigners();
      const wnura = await ethers.deployContract("WNURA", deployer);
      const wnuraAddress = await wnura.getAddress();

      const { factory, positionManager, swapRouter, quoter, tickLens, descriptor } =
        await ignition.deploy(univ3Module, {
          parameters: { univ3: { wnura: wnuraAddress } },
        });

      const factoryAddress = await factory.getAddress();

      expect(await positionManager.factory()).to.equal(factoryAddress);
      expect(await swapRouter.factory()).to.equal(factoryAddress);
      expect(await quoter.factory()).to.equal(factoryAddress);

      expect(await positionManager.WETH9()).to.equal(wnuraAddress);
      expect(await swapRouter.WETH9()).to.equal(wnuraAddress);

      expect(await factory.owner()).to.equal(deployer.address);
      expect(await tickLens.getAddress()).to.properAddress;
      expect(await descriptor.WETH9()).to.equal(wnuraAddress);
    });

    it("enables the canonical fee tiers and their tick spacings", async () => {
      const { factory } = await ignition.deploy(univ3Module);

      for (const [fee, spacing] of [
        [100n, 1n],
        [500n, 10n],
        [3000n, 60n],
        [10000n, 200n],
      ]) {
        expect(await factory.feeAmountTickSpacing(fee), `fee ${fee}`).to.equal(spacing);
      }
    });
  });

  describe("baziche", () => {
    it("deploys the vault with a 5% fee, a 1,000 Diamonds ceiling, three days to reclaim and the deployer as referee", async () => {
      const [deployer] = await ethers.getSigners();
      const diamonds = await deployDiamonds();
      const deployed = await ignition.deploy(bazicheModule, { parameters: { baziche: { diamonds } } });
      const { vault } = deployed;

      expect(Object.keys(deployed)).to.deep.equal(["vault"]);
      expect(await vault.diamonds()).to.equal(diamonds);
      expect(await vault.fee()).to.equal(500n);
      expect(await vault.maxStake()).to.equal(1_000n * 10n ** 18n);
      expect(await vault.reclaimAfter()).to.equal(3n * 24n * 3600n);
      expect(await vault.hasRole(await vault.DEFAULT_ADMIN_ROLE(), deployer.address)).to.equal(true);
      expect(await vault.hasRole(await vault.PAUSER_ROLE(), deployer.address)).to.equal(true);
      expect(await vault.hasRole(await vault.REFEREE_ROLE(), deployer.address)).to.equal(true);
    });

    it("carries the vault's Diamonds, admin, referee, fee, ceiling and reclaim delay through to the constructor", async () => {
      const [deployer, admin, referee] = await ethers.getSigners();
      const diamonds = await deployDiamonds();
      const { vault } = await ignition.deploy(bazicheModule, {
        parameters: {
          baziche: {
            diamonds,
            admin: admin.address,
            referee: referee.address,
            fee: 250,
            maxStake: 50n * 10n ** 18n,
            reclaimAfter: 24 * 3600,
          },
        },
      });

      expect(await vault.diamonds()).to.equal(diamonds);
      expect(await vault.fee()).to.equal(250n);
      expect(await vault.maxStake()).to.equal(50n * 10n ** 18n);
      expect(await vault.reclaimAfter()).to.equal(24n * 3600n);
      expect(await vault.hasRole(await vault.DEFAULT_ADMIN_ROLE(), admin.address)).to.equal(true);
      expect(await vault.hasRole(await vault.REFEREE_ROLE(), referee.address)).to.equal(true);
      expect(await vault.hasRole(await vault.REFEREE_ROLE(), deployer.address)).to.equal(false);
      expect(await vault.hasRole(await vault.DEFAULT_ADMIN_ROLE(), deployer.address)).to.equal(false);
    });
  });

  describe("bazicheshop", () => {
    it("deploys the shop alone, with a tenth of a sale to inviters and the deployer as admin and seller", async () => {
      const [deployer] = await ethers.getSigners();
      const diamonds = await deployDiamonds();
      const deployed = await ignition.deploy(bazicheShopModule, { parameters: { bazicheshop: { diamonds } } });
      const { shop } = deployed;

      expect(Object.keys(deployed)).to.deep.equal(["shop"]);
      expect(await shop.diamonds()).to.equal(diamonds);
      expect(await shop.referralBps()).to.equal(1_000n);
      expect(await shop.seller()).to.equal(deployer.address);
      expect(await shop.hasRole(await shop.DEFAULT_ADMIN_ROLE(), deployer.address)).to.equal(true);
      expect(await shop.hasRole(await shop.PAUSER_ROLE(), deployer.address)).to.equal(true);
      expect(await shop.hasRole(await shop.SELLER_ROLE(), deployer.address)).to.equal(true);
    });

    it("carries the Diamonds, the admin, the seller and the inviters' share through to the constructor", async () => {
      const [deployer, admin, seller] = await ethers.getSigners();
      const diamonds = await deployDiamonds();
      const { shop } = await ignition.deploy(bazicheShopModule, {
        parameters: { bazicheshop: { diamonds, admin: admin.address, seller: seller.address, referralBps: 3_000 } },
      });

      expect(await shop.diamonds()).to.equal(diamonds);
      expect(await shop.referralBps()).to.equal(3_000n);
      expect(await shop.seller()).to.equal(seller.address);
      expect(await shop.hasRole(await shop.DEFAULT_ADMIN_ROLE(), admin.address)).to.equal(true);
      expect(await shop.hasRole(await shop.SELLER_ROLE(), seller.address)).to.equal(true);
      expect(await shop.hasRole(await shop.SELLER_ROLE(), deployer.address)).to.equal(false);
      expect(await shop.hasRole(await shop.DEFAULT_ADMIN_ROLE(), deployer.address)).to.equal(false);
    });
  });

  describe("bazichetips", () => {
    it("deploys the gifts' contract alone, with the deployer as its owner", async () => {
      const [deployer] = await ethers.getSigners();
      const diamonds = await deployDiamonds();
      const deployed = await ignition.deploy(bazicheTipsModule, { parameters: { bazichetips: { diamonds } } });
      const { tips } = deployed;

      expect(Object.keys(deployed)).to.deep.equal(["tips"]);
      expect(await tips.diamonds()).to.equal(diamonds);
      expect(await tips.defaultAdmin()).to.equal(deployer.address);
      expect(await tips.hasRole(await tips.PAUSER_ROLE(), deployer.address)).to.equal(true);
    });

    it("carries the Diamonds and the owner through to the constructor", async () => {
      const [deployer, admin] = await ethers.getSigners();
      const diamonds = await deployDiamonds();
      const { tips } = await ignition.deploy(bazicheTipsModule, { parameters: { bazichetips: { diamonds, admin: admin.address } } });

      expect(await tips.diamonds()).to.equal(diamonds);
      expect(await tips.defaultAdmin()).to.equal(admin.address);
      expect(await tips.hasRole(await tips.PAUSER_ROLE(), admin.address)).to.equal(true);
      expect(await tips.hasRole(await tips.PAUSER_ROLE(), deployer.address)).to.equal(false);
    });
  });

  describe("bazichemarkets", () => {
    it("deploys the markets alone, with the deployer as their owner and operator", async () => {
      const [deployer] = await ethers.getSigners();
      const diamonds = await deployDiamonds();
      const deployed = await ignition.deploy(bazicheMarketsModule, { parameters: { bazichemarkets: { diamonds } } });
      const { markets } = deployed;

      expect(Object.keys(deployed)).to.deep.equal(["markets"]);
      expect(await markets.diamonds()).to.equal(diamonds);
      expect(await markets.defaultAdmin()).to.equal(deployer.address);
      expect(await markets.operator()).to.equal(deployer.address);
      expect(await markets.disputeWindow()).to.equal(900n);
      expect(await markets.hasRole(await markets.PAUSER_ROLE(), deployer.address)).to.equal(true);
      expect(await markets.hasRole(await markets.OPERATOR_ROLE(), deployer.address)).to.equal(true);
    });

    it("carries the Diamonds, the owner, the operator and the dispute window through to the constructor", async () => {
      const [deployer, admin, operator] = await ethers.getSigners();
      const diamonds = await deployDiamonds();
      const { markets } = await ignition.deploy(bazicheMarketsModule, {
        parameters: { bazichemarkets: { diamonds, admin: admin.address, operator: operator.address, disputeWindow: 0 } },
      });

      expect(await markets.diamonds()).to.equal(diamonds);
      expect(await markets.defaultAdmin()).to.equal(admin.address);
      expect(await markets.operator()).to.equal(operator.address);
      expect(await markets.disputeWindow()).to.equal(0n);
      expect(await markets.hasRole(await markets.PAUSER_ROLE(), admin.address)).to.equal(true);
      expect(await markets.hasRole(await markets.OPERATOR_ROLE(), operator.address)).to.equal(true);
      expect(await markets.hasRole(await markets.OPERATOR_ROLE(), deployer.address)).to.equal(false);
      expect(await markets.hasRole(await markets.DEFAULT_ADMIN_ROLE(), deployer.address)).to.equal(false);
    });
  });

  describe("bazichediamonds", () => {
    it("deploys the diamonds alone, owned by the deployer, with nothing minted", async () => {
      const [deployer] = await ethers.getSigners();
      const deployed = await ignition.deploy(bazicheDiamondsModule);
      const { diamonds } = deployed;

      expect(Object.keys(deployed)).to.deep.equal(["diamonds"]);
      expect(await diamonds.owner()).to.equal(deployer.address);
      expect(await diamonds.totalSupply()).to.equal(0n);
      expect(await diamonds.symbol()).to.equal("BD");
    });

    it("carries the owner through to the constructor", async () => {
      const [deployer, owner] = await ethers.getSigners();
      const { diamonds } = await ignition.deploy(bazicheDiamondsModule, { parameters: { bazichediamonds: { owner: owner.address } } });

      expect(await diamonds.owner()).to.equal(owner.address);
      // Ignition sends from the first account, so this mint is the deployer's.
      await expect(diamonds.mint(deployer.address, 1n))
        .to.be.revertedWithCustomError(diamonds, "OwnableUnauthorizedAccount")
        .withArgs(deployer.address);
    });

    it("has to be deployed first: the four that take its address deploy nothing without one", async () => {
      for (const [name, module] of Object.entries({
        baziche: bazicheModule,
        bazicheshop: bazicheShopModule,
        bazichetips: bazicheTipsModule,
        bazichemarkets: bazicheMarketsModule,
      })) {
        const failure = await ignition.deploy(module as typeof bazicheTipsModule).then(
          () => undefined,
          (error: unknown) => String(error),
        );
        expect(failure, name).to.match(/parameter 'diamonds'/i);
      }
    });
  });
});
