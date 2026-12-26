import { expect } from "chai";
import hre, { network } from "hardhat";

import { cancelPayment, signPayment } from "./diamonds.ts";

const { ethers, networkHelpers } = await network.getOrCreate();
const { loadFixture, time } = networkHelpers;

/** Coverage instruments the bytecode, so gas measured under it says nothing about the deployed contract. */
const measuring = hre.globalOptions.coverage !== true;

const AMOUNT = ethers.parseEther("5");
const PURSE = ethers.parseEther("100");

const idOf = (label: string) => ethers.id(`donation:${label}`);

/** A deadline nobody here reaches. */
const FAR = 2n ** 63n;

type Signer = Awaited<ReturnType<typeof ethers.getSigners>>[number];

/** What a gift is, as its giver signs it: `by` is who signs, when that is not the giver. */
type Gift = { from: string; to: string; amount?: bigint; deadline?: bigint; by?: Signer };

// Fixtures must be named module-scope functions: loadFixture keys its snapshot on the
// function reference, so an inline arrow would re-run the setup every time instead of
// reverting to a snapshot.

/** The giver and the outsider hold PURSE Diamonds each. `server` stands for Arcade's, which sends what others sign. */
async function deploy() {
  const [admin, giver, player, outsider, next, server] = await ethers.getSigners();
  const diamonds = await ethers.deployContract("ArcadeDiamonds", [admin.address], admin);
  const tips = await ethers.deployContract("ArcadeTips", [await diamonds.getAddress(), admin.address], admin);
  for (const holder of [giver, outsider]) {
    await diamonds.mint(holder.address, PURSE);
  }

  return { diamonds, tips, admin, giver, player, outsider, next, server };
}

type Ctx = Awaited<ReturnType<typeof deploy>>;

async function latest() {
  const block = await ethers.provider.getBlock("latest");
  return BigInt(block!.timestamp);
}

/** The giver's signature over one gift, as the Arcade server asks for it. */
async function signGift(ctx: Ctx, by: Signer, label: string, gift: Gift) {
  return signPayment(ctx.diamonds, gift.by ?? by, {
    from: gift.from,
    to: await ctx.tips.getAddress(),
    value: gift.amount ?? AMOUNT,
    validBefore: gift.deadline ?? FAR,
    nonce: await ctx.tips.nonceOf(idOf(label), gift.to),
  });
}

/** `giver` signs one gift and the server sends it. */
async function give(ctx: Ctx, giver: Signer, label: string, to: string, change: Partial<Gift> = {}) {
  const gift = { from: giver.address, to, ...change };
  const signature = await signGift(ctx, giver, label, gift);

  return ctx.tips.connect(ctx.server).tip(gift.from, idOf(label), gift.to, gift.amount ?? AMOUNT, gift.deadline ?? FAR, signature);
}

