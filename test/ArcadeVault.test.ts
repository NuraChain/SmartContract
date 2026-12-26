import { expect } from "chai";
import hre, { network } from "hardhat";

import { cancelPayment, signPayment } from "./diamonds.ts";

const { ethers, networkHelpers } = await network.getOrCreate();
const { loadFixture } = networkHelpers;

/** Coverage instruments the bytecode, so gas measured under it says nothing about the deployed contract. */
const measuring = hre.globalOptions.coverage !== true;

const FEE = 500;
const MAX_STAKE = ethers.parseEther("1000");
const RECLAIM_AFTER = 3n * 24n * 3600n;
const PURSE = ethers.parseEther("100");
const STAKE = ethers.parseEther("10");

const coder = ethers.AbiCoder.defaultAbiCoder();

const STAKE_TYPES = {
  Stake: [
    { name: "player", type: "address" },
    { name: "game", type: "string" },
    { name: "amount", type: "uint256" },
    { name: "feeBps", type: "uint16" },
    { name: "commit", type: "bytes32" },
    { name: "nonce", type: "bytes32" },
    { name: "deadline", type: "uint64" },
  ],
};

/** Arcade's own secret for one seat of one game, and the commit the player signs over it. */
const secretFor = (label: string) => ethers.id(`secret:${label}`);
const commitOf = (secret: string) => ethers.keccak256(coder.encode(["bytes32"], [secret]));
const idOf = (label: string) => ethers.id(`game:${label}`);

type Signer = Awaited<ReturnType<typeof ethers.getSigners>>[number];
type Vault = Awaited<ReturnType<typeof deploy>>["vault"];

type Stake = {
  player: string;
  game: string;
  amount: bigint;
  feeBps: number;
  commit: string;
  nonce: string;
  deadline: bigint;
};

type Terms = Partial<Stake>;

type Domain = { name: string; version: string; chainId: bigint; verifyingContract: string };

/** What a test changes in the payment itself, when it is not the one its stake asks for. */
type Paid = { to?: string; value?: bigint; validAfter?: bigint; domain?: Domain };

// Fixtures must be named module-scope functions: loadFixture keys its snapshot on the
// function reference, so an inline arrow would re-run the setup every time instead of
// reverting to a snapshot.

async function deploy() {
  const [admin, referee, outsider, ...rest] = await ethers.getSigners();
  const players = rest.slice(0, 9);
  const diamonds = await ethers.deployContract("ArcadeDiamonds", [admin.address], admin);
  const vault = await ethers.deployContract(
    "ArcadeVault",
    [await diamonds.getAddress(), admin.address, referee.address, FEE, MAX_STAKE, RECLAIM_AFTER],
    admin,
  );

  return { diamonds, vault, admin, referee, outsider, players };
}

/** Every player holds PURSE Diamonds in their own wallet. */
async function deployFunded() {
  const ctx = await deploy();
  for (const player of ctx.players) {
    await ctx.diamonds.mint(player.address, PURSE);
  }
  return ctx;
}

async function soon() {
  const block = await ethers.provider.getBlock("latest");
  return BigInt(block!.timestamp) + 1800n;
}

async function domainOf(vault: Vault, chainId?: bigint): Promise<Domain> {
  return {
    name: "ArcadeVault",
    version: "1",
    chainId: chainId ?? (await ethers.provider.getNetwork()).chainId,
    verifyingContract: await vault.getAddress(),
  };
}

type Ctx = Awaited<ReturnType<typeof deploy>>;

/** The stake of the seat named `label`, on the terms Arcade asks for unless a test says otherwise. */
async function stakeOf(player: string, label: string, terms: Terms = {}): Promise<Stake> {
  return {
    player,
    game: "ludo",
    amount: STAKE,
    feeBps: FEE,
    commit: commitOf(secretFor(label)),
    nonce: ethers.id(`nonce:${label}`),
    deadline: await soon(),
    ...terms,
  };
}

/** `by`'s signature over the payment for one stake: its amount, to the vault, until its deadline, with its digest as the nonce. */
async function payFor(ctx: Ctx, by: Signer, stake: Stake, paid: Paid = {}) {
  return signPayment(ctx.diamonds, by, {
    from: stake.player,
    to: paid.to ?? (await ctx.vault.getAddress()),
    value: paid.value ?? stake.amount,
    validAfter: paid.validAfter,
    validBefore: stake.deadline,
    nonce: ethers.TypedDataEncoder.hash(paid.domain ?? (await domainOf(ctx.vault)), STAKE_TYPES, stake),
  });
}

/** One seat as `open` receives it: a stake and the signature that pays it. */
const seated = (stake: Stake, signature: string) => ({
  player: stake.player,
  commit: stake.commit,
  nonce: stake.nonce,
  deadline: stake.deadline,
  signature,
});

/** One player's signed stake for the seat named `label`, the way Arcade's browser asks a wallet for it. */
async function seatOf(ctx: Ctx, player: Signer, label: string, terms: Terms = {}) {
  const stake = await stakeOf(player.address, label, terms);

  return seated(stake, await payFor(ctx, player, stake));
}

/** Opens a game of the first `count` players, every one signing the same terms. */
async function openGame(ctx: Ctx, label: string, count: number, terms: Terms = {}) {
  const seats = [];
  for (let i = 0; i < count; i++) {
    seats.push(await seatOf(ctx, ctx.players[i], `${label}:${i}`, terms));
  }

  const id = idOf(label);
  await ctx.vault.connect(ctx.referee).open(id, terms.game ?? "ludo", terms.amount ?? STAKE, terms.feeBps ?? FEE, seats);

  return { id, seats, secrets: seats.map((_, i) => secretFor(`${label}:${i}`)) };
}

