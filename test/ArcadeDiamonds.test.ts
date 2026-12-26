import { expect } from "chai";
import { network } from "hardhat";

import { CANCEL_TYPES, PAYMENT_TYPES, cancelPayment, diamondsDomain, signPayment } from "./diamonds.ts";

const { ethers, networkHelpers } = await network.getOrCreate();
const { loadFixture, time } = networkHelpers;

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

const HOUR = 3600n;

/** Alice holds 100 Diamonds and has signed 30 of them over to bob, good for an hour. Bob is the payee, so he may use it. */
async function deploySigned() {
  const ctx = await deployStocked();
  const { token, treasury, alice, bob } = ctx;
  await token.connect(treasury).transfer(alice.address, diamonds(100n));

  const payment = {
    from: alice.address,
    to: bob.address,
    value: diamonds(30n),
    validAfter: 0n,
    validBefore: (await latest()) + HOUR,
    nonce: ethers.id("payment"),
  };

  return { ...ctx, payment, signature: await signPayment(token, alice, payment) };
}

async function latest() {
  const block = await ethers.provider.getBlock("latest");
  return BigInt(block!.timestamp);
}

type Payment = Awaited<ReturnType<typeof deploySigned>>["payment"];

/** The arguments of `receiveWithAuthorization`, in its order. */
const argsOf = (p: Payment, signature: string) =>
  [p.from, p.to, p.value, p.validAfter, p.validBefore, p.nonce, signature] as const;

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

  describe("a signed payment", () => {
    it("moves exactly what its payer signed to the payee who sends it, and is used up", async () => {
      const { token, alice, bob, payment, signature } = await loadFixture(deploySigned);
      expect(await token.authorizationState(alice.address, payment.nonce)).to.equal(false);

      const tx = await token.connect(bob).receiveWithAuthorization(...argsOf(payment, signature));

      await expect(tx).to.emit(token, "AuthorizationUsed").withArgs(alice.address, payment.nonce);
      await expect(tx).to.emit(token, "Transfer").withArgs(alice.address, bob.address, payment.value);
      expect(await token.balanceOf(alice.address)).to.equal(diamonds(70n));
      expect(await token.balanceOf(bob.address)).to.equal(diamonds(30n));
      expect(await token.allowance(alice.address, bob.address)).to.equal(0n);
      expect(await token.authorizationState(alice.address, payment.nonce)).to.equal(true);
      expect(await token.totalSupply(), "a payment moves Diamonds, it mints none").to.equal(diamonds(10_500n));
    });

    it("is good once", async () => {
      const { token, alice, bob, payment, signature } = await loadFixture(deploySigned);
      await token.connect(bob).receiveWithAuthorization(...argsOf(payment, signature));

      await expect(token.connect(bob).receiveWithAuthorization(...argsOf(payment, signature)))
        .to.be.revertedWithCustomError(token, "AuthorizationUsedOrCanceled")
        .withArgs(alice.address, payment.nonce);

      // The nonce is what is used up, so another payment signed under it is refused too.
      const other = { ...payment, value: diamonds(1n) };
      await expect(token.connect(bob).receiveWithAuthorization(...argsOf(other, await signPayment(token, alice, other))))
        .to.be.revertedWithCustomError(token, "AuthorizationUsedOrCanceled")
        .withArgs(alice.address, payment.nonce);
      expect(await token.balanceOf(bob.address)).to.equal(diamonds(30n));
    });

    it("keeps each payer's nonces apart", async () => {
      const { token, treasury, bob, payment, signature } = await loadFixture(deploySigned);
      const theirs = { ...payment, from: treasury.address };

      await token.connect(bob).receiveWithAuthorization(...argsOf(payment, signature));
      await token.connect(bob).receiveWithAuthorization(...argsOf(theirs, await signPayment(token, treasury, theirs)));

      expect(await token.balanceOf(bob.address)).to.equal(diamonds(60n));
    });

    it("can be sent by nobody but its payee, the payer and the owner included", async () => {
      const { token, owner, treasury, alice, bob, payment, signature } = await loadFixture(deploySigned);

      for (const sender of [owner, treasury, alice]) {
        await expect(token.connect(sender).receiveWithAuthorization(...argsOf(payment, signature)))
          .to.be.revertedWithCustomError(token, "CallerNotPayee")
          .withArgs(sender.address, bob.address);
      }
      expect(await token.authorizationState(alice.address, payment.nonce)).to.equal(false);
    });

    it("cannot be turned to another payee by whoever saw it", async () => {
      const { token, treasury, alice, payment, signature } = await loadFixture(deploySigned);

      await expect(token.connect(treasury).receiveWithAuthorization(...argsOf({ ...payment, to: treasury.address }, signature)))
        .to.be.revertedWithCustomError(token, "InvalidAuthorization")
        .withArgs(alice.address);
    });

    it("is refused when anybody but its payer signed it, or when any part of it was changed", async () => {
      const { token, owner, alice, bob, payment, signature } = await loadFixture(deploySigned);

      for (const by of [owner, bob]) {
        await expect(token.connect(bob).receiveWithAuthorization(...argsOf(payment, await signPayment(token, by, payment))))
          .to.be.revertedWithCustomError(token, "InvalidAuthorization")
          .withArgs(alice.address);
      }

      const changes: [string, Partial<Payment>][] = [
        ["value", { value: payment.value + 1n }],
        ["a smaller value", { value: payment.value - 1n }],
        ["validAfter", { validAfter: 1n }],
        ["validBefore", { validBefore: payment.validBefore + 1n }],
        ["nonce", { nonce: ethers.id("other") }],
      ];
      for (const [what, change] of changes) {
        await expect(token.connect(bob).receiveWithAuthorization(...argsOf({ ...payment, ...change }, signature)), what)
          .to.be.revertedWithCustomError(token, "InvalidAuthorization")
          .withArgs(alice.address);
      }
      await expect(token.connect(bob).receiveWithAuthorization(...argsOf({ ...payment, from: owner.address }, signature)))
        .to.be.revertedWithCustomError(token, "InvalidAuthorization")
        .withArgs(owner.address);

      await expect(token.connect(bob).receiveWithAuthorization(...argsOf(payment, signature))).to.emit(token, "AuthorizationUsed");
    });

    it("is refused malformed, or flipped to its other half", async () => {
      const { token, alice, bob, payment, signature } = await loadFixture(deploySigned);

      // The same signature with s mirrored round the curve order recovers the same key.
      const split = ethers.Signature.from(signature);
      const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
      const flipped = ethers.concat([split.r, ethers.toBeHex(n - BigInt(split.s), 32), split.v === 27 ? "0x1c" : "0x1b"]);
      for (const wrong of ["0x", signature.slice(0, -2), flipped]) {
        await expect(token.connect(bob).receiveWithAuthorization(...argsOf(payment, wrong)))
          .to.be.revertedWithCustomError(token, "InvalidAuthorization")
          .withArgs(alice.address);
      }
    });

    it("takes nobody's signature for the zero address, which nothing can sign for", async () => {
      const { token, bob, payment } = await loadFixture(deploySigned);
      const nobodys = { ...payment, from: ethers.ZeroAddress };

      await expect(token.connect(bob).receiveWithAuthorization(...argsOf(nobodys, "0x" + "00".repeat(65))))
        .to.be.revertedWithCustomError(token, "InvalidAuthorization")
        .withArgs(ethers.ZeroAddress);
    });

    it("is refused at the second it may first be used after, and good from the next", async () => {
      const { token, alice, bob, payment } = await loadFixture(deploySigned);
      const later = { ...payment, validAfter: (await latest()) + 100n };
      const signature = await signPayment(token, alice, later);

      for (const at of [later.validAfter - 1n, later.validAfter]) {
        await time.setNextBlockTimestamp(at);
        await expect(token.connect(bob).receiveWithAuthorization(...argsOf(later, signature)))
          .to.be.revertedWithCustomError(token, "AuthorizationNotYetValid")
          .withArgs(later.validAfter);
      }

      await time.setNextBlockTimestamp(later.validAfter + 1n);
      await expect(token.connect(bob).receiveWithAuthorization(...argsOf(later, signature))).to.emit(token, "AuthorizationUsed");
    });

    it("is good in the last second before it expires, and refused from the second it does", async () => {
      const { token, alice, bob, payment, signature } = await loadFixture(deploySigned);
      const second = { ...payment, nonce: ethers.id("second") };

      await time.setNextBlockTimestamp(payment.validBefore - 1n);
      await expect(token.connect(bob).receiveWithAuthorization(...argsOf(payment, signature))).to.emit(token, "AuthorizationUsed");

      const late = await signPayment(token, alice, second);
      for (const at of [payment.validBefore, payment.validBefore + 1n]) {
        await time.setNextBlockTimestamp(at);
        await expect(token.connect(bob).receiveWithAuthorization(...argsOf(second, late)))
          .to.be.revertedWithCustomError(token, "AuthorizationExpired")
          .withArgs(payment.validBefore);
      }
    });

    it("moves nothing its payer does not hold, and stays good until they do", async () => {
      const { token, owner, alice, bob, payment, signature } = await loadFixture(deploySigned);
      await token.connect(alice).transfer(owner.address, diamonds(71n));

      await expect(token.connect(bob).receiveWithAuthorization(...argsOf(payment, signature)))
        .to.be.revertedWithCustomError(token, "ERC20InsufficientBalance")
        .withArgs(alice.address, diamonds(29n), diamonds(30n));
      expect(await token.authorizationState(alice.address, payment.nonce)).to.equal(false);

      await token.connect(owner).transfer(alice.address, diamonds(1n));
      await token.connect(bob).receiveWithAuthorization(...argsOf(payment, signature));
      expect(await token.balanceOf(alice.address)).to.equal(0n);
    });

    it("is refused when it was signed for another token or another chain", async () => {
      const { token, owner, alice, bob, payment } = await loadFixture(deploySigned);
      const other = await ethers.deployContract("ArcadeDiamonds", [owner.address], owner);
      const chainId = (await ethers.provider.getNetwork()).chainId;

      for (const wrong of [await signPayment(other, alice, payment), await signPayment(token, alice, payment, chainId + 1n)]) {
        await expect(token.connect(bob).receiveWithAuthorization(...argsOf(payment, wrong)))
          .to.be.revertedWithCustomError(token, "InvalidAuthorization")
          .withArgs(alice.address);
      }
    });

    it("takes a contract wallet's, which its owner signed (ERC-1271), and refuses a stranger's", async () => {
      const { token, treasury, alice, bob, payment } = await loadFixture(deploySigned);
      const wallet = await ethers.deployContract("ContractWallet", [alice.address]);
      const from = await wallet.getAddress();
      await token.connect(treasury).transfer(from, diamonds(50n));
      const theirs = { ...payment, from };

      await expect(token.connect(bob).receiveWithAuthorization(...argsOf(theirs, await signPayment(token, bob, theirs))))
        .to.be.revertedWithCustomError(token, "InvalidAuthorization")
        .withArgs(from);
      await token.connect(bob).receiveWithAuthorization(...argsOf(theirs, await signPayment(token, alice, theirs)));

      expect(await token.balanceOf(from)).to.equal(diamonds(20n));
      expect(await token.authorizationState(from, payment.nonce)).to.equal(true);
      expect(await token.authorizationState(alice.address, payment.nonce), "the owner's own nonce is not the wallet's").to.equal(false);
    });

    it("cannot be signed for a contract that is no wallet, such as the token itself", async () => {
      const { token, treasury, alice, bob, payment } = await loadFixture(deploySigned);
      const from = await token.getAddress();
      await token.connect(treasury).transfer(from, diamonds(50n));
      const theirs = { ...payment, from };

      await expect(token.connect(bob).receiveWithAuthorization(...argsOf(theirs, await signPayment(token, alice, theirs))))
        .to.be.revertedWithCustomError(token, "InvalidAuthorization")
        .withArgs(from);
    });

    it("names the domain and the types wallets sign under, and has no form anybody may send", async () => {
      const { token } = await loadFixture(deploy);
      const domain = await token.eip712Domain();

      expect([domain.name, domain.version, domain.verifyingContract]).to.deep.equal(["Baziche Diamonds", "1", await token.getAddress()]);
      expect(await token.DOMAIN_SEPARATOR()).to.equal(ethers.TypedDataEncoder.hashDomain(await diamondsDomain(token)));
      expect(await token.RECEIVE_WITH_AUTHORIZATION_TYPEHASH()).to.equal(ethers.id(ethers.TypedDataEncoder.from(PAYMENT_TYPES).encodeType("ReceiveWithAuthorization")));
      expect(await token.CANCEL_AUTHORIZATION_TYPEHASH()).to.equal(ethers.id(ethers.TypedDataEncoder.from(CANCEL_TYPES).encodeType("CancelAuthorization")));
      expect(token.interface.hasFunction("transferWithAuthorization")).to.equal(false);
      expect(token.interface.hasFunction("permit")).to.equal(false);
    });
  });

  describe("cancelling a payment", () => {
    it("makes it unusable, whoever sends the cancelling", async () => {
      const { token, alice, bob, payment, signature } = await loadFixture(deploySigned);

      // `cancelPayment` sends from the first account, which is not alice.
      await expect(cancelPayment(token, alice, payment.nonce)).to.emit(token, "AuthorizationCanceled").withArgs(alice.address, payment.nonce);

      expect(await token.authorizationState(alice.address, payment.nonce)).to.equal(true);
      await expect(token.connect(bob).receiveWithAuthorization(...argsOf(payment, signature)))
        .to.be.revertedWithCustomError(token, "AuthorizationUsedOrCanceled")
        .withArgs(alice.address, payment.nonce);
      expect(await token.balanceOf(alice.address)).to.equal(diamonds(100n));
    });

    it("is refused from anybody but the payer, and for a payment used or cancelled already", async () => {
      const { token, alice, bob, payment, signature } = await loadFixture(deploySigned);
      const theirs = await bob.signTypedData(await diamondsDomain(token), CANCEL_TYPES, { authorizer: alice.address, nonce: payment.nonce });

      await expect(token.cancelAuthorization(alice.address, payment.nonce, theirs))
        .to.be.revertedWithCustomError(token, "InvalidAuthorization")
        .withArgs(alice.address);
      await expect(token.cancelAuthorization(alice.address, payment.nonce, signature), "a payment is no cancelling")
        .to.be.revertedWithCustomError(token, "InvalidAuthorization")
        .withArgs(alice.address);

      await token.connect(bob).receiveWithAuthorization(...argsOf(payment, signature));
      await expect(cancelPayment(token, alice, payment.nonce))
        .to.be.revertedWithCustomError(token, "AuthorizationUsedOrCanceled")
        .withArgs(alice.address, payment.nonce);

      await cancelPayment(token, alice, ethers.id("never used"));
      await expect(cancelPayment(token, alice, ethers.id("never used")))
        .to.be.revertedWithCustomError(token, "AuthorizationUsedOrCanceled");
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