describe("ArcadeTips", () => {
  describe("deployment", () => {
    it("names the Diamonds it passes on, and gives the owner the pause and nothing else to hold", async () => {
      const { diamonds, tips, admin } = await loadFixture(deploy);

      expect(await tips.diamonds()).to.equal(await diamonds.getAddress());
      expect(await tips.defaultAdmin()).to.equal(admin.address);
      expect(await tips.hasRole(await tips.PAUSER_ROLE(), admin.address)).to.equal(true);
      expect(await tips.paused()).to.equal(false);
      expect(await diamonds.balanceOf(await tips.getAddress())).to.equal(0n);
    });

    it("refuses a zero owner, and no Diamonds", async () => {
      const { diamonds, admin } = await loadFixture(deploy);
      const factory = await ethers.getContractFactory("ArcadeTips");

      await expect(factory.deploy(await diamonds.getAddress(), ethers.ZeroAddress))
        .to.be.revertedWithCustomError(factory, "AccessControlInvalidDefaultAdmin")
        .withArgs(ethers.ZeroAddress);
      await expect(factory.deploy(ethers.ZeroAddress, admin.address)).to.be.revertedWithCustomError(factory, "ZeroAddress");
    });
  });

  describe("giving", () => {
    it("sends the whole gift to the player in the same call, whoever sends it, and keeps a record of it", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, tips, giver, player, server } = ctx;
      const nura = await ethers.provider.getBalance(giver.address);

      const tx = await give(ctx, giver, "first", player.address);

      await expect(tx).to.emit(tips, "Tipped").withArgs(giver.address, idOf("first"), player.address, AMOUNT);
      await expect(tx).to.changeTokenBalances(ethers, diamonds, [giver, player, server, tips], [-AMOUNT, AMOUNT, 0n, 0n]);
      expect(await ethers.provider.getBalance(giver.address), "a giver pays no NURA").to.equal(nura);

      const record = await tips.tipOf(giver.address, idOf("first"));
      expect(record.to).to.equal(player.address);
      expect(record.amount).to.equal(AMOUNT);
      expect(record.givenAt).to.equal(await latest());
    });

    it("knows nothing of an id nobody used", async () => {
      const { tips, giver } = await loadFixture(deploy);
      const record = await tips.tipOf(giver.address, idOf("never"));

      expect(record.to).to.equal(ethers.ZeroAddress);
      expect(record.amount).to.equal(0n);
      expect(record.givenAt).to.equal(0n);
    });

    it("takes the smallest gift there is, and many gifts to one player under ids of their own", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, tips, giver, player } = ctx;

      await give(ctx, giver, "one unit", player.address, { amount: 1n });
      await give(ctx, giver, "another", player.address);

      expect(await diamonds.balanceOf(player.address)).to.equal(AMOUNT + 1n);
      expect((await tips.tipOf(giver.address, idOf("one unit"))).amount).to.equal(1n);
      expect((await tips.tipOf(giver.address, idOf("another"))).amount).to.equal(AMOUNT);
    });

    it("takes a gift from a contract wallet its owner signed for, recorded under the wallet, and none a stranger did", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, tips, admin, giver, player, outsider } = ctx;
      const wallet = await ethers.deployContract("ContractWallet", [giver.address], admin);
      const from = await wallet.getAddress();
      await diamonds.mint(from, AMOUNT);

      await expect(give(ctx, giver, "from a contract", player.address, { from, by: outsider }))
        .to.be.revertedWithCustomError(diamonds, "InvalidAuthorization")
        .withArgs(from);
      await expect(give(ctx, giver, "from a contract", player.address, { from }))
        .to.emit(tips, "Tipped")
        .withArgs(from, idOf("from a contract"), player.address, AMOUNT);

      expect((await tips.tipOf(from, idOf("from a contract"))).amount).to.equal(AMOUNT);
      expect(await diamonds.balanceOf(from)).to.equal(0n);
      expect(await diamonds.balanceOf(player.address)).to.equal(AMOUNT);
    });

    describe("refusals", () => {
      it("refuses nobody, oneself and nothing, and moves nothing", async () => {
        const ctx = await loadFixture(deploy);
        const { diamonds, tips, giver, player } = ctx;

        await expect(give(ctx, giver, "nobody", ethers.ZeroAddress)).to.be.revertedWithCustomError(tips, "ZeroAddress");
        await expect(give(ctx, giver, "self", giver.address)).to.be.revertedWithCustomError(tips, "SelfTip");
        await expect(give(ctx, giver, "empty", player.address, { amount: 0n })).to.be.revertedWithCustomError(tips, "ZeroAmount");

        expect(await diamonds.balanceOf(giver.address)).to.equal(PURSE);
        expect((await tips.tipOf(giver.address, idOf("empty"))).to).to.equal(ethers.ZeroAddress);
      });

      it("refuses a gift the giver's wallet does not cover, and records nothing", async () => {
        const ctx = await loadFixture(deploy);
        const { diamonds, tips, giver, player } = ctx;

        await expect(give(ctx, giver, "too much", player.address, { amount: PURSE + 1n }))
          .to.be.revertedWithCustomError(diamonds, "ERC20InsufficientBalance")
          .withArgs(giver.address, PURSE, PURSE + 1n);

        expect((await tips.tipOf(giver.address, idOf("too much"))).to).to.equal(ethers.ZeroAddress);
      });

      it("pays an id once a giver, whoever it would go to the second time", async () => {
        const ctx = await loadFixture(deploy);
        const { diamonds, tips, giver, player, outsider } = ctx;
        await give(ctx, giver, "once", player.address);

        await expect(give(ctx, giver, "once", player.address))
          .to.be.revertedWithCustomError(tips, "TipUsed")
          .withArgs(giver.address, idOf("once"));
        await expect(give(ctx, giver, "once", outsider.address, { amount: 1n }))
          .to.be.revertedWithCustomError(tips, "TipUsed")
          .withArgs(giver.address, idOf("once"));

        expect((await tips.tipOf(giver.address, idOf("once"))).amount).to.equal(AMOUNT);
        expect(await diamonds.balanceOf(giver.address)).to.equal(PURSE - AMOUNT);
      });

      it("lets nobody spend a giver's id first: the same id from another wallet is that wallet's", async () => {
        const ctx = await loadFixture(deploy);
        const { tips, giver, player, outsider } = ctx;

        await give(ctx, outsider, "watched for", player.address, { amount: 1n });
        await expect(give(ctx, giver, "watched for", player.address))
          .to.emit(tips, "Tipped")
          .withArgs(giver.address, idOf("watched for"), player.address, AMOUNT);

        expect((await tips.tipOf(giver.address, idOf("watched for"))).amount).to.equal(AMOUNT);
        expect((await tips.tipOf(outsider.address, idOf("watched for"))).amount).to.equal(1n);
      });

      it("takes a call in the last second before its deadline, and refuses it at the deadline and after", async () => {
        const ctx = await loadFixture(deploy);
        const { tips, giver, player } = ctx;
        const deadline = (await latest()) + 100n;

        await time.setNextBlockTimestamp(deadline - 1n);
        await expect(give(ctx, giver, "in time", player.address, { deadline })).to.emit(tips, "Tipped");

        for (const at of [deadline, deadline + 1n]) {
          await time.setNextBlockTimestamp(at);
          await expect(give(ctx, giver, "too late", player.address, { deadline }))
            .to.be.revertedWithCustomError(tips, "TipExpired")
            .withArgs(giver.address, idOf("too late"), deadline);
        }

        expect((await tips.tipOf(giver.address, idOf("too late"))).to).to.equal(ethers.ZeroAddress);
      });

      it("takes no NURA at all, sent plainly or with a gift", async () => {
        const ctx = await loadFixture(deploy);
        const { tips, giver } = ctx;

        await expect(giver.sendTransaction({ to: await tips.getAddress(), value: AMOUNT })).to.be.revert(ethers);
        expect(tips.interface.getFunction("tip").payable).to.equal(false);
        expect(await ethers.provider.getBalance(await tips.getAddress())).to.equal(0n);
      });
    });

    describe("the giver's signature", () => {
      it("moves nobody's Diamonds but the signer's own", async () => {
        const ctx = await loadFixture(deploy);
        const { diamonds, giver, player, outsider } = ctx;

        await expect(give(ctx, outsider, "in the giver's name", player.address, { from: giver.address }))
          .to.be.revertedWithCustomError(diamonds, "InvalidAuthorization")
          .withArgs(giver.address);
        expect(await diamonds.balanceOf(giver.address)).to.equal(PURSE);
      });

      it("is good for its own gift alone: no other id, player, amount or deadline", async () => {
        const ctx = await loadFixture(deploy);
        const { diamonds, tips, giver, player, outsider, server } = ctx;
        const signed = { id: idOf("signed"), to: player.address, amount: AMOUNT, deadline: FAR };
        const signature = await signGift(ctx, giver, "signed", { from: giver.address, to: player.address });

        const changes: [string, Partial<typeof signed>][] = [
          ["id", { id: idOf("other") }],
          ["player", { to: outsider.address }],
          ["amount", { amount: AMOUNT + 1n }],
          ["a smaller amount", { amount: AMOUNT - 1n }],
          ["deadline", { deadline: FAR + 1n }],
        ];
        for (const [what, change] of changes) {
          const sent = { ...signed, ...change };
          await expect(tips.connect(server).tip(giver.address, sent.id, sent.to, sent.amount, sent.deadline, signature), what)
            .to.be.revertedWithCustomError(diamonds, "InvalidAuthorization")
            .withArgs(giver.address);
        }
        expect(await diamonds.balanceOf(giver.address)).to.equal(PURSE);

        await expect(tips.connect(server).tip(giver.address, signed.id, signed.to, signed.amount, signed.deadline, signature))
          .to.emit(tips, "Tipped");
      });

      it("is good at this contract alone: neither its player nor another gifts' contract can use it", async () => {
        const ctx = await loadFixture(deploy);
        const { diamonds, tips, admin, giver, player, server } = ctx;
        const other = await ethers.deployContract("ArcadeTips", [await diamonds.getAddress(), admin.address], admin);
        const signature = await signGift(ctx, giver, "for this one", { from: giver.address, to: player.address });
        const nonce = await tips.nonceOf(idOf("for this one"), player.address);

        await expect(other.connect(server).tip(giver.address, idOf("for this one"), player.address, AMOUNT, FAR, signature))
          .to.be.revertedWithCustomError(diamonds, "InvalidAuthorization")
          .withArgs(giver.address);
        await expect(
          diamonds.connect(player).receiveWithAuthorization(giver.address, await tips.getAddress(), AMOUNT, 0n, FAR, nonce, signature),
        )
          .to.be.revertedWithCustomError(diamonds, "CallerNotPayee")
          .withArgs(player.address, await tips.getAddress());
        expect(await diamonds.balanceOf(giver.address)).to.equal(PURSE);
      });

      it("is taken back by cancelling it", async () => {
        const ctx = await loadFixture(deploy);
        const { diamonds, tips, giver, player } = ctx;
        const nonce = await tips.nonceOf(idOf("cancelled"), player.address);

        await cancelPayment(diamonds, giver, nonce);
        await expect(give(ctx, giver, "cancelled", player.address))
          .to.be.revertedWithCustomError(diamonds, "AuthorizationUsedOrCanceled")
          .withArgs(giver.address, nonce);
        expect((await tips.tipOf(giver.address, idOf("cancelled"))).to).to.equal(ethers.ZeroAddress);
      });

      it("is signed under a nonce made of the gift's id and its player", async () => {
        const { tips, player } = await loadFixture(deploy);
        const expected = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bytes32", "address"], [idOf("nonce"), player.address]));

        expect(await tips.nonceOf(idOf("nonce"), player.address)).to.equal(expected);
      });
    });
  });

  describe("pausing", () => {
    it("stops new gifts and starts them again, and nobody but the owner may", async () => {
      const ctx = await loadFixture(deploy);
      const { tips, admin, giver, player, outsider } = ctx;

      await expect(tips.connect(outsider).pause())
        .to.be.revertedWithCustomError(tips, "AccessControlUnauthorizedAccount")
        .withArgs(outsider.address, await tips.PAUSER_ROLE());

      await tips.connect(admin).pause();
      await expect(give(ctx, giver, "paused", player.address)).to.be.revertedWithCustomError(tips, "EnforcedPause");
      expect((await tips.tipOf(giver.address, idOf("paused"))).to).to.equal(ethers.ZeroAddress);

      await expect(tips.connect(outsider).unpause())
        .to.be.revertedWithCustomError(tips, "AccessControlUnauthorizedAccount");
      await tips.connect(admin).unpause();
      await expect(give(ctx, giver, "paused", player.address)).to.emit(tips, "Tipped");
    });

    it("hands the pause on with the contract, in two steps", async () => {
      const { tips, admin, next } = await loadFixture(deploy);
      const pauser = await tips.PAUSER_ROLE();

      await tips.connect(admin).beginDefaultAdminTransfer(next.address);
      await tips.connect(next).acceptDefaultAdminTransfer();

      expect(await tips.defaultAdmin()).to.equal(next.address);
      expect(await tips.hasRole(pauser, next.address)).to.equal(true);
      expect(await tips.hasRole(pauser, admin.address)).to.equal(false);
      await expect(tips.connect(admin).pause()).to.be.revertedWithCustomError(tips, "AccessControlUnauthorizedAccount");
      await tips.connect(next).pause();
      expect(await tips.paused()).to.equal(true);
    });
  });

  (measuring ? describe : describe.skip)("gas", () => {
    it("gives within bounds", async () => {
      const ctx = await loadFixture(deploy);
      const receipt = await (await give(ctx, ctx.giver, "gas", ctx.player.address)).wait();

      console.log(`      tip ${receipt!.gasUsed}`);
      expect(receipt!.gasUsed).to.be.lessThan(170_000n);
    });
  });
});