describe("ArcadeVault", () => {
  describe("deployment", () => {
    it("stores the Diamonds, the fee, the ceiling, the reclaim delay and the roles", async () => {
      const { diamonds, vault, admin, referee } = await loadFixture(deploy);

      expect(await vault.diamonds()).to.equal(await diamonds.getAddress());
      expect(await vault.fee()).to.equal(BigInt(FEE));
      expect(await vault.maxStake()).to.equal(MAX_STAKE);
      expect(await vault.reclaimAfter()).to.equal(RECLAIM_AFTER);
      expect(await vault.hasRole(await vault.DEFAULT_ADMIN_ROLE(), admin.address)).to.equal(true);
      expect(await vault.owner()).to.equal(admin.address);
      expect(await vault.hasRole(await vault.PAUSER_ROLE(), admin.address)).to.equal(true);
      expect(await vault.hasRole(await vault.REFEREE_ROLE(), referee.address)).to.equal(true);
      expect(await vault.hasRole(await vault.REFEREE_ROLE(), admin.address)).to.equal(false);
      expect(await vault.referee()).to.equal(referee.address);
      expect(await vault.feeOf("ludo")).to.equal(BigInt(FEE));
      expect(await vault.solvent()).to.equal(true);
    });

    it("refuses no Diamonds, a zero admin or referee, a fee under 1% or over 15%, a zero ceiling and a reclaim delay out of bounds", async () => {
      const { diamonds, admin, referee } = await loadFixture(deploy);
      const factory = await ethers.getContractFactory("ArcadeVault");
      const day = 24n * 3600n;
      const token = await diamonds.getAddress();

      await expect(factory.deploy(ethers.ZeroAddress, admin.address, referee.address, FEE, MAX_STAKE, RECLAIM_AFTER))
        .to.be.revertedWithCustomError(factory, "ZeroAddress");
      await expect(factory.deploy(token, ethers.ZeroAddress, referee.address, FEE, MAX_STAKE, RECLAIM_AFTER))
        .to.be.revertedWithCustomError(factory, "AccessControlInvalidDefaultAdmin")
        .withArgs(ethers.ZeroAddress);
      await expect(factory.deploy(token, admin.address, ethers.ZeroAddress, FEE, MAX_STAKE, RECLAIM_AFTER))
        .to.be.revertedWithCustomError(factory, "ZeroAddress");
      await expect(factory.deploy(token, admin.address, referee.address, 1501, MAX_STAKE, RECLAIM_AFTER))
        .to.be.revertedWithCustomError(factory, "FeeOutOfRange")
        .withArgs(1501);
      await expect(factory.deploy(token, admin.address, referee.address, 99, MAX_STAKE, RECLAIM_AFTER))
        .to.be.revertedWithCustomError(factory, "FeeOutOfRange")
        .withArgs(99);
      await expect(factory.deploy(token, admin.address, referee.address, FEE, 0n, RECLAIM_AFTER))
        .to.be.revertedWithCustomError(factory, "ZeroAmount");
      await expect(factory.deploy(token, admin.address, referee.address, FEE, MAX_STAKE, day - 1n))
        .to.be.revertedWithCustomError(factory, "BadReclaimDelay")
        .withArgs(day - 1n);
      await expect(factory.deploy(token, admin.address, referee.address, FEE, MAX_STAKE, 30n * day + 1n))
        .to.be.revertedWithCustomError(factory, "BadReclaimDelay")
        .withArgs(30n * day + 1n);

      await factory.deploy(token, admin.address, referee.address, 1500, 1n, day);
      await factory.deploy(token, admin.address, referee.address, 100, MAX_STAKE, 30n * day);
    });
  });

  describe("opening a game", () => {
    it("takes every stake from its player's own wallet, uses every signature and records who plays", async () => {
      const ctx = await loadFixture(deployFunded);
      const { diamonds, vault, referee, players } = ctx;
      const seats = [];
      for (let i = 0; i < 3; i++) {
        seats.push(await seatOf(ctx, players[i], `open:${i}`));
      }
      const id = idOf("open");

      const nura = await Promise.all(players.map((player) => ethers.provider.getBalance(player.address)));
      const tx = await vault.connect(referee).open(id, "ludo", STAKE, FEE, seats);

      await expect(tx).to.changeTokenBalances(
        ethers,
        diamonds,
        [players[0], players[1], players[2], players[3], referee, vault],
        [-STAKE, -STAKE, -STAKE, 0n, 0n, STAKE * 3n],
      );
      expect(await Promise.all(players.map((player) => ethers.provider.getBalance(player.address))), "a player pays no NURA").to.deep.equal(nura);
      await expect(tx)
        .to.emit(vault, "Opened")
        .withArgs(id, "ludo", STAKE, FEE, seats.map((seat) => seat.player), seats.map((seat) => seat.commit));
      await expect(tx).to.emit(vault, "Staked").withArgs(id, players[1].address, STAKE);

      for (let i = 0; i < 3; i++) {
        expect(await diamonds.balanceOf(players[i].address)).to.equal(PURSE - STAKE);
        expect(await vault.lockedOf(players[i].address)).to.equal(STAKE);
        const digest = await vault.stakeDigest(seats[i].player, "ludo", STAKE, FEE, seats[i].commit, seats[i].nonce, seats[i].deadline);
        expect(await diamonds.authorizationState(players[i].address, digest)).to.equal(true);
      }
      expect(await diamonds.balanceOf(players[3].address)).to.equal(PURSE);
      expect(await vault.totalLocked()).to.equal(STAKE * 3n);

      const game = await vault.gameOf(id);
      expect(game.status).to.equal(1n);
      expect(game.feeBps).to.equal(BigInt(FEE));
      expect(game.openedAt).to.equal((await soon()) - 1800n);
      expect(game.amount).to.equal(STAKE);
      expect(game.players).to.deep.equal(seats.map((seat) => seat.player));
      expect(await vault.solvent()).to.equal(true);
    });

    it("opens nine players, and no fewer than two or more than nine", async () => {
      const ctx = await loadFixture(deployFunded);
      const { vault, referee, players } = ctx;

      await openGame(ctx, "nine", 9);
      expect(await vault.totalLocked()).to.equal(STAKE * 9n);

      const one = [await seatOf(ctx, players[0], "one:0")];
      await expect(vault.connect(referee).open(idOf("one"), "ludo", STAKE, FEE, one))
        .to.be.revertedWithCustomError(vault, "BadSeatCount")
        .withArgs(1n);

      const [, , outsider, ...rest] = await ethers.getSigners();
      const ten = [];
      for (let i = 0; i < 10; i++) {
        ten.push(await seatOf(ctx, [outsider, ...rest][i], `ten:${i}`));
      }
      await expect(vault.connect(referee).open(idOf("ten"), "ludo", STAKE, FEE, ten))
        .to.be.revertedWithCustomError(vault, "BadSeatCount")
        .withArgs(10n);
    });

    it("refuses anybody but the referee, and refuses while paused", async () => {
      const ctx = await loadFixture(deployFunded);
      const { vault, admin, referee, players } = ctx;
      const seats = [await seatOf(ctx, players[0], "who:0"), await seatOf(ctx, players[1], "who:1")];

      await expect(vault.connect(admin).open(idOf("who"), "ludo", STAKE, FEE, seats))
        .to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");
      await expect(vault.connect(players[0]).open(idOf("who"), "ludo", STAKE, FEE, seats))
        .to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");

      await vault.connect(admin).pause();
      await expect(vault.connect(referee).open(idOf("who"), "ludo", STAKE, FEE, seats))
        .to.be.revertedWithCustomError(vault, "EnforcedPause");

      await vault.connect(admin).unpause();
      await vault.connect(referee).open(idOf("who"), "ludo", STAKE, FEE, seats);
    });

    it("never uses an id twice, whatever became of the game", async () => {
      const ctx = await loadFixture(deployFunded);
      const { vault, referee, players } = ctx;
      const { id, secrets } = await openGame(ctx, "twice", 2);

      const again = [await seatOf(ctx, players[2], "again:0"), await seatOf(ctx, players[3], "again:1")];
      await expect(vault.connect(referee).open(id, "ludo", STAKE, FEE, again))
        .to.be.revertedWithCustomError(vault, "GameExists")
        .withArgs(id);

      await vault.connect(referee).settle(id, 1n, secrets);
      await expect(vault.connect(referee).open(id, "ludo", STAKE, FEE, again))
        .to.be.revertedWithCustomError(vault, "GameExists")
        .withArgs(id);
    });

    describe("input validation", () => {
      it("refuses an empty stake, one over the ceiling, and a fee that is not the vault's", async () => {
        const ctx = await loadFixture(deployFunded);
        const { vault, referee, players } = ctx;
        const zero = [await seatOf(ctx, players[0], "z:0", { amount: 0n }), await seatOf(ctx, players[1], "z:1", { amount: 0n })];
        const big = MAX_STAKE + 1n;
        const over = [await seatOf(ctx, players[0], "o:0", { amount: big }), await seatOf(ctx, players[1], "o:1", { amount: big })];
        const cheap = [await seatOf(ctx, players[0], "c:0", { feeBps: 100 }), await seatOf(ctx, players[1], "c:1", { feeBps: 100 })];

        await expect(vault.connect(referee).open(idOf("z"), "ludo", 0n, FEE, zero))
          .to.be.revertedWithCustomError(vault, "ZeroAmount");
        await expect(vault.connect(referee).open(idOf("o"), "ludo", big, FEE, over))
          .to.be.revertedWithCustomError(vault, "StakeTooHigh")
          .withArgs(big, MAX_STAKE);
        await expect(vault.connect(referee).open(idOf("c"), "ludo", STAKE, 100, cheap))
          .to.be.revertedWithCustomError(vault, "FeeMismatch")
          .withArgs(100, FEE);
      });

      it("refuses the same player twice, and a seat with no player", async () => {
        const ctx = await loadFixture(deployFunded);
        const { vault, referee, players } = ctx;
        const twice = [await seatOf(ctx, players[0], "d:0"), await seatOf(ctx, players[0], "d:1")];

        await expect(vault.connect(referee).open(idOf("d"), "ludo", STAKE, FEE, twice))
          .to.be.revertedWithCustomError(vault, "DuplicatePlayer")
          .withArgs(players[0].address);

        const nobody = [{ ...(await seatOf(ctx, players[0], "n:0")), player: ethers.ZeroAddress }, await seatOf(ctx, players[1], "n:1")];
        await expect(vault.connect(referee).open(idOf("n"), "ludo", STAKE, FEE, nobody))
          .to.be.revertedWithCustomError(vault, "ZeroAddress");
      });

      it("names the player whose stake stops the game", async () => {
        const ctx = await loadFixture(deployFunded);
        const { diamonds, vault, referee, outsider, players } = ctx;
        const [alice, bob] = players;

        const past = (await soon()) - 1801n;
        const expired = [await seatOf(ctx, alice, "e:0"), await seatOf(ctx, bob, "e:1", { deadline: past })];
        await expect(vault.connect(referee).open(idOf("e"), "ludo", STAKE, FEE, expired))
          .to.be.revertedWithCustomError(vault, "StakeExpired")
          .withArgs(bob.address, past);

        const forged = [await seatOf(ctx, alice, "f:0"), { ...(await seatOf(ctx, alice, "f:1")), player: bob.address }];
        await expect(vault.connect(referee).open(idOf("f"), "ludo", STAKE, FEE, forged))
          .to.be.revertedWithCustomError(vault, "InvalidSignature")
          .withArgs(bob.address);

        await diamonds.connect(bob).transfer(outsider.address, PURSE - STAKE + 1n);
        const short = [await seatOf(ctx, alice, "s:0"), await seatOf(ctx, bob, "s:1")];
        await expect(vault.connect(referee).open(idOf("s"), "ludo", STAKE, FEE, short))
          .to.be.revertedWithCustomError(vault, "StakeUnfunded")
          .withArgs(bob.address, STAKE - 1n, STAKE);

        // One player's fault moves nobody's Diamonds: a game takes every stake or none.
        expect(await diamonds.balanceOf(alice.address)).to.equal(PURSE);
        expect(await vault.lockedOf(alice.address)).to.equal(0n);
        expect(await vault.totalLocked()).to.equal(0n);
        expect((await vault.gameOf(idOf("s"))).status).to.equal(0n);

        await diamonds.connect(outsider).transfer(bob.address, 1n);
        await vault.connect(referee).open(idOf("s"), "ludo", STAKE, FEE, short);
        expect(await diamonds.balanceOf(bob.address), "a stake may be all a player holds").to.equal(0n);
      });

      it("accepts a stake in the last second before its deadline, and refuses it at the deadline and after", async () => {
        const ctx = await loadFixture(deployFunded);
        const { vault, referee, players } = ctx;
        const deadline = (await soon()) - 1740n;

        const edge = [await seatOf(ctx, players[0], "edge:0", { deadline }), await seatOf(ctx, players[1], "edge:1", { deadline })];
        const late = [await seatOf(ctx, players[2], "late:0", { deadline }), await seatOf(ctx, players[3], "late:1", { deadline })];

        await networkHelpers.time.setNextBlockTimestamp(deadline - 1n);
        await vault.connect(referee).open(idOf("edge"), "ludo", STAKE, FEE, edge);

        for (const at of [deadline, deadline + 1n]) {
          await networkHelpers.time.setNextBlockTimestamp(at);
          await expect(vault.connect(referee).open(idOf("late"), "ludo", STAKE, FEE, late))
            .to.be.revertedWithCustomError(vault, "StakeExpired")
            .withArgs(players[2].address, deadline);
        }
      });

      it("refuses a stake that would still be good for more than a day", async () => {
        const ctx = await loadFixture(deployFunded);
        const { vault, referee, players } = ctx;
        const block = await ethers.provider.getBlock("latest");
        const at = BigInt(block!.timestamp) + 10n;
        const day = 24n * 3600n;

        const longest = [await seatOf(ctx, players[0], "day:0", { deadline: at + day }), await seatOf(ctx, players[1], "day:1", { deadline: at + day })];
        const tooLong = [await seatOf(ctx, players[2], "year:0", { deadline: at + day }), await seatOf(ctx, players[3], "year:1", { deadline: at + day + 1n })];

        await networkHelpers.time.setNextBlockTimestamp(at);
        await expect(vault.connect(referee).open(idOf("year"), "ludo", STAKE, FEE, tooLong))
          .to.be.revertedWithCustomError(vault, "StakeTooLong")
          .withArgs(players[3].address, at + day + 1n);

        await networkHelpers.time.setNextBlockTimestamp(at);
        await vault.connect(referee).open(idOf("day"), "ludo", STAKE, FEE, longest);
        expect((await vault.gameOf(idOf("day"))).openedAt).to.equal(at);
      });
    });

    describe("domain binding", () => {
      it("refuses a signature used once already", async () => {
        const ctx = await loadFixture(deployFunded);
        const { vault, referee, players } = ctx;
        const seats = [await seatOf(ctx, players[0], "r:0"), await seatOf(ctx, players[1], "r:1")];

        await vault.connect(referee).open(idOf("r1"), "ludo", STAKE, FEE, seats);
        await expect(vault.connect(referee).open(idOf("r2"), "ludo", STAKE, FEE, seats))
          .to.be.revertedWithCustomError(vault, "NonceUsed")
          .withArgs(players[0].address, seats[0].nonce);
      });

      it("refuses a signature used for a game given back, and takes a new one for the same terms", async () => {
        const ctx = await loadFixture(deployFunded);
        const { vault, referee, players } = ctx;
        const { id, seats } = await openGame(ctx, "given back", 2);
        await vault.connect(referee).refund(id);

        await expect(vault.connect(referee).open(idOf("again"), "ludo", STAKE, FEE, seats))
          .to.be.revertedWithCustomError(vault, "NonceUsed")
          .withArgs(players[0].address, seats[0].nonce);
        await openGame(ctx, "asked anew", 2);
        expect(await vault.totalLocked()).to.equal(STAKE * 2n);
      });

      it("refuses a signature over any other game, stake, fee, commit, nonce or deadline", async () => {
        const ctx = await loadFixture(deployFunded);
        const { diamonds, vault, referee, players } = ctx;
        const [alice, bob] = players;
        const deadline = await soon();
        const honest = await seatOf(ctx, bob, "b:1", { deadline });
        const variants: Array<[string, Terms]> = [
          ["game", { game: "hokm" }],
          ["amount", { amount: STAKE + 1n }],
          ["fee", { feeBps: FEE + 1 }],
          ["commit", { commit: commitOf(secretFor("other")) }],
          ["nonce", { nonce: ethers.id("other nonce") }],
          ["deadline", { deadline: deadline + 1n }],
        ];

        for (const [label, terms] of variants) {
          // What the referee presents is a stake of ludo at STAKE and FEE; what alice signed differs in one thing.
          const presented = await stakeOf(alice.address, `b:0:${label}`, { deadline });
          const signature = await payFor(ctx, alice, { ...presented, ...terms });
          await expect(vault.connect(referee).open(idOf(`b:${label}`), "ludo", STAKE, FEE, [seated(presented, signature), honest]), label)
            .to.be.revertedWithCustomError(vault, "InvalidSignature")
            .withArgs(alice.address);
        }
        expect(await diamonds.balanceOf(alice.address)).to.equal(PURSE);
      });

      it("refuses a payment of any other amount, to any other payee, of a later start, or that somebody else signed", async () => {
        const ctx = await loadFixture(deployFunded);
        const { vault, referee, outsider, players } = ctx;
        const [alice, bob] = players;
        const stake = await stakeOf(alice.address, "p:0");
        const honest = await seatOf(ctx, bob, "p:1");

        // The stake is the honest one in each: only the payment for it is wrong.
        const wrong: Array<[string, Signer, Paid]> = [
          ["a unit less", alice, { value: STAKE - 1n }],
          ["a unit more", alice, { value: STAKE + 1n }],
          ["another payee", alice, { to: outsider.address }],
          ["a later start", alice, { validAfter: 1n }],
          ["the referee's signature", referee, {}],
          ["the other player's signature", bob, {}],
        ];
        for (const [what, by, paid] of wrong) {
          await expect(vault.connect(referee).open(idOf("p"), "ludo", STAKE, FEE, [seated(stake, await payFor(ctx, by, stake, paid)), honest]), what)
            .to.be.revertedWithCustomError(vault, "InvalidSignature")
            .withArgs(alice.address);
        }

        await vault.connect(referee).open(idOf("p"), "ludo", STAKE, FEE, [seated(stake, await payFor(ctx, alice, stake)), honest]);
      });

      it("refuses a signature over the stake itself, which pays nothing", async () => {
        const ctx = await loadFixture(deployFunded);
        const { vault, referee, players } = ctx;
        const [alice, bob] = players;
        const stake = await stakeOf(alice.address, "bare:0");
        const bare = await alice.signTypedData(await domainOf(vault), STAKE_TYPES, stake);

        await expect(vault.connect(referee).open(idOf("bare"), "ludo", STAKE, FEE, [seated(stake, bare), await seatOf(ctx, bob, "bare:1")]))
          .to.be.revertedWithCustomError(vault, "InvalidSignature")
          .withArgs(alice.address);
      });

      it("lets nobody but the vault use a signed stake, the referee included", async () => {
        const ctx = await loadFixture(deployFunded);
        const { diamonds, vault, referee, players } = ctx;
        const seat = await seatOf(ctx, players[0], "by hand");
        const digest = await vault.stakeDigest(seat.player, "ludo", STAKE, FEE, seat.commit, seat.nonce, seat.deadline);
        const to = await vault.getAddress();

        await expect(diamonds.connect(referee).receiveWithAuthorization(seat.player, to, STAKE, 0n, seat.deadline, digest, seat.signature))
          .to.be.revertedWithCustomError(diamonds, "CallerNotPayee")
          .withArgs(referee.address, to);
      });

      it("refuses a signature made for another vault or another chain", async () => {
        const ctx = await loadFixture(deployFunded);
        const { diamonds, vault, admin, referee, players } = ctx;
        const [alice, bob] = players;
        const other = await ethers.deployContract(
          "ArcadeVault",
          [await diamonds.getAddress(), admin.address, referee.address, FEE, MAX_STAKE, RECLAIM_AFTER],
          admin,
        );
        const there = { ...ctx, vault: other };
        const stake = await stakeOf(alice.address, "x:0");
        const honest = await seatOf(ctx, bob, "x:1");

        const forOther = seated(stake, await payFor(there, alice, stake));
        await expect(vault.connect(referee).open(idOf("x1"), "ludo", STAKE, FEE, [forOther, honest]))
          .to.be.revertedWithCustomError(vault, "InvalidSignature")
          .withArgs(alice.address);

        // Paid to this vault, for a stake at the other one, and for one on another chain.
        for (const domain of [await domainOf(other), await domainOf(vault, 1n)]) {
          await expect(vault.connect(referee).open(idOf("x2"), "ludo", STAKE, FEE, [seated(stake, await payFor(ctx, alice, stake, { domain })), honest]))
            .to.be.revertedWithCustomError(vault, "InvalidSignature")
            .withArgs(alice.address);
        }

        await other.connect(referee).open(idOf("x1"), "ludo", STAKE, FEE, [forOther, await seatOf(there, bob, "x:1")]);
        expect(await diamonds.balanceOf(other)).to.equal(STAKE * 2n);
      });

      it("computes the digest a wallet signs", async () => {
        const { vault, players } = await loadFixture(deployFunded);
        const value = {
          player: players[0].address,
          game: "backgammon",
          amount: STAKE,
          feeBps: FEE,
          commit: commitOf(secretFor("digest")),
          nonce: ethers.id("nonce:digest"),
          deadline: 1_900_000_000n,
        };

        const expected = ethers.TypedDataEncoder.hash(await domainOf(vault), STAKE_TYPES, value);
        expect(
          await vault.stakeDigest(value.player, value.game, value.amount, value.feeBps, value.commit, value.nonce, value.deadline),
        ).to.equal(expected);
      });

      it("takes a stake a contract wallet's owner signed (ERC-1271), refuses a stranger's, and pays the wallet", async () => {
        const ctx = await loadFixture(deployFunded);
        const { diamonds, vault, admin, referee, players } = ctx;
        const [alice, bob, carol] = players;
        const wallet = await ethers.deployContract("ContractWallet", [alice.address], admin);
        const address = await wallet.getAddress();
        await diamonds.mint(address, STAKE);
        const stake = await stakeOf(address, "w:0");
        const honest = await seatOf(ctx, bob, "w:1");

        await expect(vault.connect(referee).open(idOf("w"), "ludo", STAKE, FEE, [seated(stake, await payFor(ctx, carol, stake)), honest]))
          .to.be.revertedWithCustomError(vault, "InvalidSignature")
          .withArgs(address);

        await vault.connect(referee).open(idOf("w"), "ludo", STAKE, FEE, [seated(stake, await payFor(ctx, alice, stake)), honest]);
        expect(await vault.lockedOf(address)).to.equal(STAKE);
        expect(await diamonds.balanceOf(address)).to.equal(0n);

        await vault.connect(referee).settle(idOf("w"), 1n, [secretFor("w:0"), secretFor("w:1")]);
        expect(await diamonds.balanceOf(address)).to.equal(STAKE * 2n - (STAKE * 2n * BigInt(FEE)) / 10_000n);
      });

      it("lets a player take back a stake they signed, by cancelling its payment", async () => {
        const ctx = await loadFixture(deployFunded);
        const { diamonds, vault, referee, players } = ctx;
        const seats = [await seatOf(ctx, players[0], "k:0"), await seatOf(ctx, players[1], "k:1")];
        const { player, commit, nonce, deadline } = seats[1];

        await cancelPayment(diamonds, players[1], await vault.stakeDigest(player, "ludo", STAKE, FEE, commit, nonce, deadline));
        await expect(vault.connect(referee).open(idOf("k"), "ludo", STAKE, FEE, seats))
          .to.be.revertedWithCustomError(vault, "NonceUsed")
          .withArgs(players[1].address, seats[1].nonce);
        expect(await diamonds.balanceOf(players[0].address)).to.equal(PURSE);
      });
    });
  });

  describe("settling a game", () => {
    it("pays the pot less the fee into a single winner's wallet and keeps the fee", async () => {
      const ctx = await loadFixture(deployFunded);
      const { diamonds, vault, referee, players } = ctx;
      const { id, secrets } = await openGame(ctx, "single", 4);
      const pot = STAKE * 4n;
      const cut = (pot * BigInt(FEE)) / 10_000n;

      const tx = await vault.connect(referee).settle(id, 1n << 2n, secrets);

      await expect(tx).to.emit(vault, "Settled").withArgs(id, 4n, pot - cut, cut, secrets);
      await expect(tx).to.emit(vault, "Paid").withArgs(id, players[2].address, pot - cut);
      expect(await diamonds.balanceOf(players[2].address)).to.equal(PURSE - STAKE + pot - cut);
      for (const i of [0, 1, 3]) {
        expect(await diamonds.balanceOf(players[i].address)).to.equal(PURSE - STAKE);
      }
      for (let i = 0; i < 4; i++) {
        expect(await vault.lockedOf(players[i].address)).to.equal(0n);
      }
      expect(await vault.fees()).to.equal(cut);
      expect(await vault.totalLocked()).to.equal(0n);
      expect((await vault.gameOf(id)).status).to.equal(2n);
      expect(await vault.solvent()).to.equal(true);
      expect(await diamonds.balanceOf(vault)).to.equal((await vault.totalLocked()) + (await vault.fees()));
    });

    it("splits the pot between a team of two", async () => {
      const ctx = await loadFixture(deployFunded);
      const { diamonds, vault, referee, players } = ctx;
      const { id, secrets } = await openGame(ctx, "team", 4, { game: "hokm" });
      const pot = STAKE * 4n;
      const share = (pot - (pot * BigInt(FEE)) / 10_000n) / 2n;

      await vault.connect(referee).settle(id, (1n << 1n) | (1n << 3n), secrets);

      expect(await diamonds.balanceOf(players[1].address)).to.equal(PURSE - STAKE + share);
      expect(await diamonds.balanceOf(players[3].address)).to.equal(PURSE - STAKE + share);
      expect(await diamonds.balanceOf(players[0].address)).to.equal(PURSE - STAKE);
      expect(await diamonds.balanceOf(players[2].address)).to.equal(PURSE - STAKE);
    });

    it("gives what a split leaves over to the fee, so the pot is paid to the last wei", async () => {
      const ctx = await loadFixture(deployFunded);
      const { vault, referee } = ctx;
      const { id, secrets } = await openGame(ctx, "dust", 3, { amount: 7n });

      await vault.connect(referee).settle(id, 0b011n, secrets);

      const pot = 21n;
      const cut = (pot * BigInt(FEE)) / 10_000n;
      const share = (pot - cut) / 2n;
      expect(await vault.fees()).to.equal(pot - share * 2n);
      expect(await vault.totalLocked()).to.equal(0n);
      expect(await vault.solvent()).to.equal(true);
    });

    it("pays a game at the fee it was opened at, whatever the fee is now", async () => {
      const ctx = await loadFixture(deployFunded);
      const { diamonds, vault, admin, referee, players } = ctx;
      const { id, secrets } = await openGame(ctx, "kept fee", 2);

      await vault.connect(admin).setFee(1000);
      await vault.connect(referee).settle(id, 1n, secrets);

      const pot = STAKE * 2n;
      expect(await diamonds.balanceOf(players[0].address)).to.equal(PURSE - STAKE + pot - (pot * BigInt(FEE)) / 10_000n);
    });

    it("refuses no winner, a seat that is not there, and anybody but the referee", async () => {
      const ctx = await loadFixture(deployFunded);
      const { vault, admin, referee, players } = ctx;
      const { id, secrets } = await openGame(ctx, "who wins", 3);

      await expect(vault.connect(referee).settle(id, 0n, secrets)).to.be.revertedWithCustomError(vault, "BadWinners").withArgs(0n);
      await expect(vault.connect(referee).settle(id, 1n << 3n, secrets))
        .to.be.revertedWithCustomError(vault, "BadWinners")
        .withArgs(8n);
      await expect(vault.connect(admin).settle(id, 1n, secrets)).to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");
      await expect(vault.connect(players[0]).settle(id, 1n, secrets)).to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");
    });

    it("refuses secrets that do not open the commits the players signed", async () => {
      const ctx = await loadFixture(deployFunded);
      const { vault, referee } = ctx;
      const { id, secrets } = await openGame(ctx, "secrets", 3);

      await expect(vault.connect(referee).settle(id, 1n, secrets.slice(0, 2))).to.be.revertedWithCustomError(vault, "BadSecrets");
      await expect(vault.connect(referee).settle(id, 1n, [secrets[0], secrets[2], secrets[1]])).to.be.revertedWithCustomError(vault, "BadSecrets");
      await expect(vault.connect(referee).settle(id, 1n, [secrets[0], secrets[1], ethers.id("guess")])).to.be.revertedWithCustomError(vault, "BadSecrets");

      await vault.connect(referee).settle(id, 1n, secrets);
    });

    it("pays a game while new games are paused, and never pays one twice", async () => {
      const ctx = await loadFixture(deployFunded);
      const { vault, admin, referee } = ctx;
      const { id, secrets } = await openGame(ctx, "paused", 2);

      await vault.connect(admin).pause();
      await vault.connect(referee).settle(id, 1n, secrets);

      await expect(vault.connect(referee).settle(id, 1n, secrets)).to.be.revertedWithCustomError(vault, "GameNotOpen").withArgs(id);
      await expect(vault.connect(referee).settle(idOf("never"), 1n, secrets)).to.be.revertedWithCustomError(vault, "GameNotOpen").withArgs(idOf("never"));
    });
  });

  describe("refunds and reclaims", () => {
    it("refunds every stake into its player's wallet with no fee, for the referee alone", async () => {
      const ctx = await loadFixture(deployFunded);
      const { diamonds, vault, admin, referee, players } = ctx;
      const { id } = await openGame(ctx, "refund", 3);

      await expect(vault.connect(admin).refund(id)).to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");

      const tx = await vault.connect(referee).refund(id);
      await expect(tx).to.emit(vault, "Refunded").withArgs(id);
      await expect(tx).to.emit(vault, "Returned").withArgs(id, players[2].address, STAKE);

      for (let i = 0; i < 3; i++) {
        expect(await diamonds.balanceOf(players[i].address)).to.equal(PURSE);
        expect(await vault.lockedOf(players[i].address)).to.equal(0n);
      }
      expect(await vault.fees()).to.equal(0n);
      expect(await vault.totalLocked()).to.equal(0n);
      expect(await diamonds.balanceOf(vault)).to.equal(0n);
      expect((await vault.gameOf(id)).status).to.equal(3n);
      await expect(vault.connect(referee).refund(id)).to.be.revertedWithCustomError(vault, "GameNotOpen").withArgs(id);
    });

    it("lets anybody return an unpaid game's stakes once the delay has passed, and not before", async () => {
      const ctx = await loadFixture(deployFunded);
      const { diamonds, vault, admin, referee, outsider, players } = ctx;
      const { id, secrets } = await openGame(ctx, "reclaim", 2);
      const openedAt = (await vault.gameOf(id)).openedAt;
      const due = openedAt + RECLAIM_AFTER;

      await networkHelpers.time.setNextBlockTimestamp(due - 1n);
      await expect(vault.connect(outsider).reclaim(id)).to.be.revertedWithCustomError(vault, "TooEarly").withArgs(id, due);

      await vault.connect(admin).pause();
      await networkHelpers.time.setNextBlockTimestamp(due);
      await expect(vault.connect(outsider).reclaim(id)).to.emit(vault, "Reclaimed").withArgs(id, outsider.address);

      expect(await diamonds.balanceOf(players[0].address)).to.equal(PURSE);
      expect(await diamonds.balanceOf(players[1].address)).to.equal(PURSE);
      expect(await vault.totalLocked()).to.equal(0n);
      expect(await diamonds.balanceOf(vault)).to.equal(0n);
      expect((await vault.gameOf(id)).status).to.equal(4n);
      await expect(vault.connect(referee).settle(id, 1n, secrets)).to.be.revertedWithCustomError(vault, "GameNotOpen").withArgs(id);
      await expect(vault.connect(outsider).reclaim(id)).to.be.revertedWithCustomError(vault, "GameNotOpen").withArgs(id);
    });

    it("cannot reclaim a game that was paid", async () => {
      const ctx = await loadFixture(deployFunded);
      const { vault, referee, outsider } = ctx;
      const { id, secrets } = await openGame(ctx, "paid", 2);

      await vault.connect(referee).settle(id, 1n, secrets);
      await networkHelpers.time.increase(RECLAIM_AFTER + 1n);

      await expect(vault.connect(outsider).reclaim(id)).to.be.revertedWithCustomError(vault, "GameNotOpen").withArgs(id);
    });
  });

  describe("role administration", () => {
    it("lets the admin set the fee from 1% to 15% and the ceiling above nothing", async () => {
      const { vault, admin, players } = await loadFixture(deploy);

      await expect(vault.connect(admin).setFee(1500)).to.emit(vault, "FeeChanged").withArgs(FEE, 1500);
      await expect(vault.connect(admin).setFee(100)).to.emit(vault, "FeeChanged").withArgs(1500, 100);
      await expect(vault.connect(admin).setFee(1501)).to.be.revertedWithCustomError(vault, "FeeOutOfRange").withArgs(1501);
      await expect(vault.connect(admin).setFee(99)).to.be.revertedWithCustomError(vault, "FeeOutOfRange").withArgs(99);
      await expect(vault.connect(admin).setFee(0)).to.be.revertedWithCustomError(vault, "FeeOutOfRange").withArgs(0);
      await expect(vault.connect(admin).setMaxStake(1n)).to.emit(vault, "MaxStakeChanged").withArgs(MAX_STAKE, 1n);
      await expect(vault.connect(admin).setMaxStake(0n)).to.be.revertedWithCustomError(vault, "ZeroAmount");

      await expect(vault.connect(players[0]).setFee(0)).to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");
      await expect(vault.connect(players[0]).setMaxStake(5n)).to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");
      await expect(vault.connect(players[0]).pause()).to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");
    });

    it("hands the vault to a new owner only once they accept, with the pauser role", async () => {
      const { vault, admin, players, outsider } = await loadFixture(deploy);
      const ownerRole = await vault.DEFAULT_ADMIN_ROLE();
      const pauser = await vault.PAUSER_ROLE();

      await expect(vault.connect(players[0]).beginDefaultAdminTransfer(players[0].address))
        .to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");
      await expect(vault.connect(admin).grantRole(ownerRole, outsider.address))
        .to.be.revertedWithCustomError(vault, "AccessControlEnforcedDefaultAdminRules");

      await vault.connect(admin).beginDefaultAdminTransfer(players[0].address);
      expect(await vault.owner()).to.equal(admin.address);
      await expect(vault.connect(outsider).acceptDefaultAdminTransfer())
        .to.be.revertedWithCustomError(vault, "AccessControlInvalidDefaultAdmin")
        .withArgs(outsider.address);

      await vault.connect(admin).cancelDefaultAdminTransfer();
      await expect(vault.connect(players[0]).acceptDefaultAdminTransfer())
        .to.be.revertedWithCustomError(vault, "AccessControlInvalidDefaultAdmin");

      await vault.connect(admin).beginDefaultAdminTransfer(outsider.address);
      await vault.connect(outsider).acceptDefaultAdminTransfer();

      expect(await vault.owner()).to.equal(outsider.address);
      expect(await vault.hasRole(ownerRole, admin.address)).to.equal(false);
      expect(await vault.hasRole(pauser, admin.address)).to.equal(false);
      expect(await vault.hasRole(pauser, outsider.address)).to.equal(true);
      await expect(vault.connect(admin).setFee(600)).to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");
      await expect(vault.connect(admin).pause()).to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");
      await expect(vault.connect(outsider).setFee(600)).to.emit(vault, "FeeChanged").withArgs(FEE, 600);
      await expect(vault.connect(outsider).pause()).to.emit(vault, "Paused");
    });

    it("lets the admin give one game its own fee from 1% to 15%, and send it back to the shared one", async () => {
      const { vault, admin, players } = await loadFixture(deploy);
      const hokm = ethers.id("hokm");

      await expect(vault.connect(admin).setGameFee("hokm", 1200))
        .to.emit(vault, "GameFeeChanged")
        .withArgs(hokm, "hokm", 0, 1200);
      expect(await vault.gameFee(hokm)).to.equal(1200n);
      expect(await vault.feeOf("hokm")).to.equal(1200n);
      expect(await vault.feeOf("ludo")).to.equal(BigInt(FEE));

      await vault.connect(admin).setFee(700);
      expect(await vault.feeOf("hokm")).to.equal(1200n);
      expect(await vault.feeOf("ludo")).to.equal(700n);

      await expect(vault.connect(admin).setGameFee("hokm", 1501)).to.be.revertedWithCustomError(vault, "FeeOutOfRange").withArgs(1501);
      await expect(vault.connect(admin).setGameFee("hokm", 99)).to.be.revertedWithCustomError(vault, "FeeOutOfRange").withArgs(99);
      await expect(vault.connect(players[0]).setGameFee("hokm", 100)).to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");

      await expect(vault.connect(admin).setGameFee("hokm", 0))
        .to.emit(vault, "GameFeeChanged")
        .withArgs(hokm, "hokm", 1200, 0);
      expect(await vault.feeOf("hokm")).to.equal(700n);
    });

    it("opens a game only at its own fee, and pays it at that fee", async () => {
      const ctx = await loadFixture(deployFunded);
      const { vault, admin, referee, players } = ctx;
      await vault.connect(admin).setGameFee("hokm", 1500);

      const seats = [await seatOf(ctx, players[0], "hokm:0", { game: "hokm" }), await seatOf(ctx, players[1], "hokm:1", { game: "hokm" })];
      await expect(vault.connect(referee).open(idOf("hokm"), "hokm", STAKE, FEE, seats))
        .to.be.revertedWithCustomError(vault, "FeeMismatch")
        .withArgs(FEE, 1500);

      const { id, secrets } = await openGame(ctx, "hokm at 15%", 2, { game: "hokm", feeBps: 1500 });
      await openGame(ctx, "ludo at the shared fee", 2);
      await vault.connect(referee).settle(id, 1n, secrets);

      const pot = STAKE * 2n;
      expect(await vault.fees()).to.equal((pot * 1500n) / 10_000n);
    });

    it("lets the admin move the referee role in one call, and nobody else", async () => {
      const ctx = await loadFixture(deployFunded);
      const { diamonds, vault, admin, referee, outsider, players } = ctx;
      const role = await vault.REFEREE_ROLE();
      const { id, secrets } = await openGame(ctx, "handover", 2);

      await expect(vault.connect(referee).setReferee(referee.address)).to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");
      await expect(vault.connect(admin).setReferee(ethers.ZeroAddress)).to.be.revertedWithCustomError(vault, "ZeroAddress");

      await expect(vault.connect(admin).setReferee(outsider.address))
        .to.emit(vault, "RefereeChanged")
        .withArgs(referee.address, outsider.address);
      expect(await vault.referee()).to.equal(outsider.address);
      expect(await vault.hasRole(role, referee.address)).to.equal(false);
      expect(await vault.hasRole(role, outsider.address)).to.equal(true);

      await expect(vault.connect(referee).settle(id, 1n, secrets)).to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");
      await vault.connect(outsider).settle(id, 1n, secrets);
      expect(await diamonds.balanceOf(players[0].address)).to.be.greaterThan(PURSE);
    });

    it("pays the fees taken to the admin's choice, and no more than were taken", async () => {
      const ctx = await loadFixture(deployFunded);
      const { diamonds, vault, admin, referee, outsider, players } = ctx;
      const { id, secrets } = await openGame(ctx, "fees", 2);
      await vault.connect(referee).settle(id, 1n, secrets);
      const fees = await vault.fees();

      await expect(vault.connect(admin).withdrawFees(outsider.address, fees + 1n))
        .to.be.revertedWithCustomError(vault, "InsufficientFees")
        .withArgs(fees, fees + 1n);
      await expect(vault.connect(admin).withdrawFees(ethers.ZeroAddress, fees)).to.be.revertedWithCustomError(vault, "ZeroAddress");
      await expect(vault.connect(admin).withdrawFees(outsider.address, 0n)).to.be.revertedWithCustomError(vault, "ZeroAmount");
      await expect(vault.connect(players[0]).withdrawFees(players[0].address, fees))
        .to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");

      await expect(vault.connect(admin).withdrawFees(outsider.address, fees))
        .to.emit(vault, "FeesWithdrawn")
        .withArgs(outsider.address, fees);
      expect(await diamonds.balanceOf(outsider.address)).to.equal(fees);
      expect(await vault.fees()).to.equal(0n);
      expect(await vault.solvent()).to.equal(true);
    });

    it("takes no NURA at all, and counts Diamonds sent by a plain transfer as nobody's", async () => {
      const ctx = await loadFixture(deployFunded);
      const { diamonds, vault, admin, players } = ctx;

      await expect(players[0].sendTransaction({ to: await vault.getAddress(), value: STAKE })).to.be.revert(ethers);
      expect(await ethers.provider.getBalance(await vault.getAddress())).to.equal(0n);

      await diamonds.connect(players[0]).transfer(vault, STAKE);
      expect(await vault.lockedOf(players[0].address)).to.equal(0n);
      expect(await vault.totalLocked()).to.equal(0n);
      expect(await vault.fees()).to.equal(0n);
      expect(await vault.solvent()).to.equal(true);
      await expect(vault.connect(admin).withdrawFees(admin.address, 1n))
        .to.be.revertedWithCustomError(vault, "InsufficientFees")
        .withArgs(0n, 1n);
    });

    it("stops a referee whose role was revoked, and lets a new one pay the game", async () => {
      const ctx = await loadFixture(deployFunded);
      const { vault, admin, referee, outsider } = ctx;
      const { id, secrets } = await openGame(ctx, "revoked", 2);
      const role = await vault.REFEREE_ROLE();

      await vault.connect(admin).revokeRole(role, referee.address);
      await expect(vault.connect(referee).settle(id, 1n, secrets)).to.be.revertedWithCustomError(vault, "AccessControlUnauthorizedAccount");

      await vault.connect(admin).grantRole(role, outsider.address);
      await vault.connect(outsider).settle(id, 1n, secrets);
    });
  });

  describe("accounting", () => {
    it("stays solvent to the wei across games in play, splits, odd stakes, refunds and the largest fee", async () => {
      const ctx = await loadFixture(deployFunded);
      const { diamonds, vault, admin, referee } = ctx;
      await vault.connect(admin).setFee(1_500);
      await openGame(ctx, "in play throughout", 2, { feeBps: 1_500 });

      const amounts = [1n, 7n, 9_999n, STAKE + 3n];
      for (const [k, amount] of amounts.entries()) {
        const count = 3 + k * 2;
        const paid = await openGame(ctx, `paid ${k}`, count, { amount, feeBps: 1_500 });
        const back = await openGame(ctx, `given back ${k}`, count, { amount, feeBps: 1_500 });
        await vault.connect(referee).settle(paid.id, (1n << BigInt(count)) - 2n, paid.secrets);
        await vault.connect(referee).refund(back.id);
        expect(await diamonds.balanceOf(vault)).to.equal((await vault.totalLocked()) + (await vault.fees()));
      }
      expect(await vault.totalLocked()).to.equal(STAKE * 2n);
      expect(await vault.solvent()).to.equal(true);
    });

    it("says it is not solvent when the token's owner burns what it holds, and is again once it is minted back", async () => {
      const ctx = await loadFixture(deployFunded);
      const { diamonds, vault, admin } = ctx;
      await openGame(ctx, "burnt", 2);

      await diamonds.connect(admin).adminBurn(vault, 1n);
      expect(await vault.solvent()).to.equal(false);
      await diamonds.connect(admin).mint(vault, 1n);
      expect(await vault.solvent()).to.equal(true);
    });
  });

  (measuring ? describe : describe.skip)("gas", () => {
    it("opens and settles two, four and nine players within bounds", async () => {
      const ctx = await loadFixture(deployFunded);
      const { vault, referee } = ctx;
      const used: string[] = [];

      for (const count of [2, 4, 9]) {
        const seats = [];
        for (let i = 0; i < count; i++) {
          seats.push(await seatOf(ctx, ctx.players[i], `gas${count}:${i}`, { game: "poker" }));
        }
        const id = idOf(`gas${count}`);
        const opened = await (await vault.connect(referee).open(id, "poker", STAKE, FEE, seats)).wait();
        const secrets = seats.map((_, i) => secretFor(`gas${count}:${i}`));
        const settled = await (await vault.connect(referee).settle(id, 1n, secrets)).wait();

        used.push(`${count} seats: open ${opened!.gasUsed}, settle ${settled!.gasUsed}`);
        expect(opened!.gasUsed).to.be.lessThan(BigInt(200_000 + count * 100_000));
        expect(settled!.gasUsed).to.be.lessThan(BigInt(60_000 + count * 20_000));
      }

      console.log(`      ${used.join("; ")}`);
    });
  });
});
