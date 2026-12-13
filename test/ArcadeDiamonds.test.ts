import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.getOrCreate();
const { loadFixture } = networkHelpers;

/** Whole Diamonds, as the server counts them, in the token's 18-decimal units. */
const diamonds = (n: bigint) => n * 10n ** 18n;

// Named module-scope fixtures: loadFixture keys its snapshot on the function reference.

/** Deployed with `owner` as owner; `treasury` is the server's wallet, which cannot mint. */
async function deploy() {
  const [owner, treasury, alice, bob] = await ethers.getSigners();
  const token = await ethers.deployContract("ArcadeDiamonds", [owner.address], owner);

  return { token, owner, treasury, alice, bob };
}

/** The treasury holds 10,000 Diamonds, and the owner 500 of its own. */
async function deployStocked() {
  const ctx = await deploy();
  await ctx.token.mint(ctx.treasury.address, diamonds(10_000n));
  await ctx.token.mint(ctx.owner.address, diamonds(500n));

  return ctx;
}

describe("ArcadeDiamonds", () => {
  describe("deployment", () => {
    it("names the token, uses 18 decimals, and mints nothing", async () => {
      const { token, owner } = await loadFixture(deploy);

      expect(await token.name()).to.equal("Baziche Diamonds");
      expect(await token.symbol()).to.equal("BD");
      expect(await token.decimals()).to.equal(18n);
      expect(await token.totalSupply()).to.equal(0n);
      expect(await token.balanceOf(owner.address)).to.equal(0n);
      expect(await token.owner()).to.equal(owner.address);
    });

    it("rejects a zero owner", async () => {
      const factory = await ethers.getContractFactory("ArcadeDiamonds");
      await expect(factory.deploy(ethers.ZeroAddress))
        .to.be.revertedWithCustomError(factory, "OwnableInvalidOwner")
        .withArgs(ethers.ZeroAddress);
    });
  });

  describe("mint", () => {
    it("creates Diamonds in any wallet, the owner's own included", async () => {
      const { token, owner, treasury } = await loadFixture(deploy);

      await expect(token.mint(treasury.address, diamonds(10_000n)))
        .to.emit(token, "Transfer")
        .withArgs(ethers.ZeroAddress, treasury.address, diamonds(10_000n));
      await token.mint(owner.address, diamonds(1n));

      expect(await token.balanceOf(treasury.address)).to.equal(diamonds(10_000n));
      expect(await token.balanceOf(owner.address)).to.equal(diamonds(1n));
      expect(await token.totalSupply()).to.equal(diamonds(10_001n));
    });

    it("refuses anybody but the owner, the treasury included", async () => {
      const { token, treasury, alice } = await loadFixture(deploy);

      for (const signer of [treasury, alice]) {
        await expect(token.connect(signer).mint(signer.address, diamonds(1n)))
          .to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount")
          .withArgs(signer.address);
      }
      expect(await token.totalSupply()).to.equal(0n);
    });

    it("refuses the zero address", async () => {
      const { token } = await loadFixture(deploy);

      await expect(token.mint(ethers.ZeroAddress, diamonds(1n)))
        .to.be.revertedWithCustomError(token, "ERC20InvalidReceiver")
        .withArgs(ethers.ZeroAddress);
    });
  });

  describe("the shop's flow", () => {
    it("sends a paid pack from the treasury to the player with a plain transfer", async () => {
      const { token, treasury, alice } = await loadFixture(deployStocked);
      const pack = diamonds(200n + 10n); // 200 paid for, 5% free

      await expect(token.connect(treasury).transfer(alice.address, pack))
        .to.emit(token, "Transfer")
        .withArgs(treasury.address, alice.address, pack);

      expect(await token.balanceOf(alice.address)).to.equal(pack);
      expect(await token.balanceOf(treasury.address)).to.equal(diamonds(10_000n) - pack);
      expect(await token.totalSupply(), "a sale moves Diamonds, it mints none").to.equal(diamonds(10_500n));
    });

    it("refuses a pack the treasury cannot cover", async () => {
      const { token, treasury, alice } = await loadFixture(deployStocked);

      await expect(token.connect(treasury).transfer(alice.address, diamonds(10_001n)))
        .to.be.revertedWithCustomError(token, "ERC20InsufficientBalance")
        .withArgs(treasury.address, diamonds(10_000n), diamonds(10_001n));
    });
  });

  describe("burn", () => {
    it("destroys the owner's own Diamonds", async () => {
      const { token, owner } = await loadFixture(deployStocked);

      await expect(token.burn(diamonds(200n)))
        .to.emit(token, "Transfer")
        .withArgs(owner.address, ethers.ZeroAddress, diamonds(200n));

      expect(await token.balanceOf(owner.address)).to.equal(diamonds(300n));
      expect(await token.totalSupply()).to.equal(diamonds(10_300n));
    });

    it("refuses more than the owner holds", async () => {
      const { token, owner } = await loadFixture(deployStocked);

      await expect(token.burn(diamonds(501n)))
        .to.be.revertedWithCustomError(token, "ERC20InsufficientBalance")
        .withArgs(owner.address, diamonds(500n), diamonds(501n));
    });

    it("refuses anybody but the owner, holders burning their own included", async () => {
      const { token, treasury } = await loadFixture(deployStocked);

      await expect(token.connect(treasury).burn(diamonds(1n)))
        .to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount")
        .withArgs(treasury.address);
    });
  });

  describe("adminBurn", () => {
    it("destroys any holder's Diamonds without their approval, and touches no allowance", async () => {
      const { token, owner, treasury, alice } = await loadFixture(deployStocked);
      await token.connect(treasury).transfer(alice.address, diamonds(210n));

      await expect(token.adminBurn(alice.address, diamonds(200n)))
        .to.emit(token, "Transfer")
        .withArgs(alice.address, ethers.ZeroAddress, diamonds(200n));

      expect(await token.balanceOf(alice.address)).to.equal(diamonds(10n));
      expect(await token.allowance(alice.address, owner.address)).to.equal(0n);
      expect(await token.totalSupply()).to.equal(diamonds(10_300n));
    });

    it("burns a holder's whole balance, and refuses more than it", async () => {
      const { token, treasury } = await loadFixture(deployStocked);

      await expect(token.adminBurn(treasury.address, diamonds(10_001n)))
        .to.be.revertedWithCustomError(token, "ERC20InsufficientBalance")
        .withArgs(treasury.address, diamonds(10_000n), diamonds(10_001n));

      await token.adminBurn(treasury.address, diamonds(10_000n));
      expect(await token.balanceOf(treasury.address)).to.equal(0n);
    });

    it("refuses the zero address", async () => {
      const { token } = await loadFixture(deployStocked);

      await expect(token.adminBurn(ethers.ZeroAddress, 1n))
        .to.be.revertedWithCustomError(token, "ERC20InvalidSender")
        .withArgs(ethers.ZeroAddress);
    });

    it("refuses anybody but the owner, a holder burning their own included", async () => {
      const { token, treasury, alice } = await loadFixture(deployStocked);

      for (const signer of [treasury, alice]) {
        await expect(token.connect(signer).adminBurn(treasury.address, diamonds(1n)))
          .to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount")
          .withArgs(signer.address);
      }
      expect(await token.balanceOf(treasury.address)).to.equal(diamonds(10_000n));
    });

    it("has no allowance-spending burnFrom beside it", async () => {
      const { token } = await loadFixture(deploy);

      expect(token.interface.hasFunction("burnFrom")).to.equal(false);
    });
  });

  describe("ownership", () => {
    it("is handed on in two steps, and the new owner mints while the old one cannot", async () => {
      const { token, owner, alice } = await loadFixture(deploy);

      await expect(token.transferOwnership(alice.address))
        .to.emit(token, "OwnershipTransferStarted")
        .withArgs(owner.address, alice.address);
      expect(await token.owner(), "nothing moves until it is accepted").to.equal(owner.address);
      expect(await token.pendingOwner()).to.equal(alice.address);

      await expect(token.connect(alice).acceptOwnership())
        .to.emit(token, "OwnershipTransferred")
        .withArgs(owner.address, alice.address);
      expect(await token.owner()).to.equal(alice.address);
      expect(await token.pendingOwner()).to.equal(ethers.ZeroAddress);

      await token.connect(alice).mint(alice.address, diamonds(1n));
      await expect(token.mint(owner.address, diamonds(1n)))
        .to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount")
        .withArgs(owner.address);
    });

    it("lets only the named next owner accept", async () => {
      const { token, alice, bob } = await loadFixture(deploy);
      await token.transferOwnership(alice.address);

      await expect(token.connect(bob).acceptOwnership())
        .to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount")
        .withArgs(bob.address);
    });

    it("refuses a transfer started by anybody but the owner", async () => {
      const { token, alice } = await loadFixture(deploy);

      await expect(token.connect(alice).transferOwnership(alice.address))
        .to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount")
        .withArgs(alice.address);
    });

    it("cannot be renounced, which would end minting for good", async () => {
      const { token, owner, alice } = await loadFixture(deploy);

      await expect(token.renounceOwnership()).to.be.revertedWithCustomError(token, "RenounceDisabled");
      await expect(token.connect(alice).renounceOwnership())
        .to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount")
        .withArgs(alice.address);
      expect(await token.owner()).to.equal(owner.address);
    });
  });
});
