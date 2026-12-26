import { expect } from "chai";
import hre, { network } from "hardhat";

import { cancelPayment, signPayment } from "./diamonds.ts";

const { ethers, networkHelpers } = await network.getOrCreate();
const { loadFixture, time } = networkHelpers;

/** Coverage instruments the bytecode, so gas measured under it says nothing about the deployed contract. */
const measuring = hre.globalOptions.coverage !== true;

const DIAMOND = 10n ** 18n;
const STAKE = 5n * DIAMOND;
const PURSE = 10_000n * DIAMOND;
const WINDOW = 90n;
const HOUR = 3600n;
const DAY = 24n * HOUR;
const WEEK = 7n * DAY;

const OPEN = 1n;
const SETTLED = 2n;
const REFUNDED = 3n;
const CANCELLED = 4n;
const EXPIRED = 5n;

const TERMS_TYPES = {
  Terms: [
    { name: "market", type: "bytes32" },
    { name: "game", type: "bytes32" },
    { name: "outcomes", type: "uint8" },
    { name: "closesAt", type: "uint64" },
    { name: "feeBps", type: "uint16" },
    { name: "maxStake", type: "uint256" },
    { name: "maxPerBettor", type: "uint256" },
    { name: "maxPool", type: "uint256" },
    { name: "minBettors", type: "uint32" },
    { name: "minOutcomes", type: "uint8" },
  ],
};

const TICKET_TYPES = {
  Ticket: [
    { name: "id", type: "bytes32" },
    { name: "market", type: "bytes32" },
    { name: "terms", type: "bytes32" },
    { name: "bettor", type: "address" },
    { name: "outcome", type: "uint8" },
    { name: "amount", type: "uint256" },
    { name: "deadline", type: "uint64" },
  ],
};

const marketOf = (label: string) => ethers.id(`market:${label}`);
const ticketOf = (label: string) => ethers.id(`ticket:${label}`);
const gameOf = (label: string) => ethers.id(`game:${label}`);

type Signer = Awaited<ReturnType<typeof ethers.getSigners>>[number];

type Terms = {
  market: string;
  game: string;
  outcomes: number;
  closesAt: bigint;
  feeBps: number;
  maxStake: bigint;
  maxPerBettor: bigint;
  maxPool: bigint;
  minBettors: number;
  minOutcomes: number;
};

type Ticket = {
  id: string;
  market: string;
  terms: string;
  bettor: string;
  outcome: number;
  amount: bigint;
  deadline: bigint;
};

type Domain = { name: string; version: string; chainId: bigint; verifyingContract: string };

/** What a test changes in a ticket: `by` signs it in the operator's place, `payer` its payment in the bettor's. */
type Change = Partial<Ticket> & { by?: Signer; domain?: Domain; payer?: Signer };

// Fixtures must be named module-scope functions: loadFixture keys its snapshot on the
// function reference, so an inline arrow would re-run the setup every time instead of
// reverting to a snapshot.

const DISPUTE = 15n * 60n;

/** The bettors, the admin and the outsider hold PURSE Diamonds each. `server` stands for Arcade's, which sends what others sign. */
async function deployAt(disputeWindow: bigint) {
  const [admin, operator, alice, bob, carol, dave, erin, outsider, server] = await ethers.getSigners();
  const diamonds = await ethers.deployContract("ArcadeDiamonds", [admin.address], admin);
  const markets = await ethers.deployContract("ArcadeMarkets", [await diamonds.getAddress(), admin.address, operator.address, disputeWindow], admin);
  for (const holder of [admin, alice, bob, carol, dave, erin, outsider]) {
    await diamonds.mint(holder.address, PURSE);
  }

  return { diamonds, markets, admin, operator, alice, bob, carol, dave, erin, outsider, server };
}

async function deploy() {
  return deployAt(0n);
}

/** The markets with a dispute window, as a real deployment has. */
async function deployWithWindow() {
  return deployAt(DISPUTE);
}

type Ctx = Awaited<ReturnType<typeof deploy>>;
type Markets = Ctx["markets"];

async function latest() {
  const block = await ethers.provider.getBlock("latest");
  return BigInt(block!.timestamp);
}

async function domainOf(markets: Markets, chainId?: bigint): Promise<Domain> {
  return {
    name: "ArcadeMarkets",
    version: "1",
    chainId: chainId ?? (await ethers.provider.getNetwork()).chainId,
    verifyingContract: await markets.getAddress(),
  };
}

/** A market's terms as the Arcade server writes them: a game of two outcomes, open for its window. */
async function termsOf(label: string, change: Partial<Terms> = {}): Promise<Terms> {
  return {
    market: marketOf(label),
    game: gameOf(label),
    outcomes: 2,
    closesAt: (await latest()) + WINDOW,
    feeBps: 0,
    maxStake: 500n * DIAMOND,
    maxPerBettor: 1_000n * DIAMOND,
    maxPool: 100_000n * DIAMOND,
    minBettors: 2,
    minOutcomes: 2,
    ...change,
  };
}

const hashOf = (terms: Terms) => ethers.TypedDataEncoder.hashStruct("Terms", TERMS_TYPES, terms);

/** Who signs for a wallet: the signer whose address it is, or the outsider for one nobody here holds. */
const signerOf = (ctx: Ctx, address: string) =>
  [ctx.admin, ctx.alice, ctx.bob, ctx.carol, ctx.dave, ctx.erin].find((signer) => signer.address === address) ?? ctx.outsider;

/**
 * One position as the server allows it, signed with the operator's key unless `by` says otherwise,
 * and its payment, signed by its bettor unless `payer` does.
 */
async function ticketFor(ctx: Ctx, terms: Terms, label: string, bettor: string, outcome: number, amount: bigint, change: Change = {}) {
  const ticket: Ticket = {
    id: change.id ?? ticketOf(label),
    market: change.market ?? terms.market,
    terms: change.terms ?? hashOf(terms),
    bettor: change.bettor ?? bettor,
    outcome: change.outcome ?? outcome,
    amount: change.amount ?? amount,
    deadline: change.deadline ?? (await latest()) + 120n,
  };
  const domain = change.domain ?? (await domainOf(ctx.markets));
  const signature = await (change.by ?? ctx.operator).signTypedData(domain, TICKET_TYPES, ticket);
  const payment = await payFor(ctx, change.payer ?? signerOf(ctx, ticket.bettor), ticket, {}, domain);

  return { ticket, signature, payment };
}

/** `payer`'s signature over the payment for one ticket: its amount, to its contract, until its deadline, with its digest as the nonce. */
async function payFor(ctx: Ctx, payer: Signer, ticket: Ticket, change: { to?: string; value?: bigint; validAfter?: bigint } = {}, domain?: Domain) {
  const at = domain ?? (await domainOf(ctx.markets));

  return signPayment(ctx.diamonds, payer, {
    from: ticket.bettor,
    to: change.to ?? at.verifyingContract,
    value: change.value ?? ticket.amount,
    validAfter: change.validAfter,
    validBefore: ticket.deadline,
    nonce: ethers.TypedDataEncoder.hash(at, TICKET_TYPES, ticket),
  });
}

/** `from` signs one position at its ticket's amount, and the server sends it. */
async function bet(ctx: Ctx, terms: Terms, label: string, from: Signer, outcome: number, amount: bigint, change: Change = {}) {
  const { ticket, signature, payment } = await ticketFor(ctx, terms, label, from.address, outcome, amount, change);
  const tx = await ctx.markets.connect(ctx.server).place(terms, ticket, signature, payment);

  return { ticket, signature, payment, tx };
}

async function closed(terms: Terms) {
  await time.increaseTo(terms.closesAt);
}

/** What one claim paid `bettor`, sent by the server as Arcade's does: nobody else is paid anything. */
async function claimed(ctx: Ctx, bettor: Signer, tickets: string[]) {
  const { diamonds, markets, server } = ctx;
  const [before, held] = [await diamonds.balanceOf(bettor), await diamonds.balanceOf(markets)];
  await markets.connect(server).claim(tickets);
  const paid = (await diamonds.balanceOf(bettor)) - before;
  expect(held - (await diamonds.balanceOf(markets))).to.equal(paid);

  return paid;
}

/** The contract holds every stake, share and refund it owes and its fees, to the wei. */
async function books({ diamonds, markets }: Ctx) {
  expect(await diamonds.balanceOf(markets)).to.equal((await markets.owed()) + (await markets.fees()));
  expect(await markets.solvent()).to.equal(true);
}

describe("ArcadeMarkets", () => {
  describe("deployment", () => {
    it("stores the Diamonds, the operator and the roles, and owes nothing", async () => {
      const { diamonds, markets, admin, operator } = await loadFixture(deploy);

      expect(await markets.diamonds()).to.equal(await diamonds.getAddress());
      expect(await markets.operator()).to.equal(operator.address);
      expect(await markets.defaultAdmin()).to.equal(admin.address);
      expect(await markets.hasRole(await markets.PAUSER_ROLE(), admin.address)).to.equal(true);
      expect(await markets.hasRole(await markets.OPERATOR_ROLE(), operator.address)).to.equal(true);
      expect(await markets.hasRole(await markets.OPERATOR_ROLE(), admin.address)).to.equal(false);
      expect(await markets.owed()).to.equal(0n);
      expect(await markets.fees()).to.equal(0n);
      expect(await markets.disputeWindow()).to.equal(0n);
      expect(await markets.solvent()).to.equal(true);

      await expect(markets.deploymentTransaction()!).to.emit(markets, "OperatorChanged").withArgs(ethers.ZeroAddress, operator.address);
      await expect(markets.deploymentTransaction()!).to.emit(markets, "DisputeWindowChanged").withArgs(0, 0);
    });

    it("refuses no Diamonds, a zero owner or operator and a dispute window over a day, and takes a day", async () => {
      const { diamonds, admin, operator } = await loadFixture(deploy);
      const factory = await ethers.getContractFactory("ArcadeMarkets");
      const token = await diamonds.getAddress();

      await expect(factory.deploy(ethers.ZeroAddress, admin.address, operator.address, 0)).to.be.revertedWithCustomError(factory, "ZeroAddress");
      await expect(factory.deploy(token, ethers.ZeroAddress, operator.address, 0))
        .to.be.revertedWithCustomError(factory, "AccessControlInvalidDefaultAdmin")
        .withArgs(ethers.ZeroAddress);
      await expect(factory.deploy(token, admin.address, ethers.ZeroAddress, 0)).to.be.revertedWithCustomError(factory, "ZeroAddress");
      await expect(factory.deploy(token, admin.address, operator.address, DAY + 1n))
        .to.be.revertedWithCustomError(factory, "DisputeWindowTooLong")
        .withArgs(DAY + 1n);

      expect(await (await factory.deploy(token, admin.address, operator.address, DAY)).disputeWindow()).to.equal(DAY);
    });
  });

  describe("placing", () => {
    it("opens a market at its first ticket, with its terms, takes the stake from its bettor alone and records the position", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, server, markets, alice } = ctx;
      const terms = await termsOf("first");
      const nura = await ethers.provider.getBalance(alice.address);

      const { ticket, tx } = await bet(ctx, terms, "first", alice, 0, STAKE);

      await expect(tx).to.changeTokenBalances(ethers, diamonds, [alice, server, markets], [-STAKE, 0n, STAKE]);
      expect(await ethers.provider.getBalance(alice.address), "a bettor pays no NURA").to.equal(nura);
      await expect(tx).to.emit(markets, "MarketOpened").withArgs(terms.market, terms.game, hashOf(terms), 2, terms.closesAt, 0);
      await expect(tx).to.emit(markets, "Placed").withArgs(ticket.id, terms.market, alice.address, 0, STAKE);

      const market = await markets.marketOf(terms.market);
      expect(market.terms).to.equal(hashOf(terms));
      expect(market.state).to.equal(OPEN);
      expect(market.outcomes).to.equal(2n);
      expect(market.feeBps).to.equal(0n);
      expect(market.closesAt).to.equal(terms.closesAt);
      expect(market.pool).to.equal(STAKE);
      expect(market.bettors).to.equal(1n);
      expect(market.backedOutcomes).to.equal(1n);
      expect(market.minBettors).to.equal(2n);
      expect(market.minOutcomes).to.equal(2n);

      expect(await markets.positionOf(ticket.id)).to.deep.equal([terms.market, alice.address, 0n, STAKE, false]);
      expect(await markets.backingOf(terms.market, 0)).to.equal(STAKE);
      expect(await markets.stakedOf(terms.market, alice.address)).to.equal(STAKE);
      expect(await markets.owed()).to.equal(STAKE);
      await books(ctx);
    });

    it("takes many bettors on many outcomes with stakes of their own, and counts each bettor and outcome once", async () => {
      const ctx = await loadFixture(deploy);
      const { markets, alice, bob, carol, dave, erin } = ctx;
      const terms = await termsOf("many", { outcomes: 4 });
      const positions: [Signer, number, bigint][] = [
        [alice, 0, 1n * DIAMOND],
        [bob, 1, 2n * DIAMOND],
        [carol, 2, 3n * DIAMOND],
        [alice, 1, 4n * DIAMOND],
        [dave, 0, 5n * DIAMOND],
        [erin, 0, 6n * DIAMOND + 7n],
      ];

      for (const [i, [from, outcome, amount]] of positions.entries()) {
        const { tx } = await bet(ctx, terms, `many ${i}`, from, outcome, amount);
        if (i > 0) {
          await expect(tx).to.not.emit(markets, "MarketOpened");
        }
      }

      const market = await markets.marketOf(terms.market);
      expect(market.pool).to.equal(21n * DIAMOND + 7n);
      expect(market.bettors).to.equal(5n);
      expect(market.backedOutcomes).to.equal(3n);
      expect(await markets.backingOf(terms.market, 0)).to.equal(12n * DIAMOND + 7n);
      expect(await markets.backingOf(terms.market, 1)).to.equal(6n * DIAMOND);
      expect(await markets.backingOf(terms.market, 2)).to.equal(3n * DIAMOND);
      expect(await markets.backingOf(terms.market, 3)).to.equal(0n);
      expect(await markets.stakedOf(terms.market, alice.address)).to.equal(5n * DIAMOND);
      expect(await markets.owed()).to.equal(21n * DIAMOND + 7n);
      await books(ctx);
    });

    it("takes a position whoever sends it, the bettor included, and its stake from the bettor alone", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, markets, alice, outsider } = ctx;
      const terms = await termsOf("sent by anybody");

      for (const from of [alice, outsider]) {
        const { ticket, signature, payment } = await ticketFor(ctx, terms, `sent by ${from.address}`, alice.address, 0, STAKE);
        const tx = await markets.connect(from).place(terms, ticket, signature, payment);

        await expect(tx).to.changeTokenBalances(ethers, diamonds, [alice, markets], [-STAKE, STAKE]);
        expect((await markets.positionOf(ticket.id)).bettor).to.equal(alice.address);
      }
      expect(await diamonds.balanceOf(outsider.address)).to.equal(PURSE);
    });

    it("takes a contract wallet's position its owner signed the payment for, refuses a stranger's, and pays the wallet", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, server, markets, operator, admin, alice, bob } = ctx;
      const wallet = await ethers.deployContract("ContractWallet", [alice.address], admin);
      const address = await wallet.getAddress();
      await diamonds.mint(address, STAKE);
      const terms = await termsOf("a wallet's");

      const forged = await ticketFor(ctx, terms, "wallet", address, 0, STAKE, { payer: bob });
      await expect(markets.connect(server).place(terms, forged.ticket, forged.signature, forged.payment))
        .to.be.revertedWithCustomError(diamonds, "InvalidAuthorization")
        .withArgs(address);

      const { ticket, signature, payment } = await ticketFor(ctx, terms, "wallet", address, 0, STAKE, { payer: alice });
      await markets.connect(server).place(terms, ticket, signature, payment);
      expect(await diamonds.balanceOf(address)).to.equal(0n);

      await markets.connect(operator).cancel(terms.market);
      await markets.connect(server).claim([ticket.id]);
      expect(await diamonds.balanceOf(address)).to.equal(STAKE);
    });

    it("refuses a ticket that names other terms, or brings terms other than the ones it names", async () => {
      const ctx = await loadFixture(deploy);
      const { server, markets, alice, bob } = ctx;
      const terms = await termsOf("named");
      const other = { ...terms, feeBps: 500 };

      const unnamed = await ticketFor(ctx, terms, "not these terms", alice.address, 0, STAKE, { terms: hashOf(other) });
      await expect(markets.connect(server).place(terms, unnamed.ticket, unnamed.signature, unnamed.payment))
        .to.be.revertedWithCustomError(markets, "TermsMismatch")
        .withArgs(terms.market, hashOf(other));

      const elsewhere = { ...terms, market: marketOf("elsewhere") };
      const misfiled = await ticketFor(ctx, elsewhere, "terms of another market", alice.address, 0, STAKE, { market: terms.market });
      await expect(markets.connect(server).place(elsewhere, misfiled.ticket, misfiled.signature, misfiled.payment))
        .to.be.revertedWithCustomError(markets, "TermsMismatch")
        .withArgs(terms.market, hashOf(elsewhere));

      await bet(ctx, terms, "named", alice, 0, STAKE);

      const changed = await ticketFor(ctx, other, "other terms later", bob.address, 1, STAKE, { market: terms.market });
      await expect(markets.connect(server).place(other, changed.ticket, changed.signature, changed.payment))
        .to.be.revertedWithCustomError(markets, "TermsMismatch")
        .withArgs(terms.market, hashOf(other));

      // A later ticket brings the terms it names, as the first did: the limits are read from them.
      const later = await ticketFor(ctx, terms, "the same terms later", bob.address, 1, STAKE);
      await expect(markets.connect(server).place(other, later.ticket, later.signature, later.payment))
        .to.be.revertedWithCustomError(markets, "TermsMismatch")
        .withArgs(terms.market, hashOf(terms));
      await expect(markets.connect(server).place(terms, later.ticket, later.signature, later.payment)).to.emit(markets, "Placed");
    });

    describe("input validation", () => {
      it("refuses a stake of nothing, a bettor who is nobody, and a stake the bettor's wallet does not cover", async () => {
        const ctx = await loadFixture(deploy);
        const { diamonds, server, markets, alice } = ctx;
        const terms = await termsOf("amounts", { maxStake: 2n * PURSE, maxPerBettor: 2n * PURSE });

        const nothing = await ticketFor(ctx, terms, "nothing", alice.address, 0, 0n);
        await expect(markets.connect(server).place(terms, nothing.ticket, nothing.signature, nothing.payment))
          .to.be.revertedWithCustomError(markets, "ZeroAmount");

        const nobody = await ticketFor(ctx, terms, "nobody's", ethers.ZeroAddress, 0, STAKE);
        await expect(markets.connect(server).place(terms, nobody.ticket, nobody.signature, nobody.payment))
          .to.be.revertedWithCustomError(markets, "ZeroAddress");

        const dear = await ticketFor(ctx, terms, "dear", alice.address, 0, PURSE + 1n);
        await expect(markets.connect(server).place(terms, dear.ticket, dear.signature, dear.payment))
          .to.be.revertedWithCustomError(diamonds, "ERC20InsufficientBalance")
          .withArgs(alice.address, PURSE, PURSE + 1n);

        // A position that was not paid is no position, and the market it would have opened is not open.
        expect((await markets.positionOf(dear.ticket.id)).bettor).to.equal(ethers.ZeroAddress);
        expect((await markets.marketOf(terms.market)).state).to.equal(0n);
        expect(await markets.owed()).to.equal(0n);
      });

      it("accepts a ticket in the last second before its deadline, and refuses it at the deadline and after", async () => {
        const ctx = await loadFixture(deploy);
        const { server, markets, alice } = ctx;
        const terms = await termsOf("deadline", { closesAt: (await latest()) + HOUR });
        const deadline = (await latest()) + 30n;
        const onTime = await ticketFor(ctx, terms, "the last second", alice.address, 0, STAKE, { deadline });
        const late = await ticketFor(ctx, terms, "late", alice.address, 0, STAKE, { deadline });

        await time.setNextBlockTimestamp(deadline - 1n);
        await expect(markets.connect(server).place(terms, onTime.ticket, onTime.signature, onTime.payment)).to.emit(markets, "Placed");

        for (const at of [deadline, deadline + 1n]) {
          await time.setNextBlockTimestamp(at);
          await expect(markets.connect(server).place(terms, late.ticket, late.signature, late.payment))
            .to.be.revertedWithCustomError(markets, "TicketExpired")
            .withArgs(late.ticket.id, deadline);
        }
      });

      it("refuses a ticket that would still be good for more than an hour", async () => {
        const ctx = await loadFixture(deploy);
        const { server, markets, alice } = ctx;
        const terms = await termsOf("long", { closesAt: (await latest()) + DAY });
        const at = (await latest()) + 10n;

        const tooLong = await ticketFor(ctx, terms, "an hour and a second", alice.address, 0, STAKE, { deadline: at + HOUR + 1n });
        await time.setNextBlockTimestamp(at);
        await expect(markets.connect(server).place(terms, tooLong.ticket, tooLong.signature, tooLong.payment))
          .to.be.revertedWithCustomError(markets, "TicketTooLong")
          .withArgs(tooLong.ticket.id, at + HOUR + 1n);

        const hour = await ticketFor(ctx, terms, "an hour", alice.address, 0, STAKE, { deadline: at + 1n + HOUR });
        await time.setNextBlockTimestamp(at + 1n);
        await expect(markets.connect(server).place(terms, hour.ticket, hour.signature, hour.payment)).to.emit(markets, "Placed");
      });

      it("places a ticket once, whatever became of its market", async () => {
        const ctx = await loadFixture(deploy);
        const { server, markets, operator, alice } = ctx;
        const terms = await termsOf("once");
        const { ticket, signature, payment } = await bet(ctx, terms, "once", alice, 0, STAKE);

        await expect(markets.connect(server).place(terms, ticket, signature, payment))
          .to.be.revertedWithCustomError(markets, "TicketUsed")
          .withArgs(ticket.id);

        await markets.connect(operator).cancel(terms.market);
        await markets.connect(alice).claim([ticket.id]);
        await expect(markets.connect(server).place(terms, ticket, signature, payment))
          .to.be.revertedWithCustomError(markets, "TicketUsed")
          .withArgs(ticket.id);
      });

      it("refuses terms out of their bounds, and takes them at their bounds", async () => {
        const ctx = await loadFixture(deploy);
        const { server, markets, alice } = ctx;
        const wrong: [string, Partial<Terms>][] = [
          ["one outcome", { outcomes: 1, minOutcomes: 1 }],
          ["seventeen outcomes", { outcomes: 17 }],
          ["one backed outcome is enough", { minOutcomes: 1 }],
          ["more backed outcomes than there are", { minOutcomes: 3 }],
          ["one bettor is enough", { minBettors: 1 }],
          ["a fee over 5%", { feeBps: 501 }],
          ["no stake", { maxStake: 0n }],
          ["nothing for a bettor", { maxPerBettor: 0n }],
          ["no pool", { maxPool: 0n }],
        ];

        for (const [i, [what, change]] of wrong.entries()) {
          const terms = await termsOf(`bounds ${i}`, change);
          const { ticket, signature, payment } = await ticketFor(ctx, terms, `bounds ${i}`, alice.address, 0, STAKE);
          await expect(markets.connect(server).place(terms, ticket, signature, payment), what)
            .to.be.revertedWithCustomError(markets, "InvalidTerms")
            .withArgs(terms.market);
        }

        const at = (await latest()) + 10n;
        const far = await termsOf("a day and a second", { closesAt: at + DAY + 1n });
        const farTicket = await ticketFor(ctx, far, "a day and a second", alice.address, 0, STAKE);
        await time.setNextBlockTimestamp(at);
        await expect(markets.connect(server).place(far, farTicket.ticket, farTicket.signature, farTicket.payment))
          .to.be.revertedWithCustomError(markets, "InvalidTerms")
          .withArgs(far.market);

        const widest = await termsOf("at every bound", { outcomes: 16, minOutcomes: 16, feeBps: 500, closesAt: at + 1n + DAY });
        const widestTicket = await ticketFor(ctx, widest, "at every bound", alice.address, 15, STAKE);
        await time.setNextBlockTimestamp(at + 1n);
        await expect(markets.connect(server).place(widest, widestTicket.ticket, widestTicket.signature, widestTicket.payment)).to.emit(markets, "MarketOpened");
      });

      it("takes no position from the second it closes, nor in a market resolved", async () => {
        const ctx = await loadFixture(deploy);
        const { server, markets, operator, alice, bob } = ctx;
        const terms = await termsOf("closing");
        await bet(ctx, terms, "before the close", alice, 0, STAKE);

        const last = await ticketFor(ctx, terms, "the last second", bob.address, 1, STAKE);
        await time.setNextBlockTimestamp(terms.closesAt - 1n);
        await expect(markets.connect(server).place(terms, last.ticket, last.signature, last.payment)).to.emit(markets, "Placed");

        const after = await ticketFor(ctx, terms, "at the close", bob.address, 1, STAKE);
        await expect(markets.connect(server).place(terms, after.ticket, after.signature, after.payment))
          .to.be.revertedWithCustomError(markets, "MarketClosed")
          .withArgs(terms.market);

        const fresh = await termsOf("cancelled before its close", { closesAt: (await latest()) + HOUR });
        await bet(ctx, fresh, "in a market that is cancelled", alice, 0, STAKE);
        await markets.connect(operator).cancel(fresh.market);
        const resolved = await ticketFor(ctx, fresh, "after the cancel", bob.address, 1, STAKE);
        await expect(markets.connect(server).place(fresh, resolved.ticket, resolved.signature, resolved.payment))
          .to.be.revertedWithCustomError(markets, "MarketClosed")
          .withArgs(fresh.market);

        const late = await termsOf("opened late");
        const lateTicket = await ticketFor(ctx, late, "a first ticket after its close", alice.address, 0, STAKE);
        await time.setNextBlockTimestamp(late.closesAt);
        await expect(markets.connect(server).place(late, lateTicket.ticket, lateTicket.signature, lateTicket.payment))
          .to.be.revertedWithCustomError(markets, "MarketClosed")
          .withArgs(late.market);
        expect((await markets.marketOf(late.market)).state).to.equal(0n);
      });

      it("refuses an outcome the market does not have", async () => {
        const ctx = await loadFixture(deploy);
        const { server, markets, alice } = ctx;
        const terms = await termsOf("outcomes", { outcomes: 3 });
        const { ticket, signature, payment } = await ticketFor(ctx, terms, "outcome 3", alice.address, 3, STAKE);

        await expect(markets.connect(server).place(terms, ticket, signature, payment))
          .to.be.revertedWithCustomError(markets, "OutcomeOutOfRange")
          .withArgs(terms.market, 3);
        await bet(ctx, terms, "outcome 2", alice, 2, STAKE);
      });

      it("holds a position, a bettor and the pool to the limits of the terms, and takes each at its limit", async () => {
        const ctx = await loadFixture(deploy);
        const { server, markets, alice, bob, carol } = ctx;
        const terms = await termsOf("limits", { maxStake: 3n * DIAMOND, maxPerBettor: 5n * DIAMOND, maxPool: 8n * DIAMOND });

        const large = await ticketFor(ctx, terms, "over a position", alice.address, 0, 3n * DIAMOND + 1n);
        await expect(markets.connect(server).place(terms, large.ticket, large.signature, large.payment))
          .to.be.revertedWithCustomError(markets, "StakeTooLarge")
          .withArgs(large.ticket.id, 3n * DIAMOND + 1n, 3n * DIAMOND);

        await bet(ctx, terms, "a position's most", alice, 0, 3n * DIAMOND);
        await bet(ctx, terms, "a bettor's most", alice, 1, 2n * DIAMOND);
        const more = await ticketFor(ctx, terms, "over a bettor", alice.address, 0, 1n);
        await expect(markets.connect(server).place(terms, more.ticket, more.signature, more.payment))
          .to.be.revertedWithCustomError(markets, "BettorLimit")
          .withArgs(more.ticket.id, 5n * DIAMOND + 1n, 5n * DIAMOND);

        await bet(ctx, terms, "the pool's most", bob, 1, 3n * DIAMOND);
        const over = await ticketFor(ctx, terms, "over the pool", carol.address, 0, 1n);
        await expect(markets.connect(server).place(terms, over.ticket, over.signature, over.payment))
          .to.be.revertedWithCustomError(markets, "PoolLimit")
          .withArgs(terms.market, 8n * DIAMOND + 1n, 8n * DIAMOND);
      });
    });

    describe("domain binding", () => {
      it("refuses a ticket signed by anybody but an operator", async () => {
        const ctx = await loadFixture(deploy);
        const { server, markets, admin, alice, outsider } = ctx;
        const terms = await termsOf("signers");

        for (const by of [outsider, admin, alice]) {
          const { ticket, signature, payment } = await ticketFor(ctx, terms, `signed by ${by.address}`, alice.address, 0, STAKE, { by });
          await expect(markets.connect(server).place(terms, ticket, signature, payment))
            .to.be.revertedWithCustomError(markets, "InvalidSignature")
            .withArgs(ticket.id);
        }
      });

      it("refuses a signature over any other id, market, terms, bettor, outcome, amount or deadline", async () => {
        const ctx = await loadFixture(deploy);
        const { server, markets, alice, bob } = ctx;
        const terms = await termsOf("signed");
        const { ticket, signature, payment } = await ticketFor(ctx, terms, "signed", alice.address, 0, STAKE);
        const changes: [string, Partial<Ticket>, Signer][] = [
          ["id", { id: ticketOf("other") }, alice],
          ["market", { market: marketOf("other") }, alice],
          ["terms", { terms: hashOf({ ...terms, feeBps: 1 }) }, alice],
          ["bettor", { bettor: bob.address }, bob],
          ["outcome", { outcome: 1 }, alice],
          ["amount", { amount: STAKE - 1n }, alice],
          ["deadline", { deadline: ticket.deadline + 1n }, alice],
        ];

        for (const [field, change, payer] of changes) {
          const forged = { ...ticket, ...change };
          await expect(markets.connect(server).place(terms, forged, signature, await payFor(ctx, payer, forged)), field)
            .to.be.revertedWithCustomError(markets, "InvalidSignature")
            .withArgs(forged.id);
        }

        await expect(markets.connect(server).place(terms, ticket, signature, payment)).to.emit(markets, "Placed");
      });

      it("refuses a ticket signed for another contract or another chain", async () => {
        const ctx = await loadFixture(deploy);
        const { diamonds, server, markets, admin, operator, alice } = ctx;
        const terms = await termsOf("domains");
        const other = await ethers.deployContract("ArcadeMarkets", [await diamonds.getAddress(), admin.address, operator.address, 0], admin);

        const forOther = await ticketFor(ctx, terms, "for the other", alice.address, 0, STAKE, { domain: await domainOf(other) });
        await expect(markets.connect(server).place(terms, forOther.ticket, forOther.signature, forOther.payment))
          .to.be.revertedWithCustomError(markets, "InvalidSignature");
        await expect(other.connect(server).place(terms, forOther.ticket, forOther.signature, forOther.payment)).to.emit(other, "Placed");

        const chainId = (await ethers.provider.getNetwork()).chainId;
        const forChain = await ticketFor(ctx, terms, "another chain", alice.address, 0, STAKE, { domain: await domainOf(markets, chainId + 1n) });
        await expect(markets.connect(server).place(terms, forChain.ticket, forChain.signature, forChain.payment))
          .to.be.revertedWithCustomError(markets, "InvalidSignature");
      });

      it("computes the digest an operator signs and the hash a ticket names its terms by", async () => {
        const ctx = await loadFixture(deploy);
        const { markets, operator, alice } = ctx;
        const terms = await termsOf("digest", { outcomes: 9, feeBps: 250, minBettors: 3, minOutcomes: 3 });
        const { ticket, signature, payment } = await ticketFor(ctx, terms, "digest", alice.address, 7, STAKE);

        expect(await markets.termsHash(terms)).to.equal(hashOf(terms));

        const digest = await markets.ticketDigest(ticket);
        expect(digest).to.equal(ethers.TypedDataEncoder.hash(await domainOf(markets), TICKET_TYPES, ticket));
        expect(ethers.recoverAddress(digest, signature)).to.equal(operator.address);
      });

      it("refuses a signature that is malformed or flipped to its other half", async () => {
        const ctx = await loadFixture(deploy);
        const { server, markets, alice } = ctx;
        const terms = await termsOf("malformed");
        const { ticket, signature, payment } = await ticketFor(ctx, terms, "malformed", alice.address, 0, STAKE);

        await expect(markets.connect(server).place(terms, ticket, signature.slice(0, -2), payment))
          .to.be.revertedWithCustomError(markets, "InvalidSignature");
        await expect(markets.connect(server).place(terms, ticket, "0x", payment))
          .to.be.revertedWithCustomError(markets, "InvalidSignature");

        // The same signature with s mirrored round the curve order recovers the same key, and
        // ECDSA refuses it so that a ticket cannot be placed under two signatures.
        const split = ethers.Signature.from(signature);
        const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
        const flipped = ethers.concat([split.r, ethers.toBeHex(n - BigInt(split.s), 32), split.v === 27 ? "0x1c" : "0x1b"]);
        await expect(markets.connect(server).place(terms, ticket, flipped, payment))
          .to.be.revertedWithCustomError(markets, "InvalidSignature");

        await expect(markets.connect(server).place(terms, ticket, signature, payment)).to.emit(markets, "Placed");
      });

      it("stops an operator's tickets once it is replaced or its role taken, and takes any operator's", async () => {
        const ctx = await loadFixture(deploy);
        const { server, markets, admin, operator, alice, outsider } = ctx;
        const role = await markets.OPERATOR_ROLE();
        const terms = await termsOf("operators", { closesAt: (await latest()) + HOUR });
        const old = await ticketFor(ctx, terms, "old operator", alice.address, 0, STAKE);

        await markets.connect(admin).setOperator(outsider.address);
        await expect(markets.connect(server).place(terms, old.ticket, old.signature, old.payment))
          .to.be.revertedWithCustomError(markets, "InvalidSignature");
        await bet(ctx, terms, "new operator", alice, 0, STAKE, { by: outsider });

        await markets.connect(admin).grantRole(role, operator.address);
        await expect(markets.connect(server).place(terms, old.ticket, old.signature, old.payment)).to.emit(markets, "Placed");

        await markets.connect(admin).revokeRole(role, outsider.address);
        const revoked = await ticketFor(ctx, terms, "revoked", alice.address, 1, STAKE, { by: outsider });
        await expect(markets.connect(server).place(terms, revoked.ticket, revoked.signature, revoked.payment))
          .to.be.revertedWithCustomError(markets, "InvalidSignature");
      });
    });
  });

  describe("the bettor's payment", () => {
    it("is refused when anybody but the bettor signed it, the operator and whoever sends it included", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, markets, operator, alice, outsider } = ctx;
      const terms = await termsOf("whose money");

      for (const payer of [operator, outsider]) {
        const { ticket, signature, payment } = await ticketFor(ctx, terms, `paid by ${payer.address}`, alice.address, 0, STAKE, { payer });
        await expect(markets.connect(outsider).place(terms, ticket, signature, payment))
          .to.be.revertedWithCustomError(diamonds, "InvalidAuthorization")
          .withArgs(alice.address);
      }
      expect(await diamonds.balanceOf(alice.address)).to.equal(PURSE);
      expect(await markets.owed()).to.equal(0n);
    });

    it("is refused for any amount but the ticket's, for a later start, and when it names another payee", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, server, markets, alice, outsider } = ctx;
      const terms = await termsOf("the exact amount");
      const { ticket, signature, payment } = await ticketFor(ctx, terms, "exact", alice.address, 0, STAKE);

      const changes: [string, Parameters<typeof payFor>[3]][] = [
        ["a unit less", { value: STAKE - 1n }],
        ["a unit more", { value: STAKE + 1n }],
        ["nothing", { value: 0n }],
        ["a later start", { validAfter: 1n }],
        ["another payee", { to: outsider.address }],
      ];
      for (const [what, change] of changes) {
        await expect(markets.connect(server).place(terms, ticket, signature, await payFor(ctx, alice, ticket, change)), what)
          .to.be.revertedWithCustomError(diamonds, "InvalidAuthorization")
          .withArgs(alice.address);
      }

      await expect(markets.connect(server).place(terms, ticket, signature, payment)).to.emit(markets, "Placed");
    });

    it("is good for its own ticket alone: no other id, outcome or market", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, server, markets, alice } = ctx;
      const deadline = (await latest()) + 120n;
      const terms = await termsOf("this market");
      const elsewhere = await termsOf("another market");
      const { ticket, signature, payment } = await ticketFor(ctx, terms, "this one", alice.address, 0, STAKE, { deadline });

      // Each allowed and signed by the operator, at the same amount and deadline: only the payment is not for it.
      const others: [string, Terms, Awaited<ReturnType<typeof ticketFor>>][] = [
        ["id", terms, await ticketFor(ctx, terms, "another one", alice.address, 0, STAKE, { deadline })],
        ["outcome", terms, await ticketFor(ctx, terms, "this one", alice.address, 1, STAKE, { deadline })],
        ["market", elsewhere, await ticketFor(ctx, elsewhere, "this one", alice.address, 0, STAKE, { deadline })],
      ];
      for (const [what, itsTerms, other] of others) {
        await expect(markets.connect(server).place(itsTerms, other.ticket, other.signature, payment), what)
          .to.be.revertedWithCustomError(diamonds, "InvalidAuthorization")
          .withArgs(alice.address);
      }

      await expect(markets.connect(server).place(terms, ticket, signature, payment)).to.emit(markets, "Placed");
      expect(await diamonds.balanceOf(alice.address)).to.equal(PURSE - STAKE);
    });

    it("can be used by nobody but the markets, and is used up by its position", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, server, markets, alice, outsider } = ctx;
      const terms = await termsOf("by hand");
      const { ticket, signature, payment } = await ticketFor(ctx, terms, "by hand", alice.address, 0, STAKE);
      const digest = await markets.ticketDigest(ticket);
      const to = await markets.getAddress();

      await expect(diamonds.connect(outsider).receiveWithAuthorization(alice.address, to, STAKE, 0n, ticket.deadline, digest, payment))
        .to.be.revertedWithCustomError(diamonds, "CallerNotPayee")
        .withArgs(outsider.address, to);

      await expect(markets.connect(server).place(terms, ticket, signature, payment))
        .to.emit(diamonds, "AuthorizationUsed")
        .withArgs(alice.address, digest);
      expect(await diamonds.authorizationState(alice.address, digest)).to.equal(true);
    });

    it("is taken back by cancelling it, and the position is not placed", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, server, markets, alice } = ctx;
      const terms = await termsOf("cancelled payment");
      const { ticket, signature, payment } = await ticketFor(ctx, terms, "cancelled", alice.address, 0, STAKE);
      const digest = await markets.ticketDigest(ticket);

      await cancelPayment(diamonds, alice, digest);
      await expect(markets.connect(server).place(terms, ticket, signature, payment))
        .to.be.revertedWithCustomError(diamonds, "AuthorizationUsedOrCanceled")
        .withArgs(alice.address, digest);
      expect((await markets.positionOf(ticket.id)).bettor).to.equal(ethers.ZeroAddress);
      expect(await diamonds.balanceOf(alice.address)).to.equal(PURSE);
    });
  });

  describe("settling", () => {
    it("pays the backers of the outcome that happened by their stakes, and the fee to the owner", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, markets, operator, alice, bob, carol, dave, erin } = ctx;
      const terms = await termsOf("paid", { feeBps: 200 });
      const a = await bet(ctx, terms, "alice on 0", alice, 0, 1n * DIAMOND);
      const b = await bet(ctx, terms, "bob on 0", bob, 0, 2n * DIAMOND);
      const c = await bet(ctx, terms, "carol on 0", carol, 0, 3n * DIAMOND);
      const d = await bet(ctx, terms, "dave on 1", dave, 1, 4n * DIAMOND);
      const e = await bet(ctx, terms, "erin on 1", erin, 1, 5n * DIAMOND);
      await closed(terms);

      const pool = 15n * DIAMOND;
      const fee = (pool * 200n) / 10_000n;
      const settling = await markets.connect(operator).settle(terms.market, 0);
      const settledAt = await latest();
      await expect(settling).to.emit(markets, "Settled").withArgs(terms.market, 0, pool, fee, settledAt);

      const market = await markets.marketOf(terms.market);
      expect(market.state).to.equal(SETTLED);
      expect(market.winner).to.equal(0n);
      expect(market.claimableAt).to.equal(settledAt);
      expect(market.left).to.equal(pool - fee);
      expect(market.backingLeft).to.equal(6n * DIAMOND);
      expect(await markets.fees()).to.equal(fee);
      expect(await markets.owed()).to.equal(pool - fee);
      await books(ctx);

      const left = pool - fee;
      expect(await markets.payoutOf(a.ticket.id)).to.equal((left * 1n) / 6n);
      expect(await markets.payoutOf(d.ticket.id)).to.equal(0n);

      expect(await claimed(ctx, alice, [a.ticket.id])).to.equal((left * 1n) / 6n);
      expect(await claimed(ctx, bob, [b.ticket.id])).to.equal((left * 2n) / 6n);
      expect(await claimed(ctx, carol, [c.ticket.id])).to.equal((left * 3n) / 6n);

      for (const [loser, position] of [[dave, d], [erin, e]] as const) {
        await expect(markets.connect(loser).claim([position.ticket.id]))
          .to.be.revertedWithCustomError(markets, "NothingOwed")
          .withArgs(position.ticket.id);
      }

      const after = await markets.marketOf(terms.market);
      expect(after.left).to.equal(0n);
      expect(after.backingLeft).to.equal(0n);
      expect(await markets.owed()).to.equal(0n);
      expect(await diamonds.balanceOf(markets)).to.equal(fee);
      await books(ctx);
    });

    it("pays the last winner the exact remainder, so no unit is left, whatever order they claim in", async () => {
      for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0]]) {
        const ctx = await loadFixture(deploy);
        const { diamonds, markets, operator, alice, bob, carol, dave } = ctx;
        const terms = await termsOf("remainder");
        const winners = [
          await bet(ctx, terms, "one wei, alice", alice, 0, 1n),
          await bet(ctx, terms, "one wei, bob", bob, 0, 1n),
          await bet(ctx, terms, "one wei, carol", carol, 0, 1n),
        ];
        await bet(ctx, terms, "seven wei, dave", dave, 1, 7n);
        await closed(terms);
        await markets.connect(operator).settle(terms.market, 0);

        const bettors = [alice, bob, carol];
        const paid: bigint[] = [];
        for (const i of order) {
          paid.push(await claimed(ctx, bettors[i], [winners[i].ticket.id]));
        }

        expect(paid, order.join()).to.deep.equal([3n, 3n, 4n]);
        expect(await diamonds.balanceOf(markets)).to.equal(0n);
        expect(await markets.owed()).to.equal(0n);
      }
    });

    it("refunds every stake, with no fee, when nobody backed the outcome that happened", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, markets, operator, alice, bob } = ctx;
      const terms = await termsOf("nobody backed it", { outcomes: 3, feeBps: 500 });
      const a = await bet(ctx, terms, "alice on 0", alice, 0, 2n * DIAMOND);
      const b = await bet(ctx, terms, "bob on 1", bob, 1, 3n * DIAMOND);
      await closed(terms);

      await expect(markets.connect(operator).settle(terms.market, 2)).to.emit(markets, "Refunded").withArgs(terms.market, 2);
      expect((await markets.marketOf(terms.market)).state).to.equal(REFUNDED);
      expect(await markets.fees()).to.equal(0n);
      expect(await markets.payoutOf(a.ticket.id)).to.equal(2n * DIAMOND);

      expect(await claimed(ctx, alice, [a.ticket.id])).to.equal(2n * DIAMOND);
      expect(await claimed(ctx, bob, [b.ticket.id])).to.equal(3n * DIAMOND);
      expect(await diamonds.balanceOf(markets)).to.equal(0n);
      await books(ctx);
    });

    it("refunds every stake when fewer people bet than the terms ask for", async () => {
      const ctx = await loadFixture(deploy);
      const { markets, operator, alice, bob } = ctx;
      const terms = await termsOf("too few people", { minBettors: 3, feeBps: 100 });
      const a = await bet(ctx, terms, "alice on 0", alice, 0, 2n * DIAMOND);
      await bet(ctx, terms, "alice on 1", alice, 1, 1n * DIAMOND);
      const b = await bet(ctx, terms, "bob on 1", bob, 1, 3n * DIAMOND);
      await closed(terms);

      await expect(markets.connect(operator).settle(terms.market, 0)).to.emit(markets, "Refunded");
      expect(await claimed(ctx, bob, [b.ticket.id])).to.equal(3n * DIAMOND);
      expect(await markets.payoutOf(a.ticket.id)).to.equal(2n * DIAMOND);
      expect(await markets.fees()).to.equal(0n);
    });

    it("refunds every stake when fewer outcomes were backed than the terms ask for", async () => {
      const ctx = await loadFixture(deploy);
      const { markets, operator, alice, bob } = ctx;
      const terms = await termsOf("one outcome backed", { outcomes: 4, minOutcomes: 2 });
      const a = await bet(ctx, terms, "alice on 3", alice, 3, 2n * DIAMOND);
      const b = await bet(ctx, terms, "bob on 3", bob, 3, 3n * DIAMOND);
      await closed(terms);

      await expect(markets.connect(operator).settle(terms.market, 3)).to.emit(markets, "Refunded").withArgs(terms.market, 3);
      expect(await claimed(ctx, alice, [a.ticket.id])).to.equal(2n * DIAMOND);
      expect(await claimed(ctx, bob, [b.ticket.id])).to.equal(3n * DIAMOND);
    });

    it("settles only after the close, for the operator alone, once, with an outcome the market has", async () => {
      const ctx = await loadFixture(deploy);
      const { markets, operator, alice, bob, outsider } = ctx;
      const terms = await termsOf("settle rules");
      await bet(ctx, terms, "alice on 0", alice, 0, STAKE);
      await bet(ctx, terms, "bob on 1", bob, 1, STAKE);

      await time.setNextBlockTimestamp(terms.closesAt - 1n);
      await expect(markets.connect(operator).settle(terms.market, 0))
        .to.be.revertedWithCustomError(markets, "MarketOpen")
        .withArgs(terms.market);

      await closed(terms);
      await expect(markets.connect(outsider).settle(terms.market, 0)).to.be.revertedWithCustomError(markets, "AccessControlUnauthorizedAccount");
      await expect(markets.connect(operator).settle(terms.market, 2))
        .to.be.revertedWithCustomError(markets, "OutcomeOutOfRange")
        .withArgs(terms.market, 2);
      await expect(markets.connect(operator).settle(marketOf("never"), 0))
        .to.be.revertedWithCustomError(markets, "UnknownMarket")
        .withArgs(marketOf("never"));

      await markets.connect(operator).settle(terms.market, 1);
      await expect(markets.connect(operator).settle(terms.market, 0))
        .to.be.revertedWithCustomError(markets, "MarketResolved")
        .withArgs(terms.market, SETTLED);
      await expect(markets.connect(operator).cancel(terms.market))
        .to.be.revertedWithCustomError(markets, "MarketResolved")
        .withArgs(terms.market, SETTLED);
      await time.increase(WEEK);
      await expect(markets.connect(outsider).expire(terms.market))
        .to.be.revertedWithCustomError(markets, "MarketResolved")
        .withArgs(terms.market, SETTLED);
    });
  });

  describe("cancelling and expiring", () => {
    it("cancels an open market for the operator alone, before or after its close, and gives every stake back", async () => {
      const ctx = await loadFixture(deploy);
      const { markets, operator, alice, bob, outsider } = ctx;
      const early = await termsOf("cancelled early", { closesAt: (await latest()) + HOUR, feeBps: 500 });
      const a = await bet(ctx, early, "alice early", alice, 0, 2n * DIAMOND);
      const b = await bet(ctx, early, "bob early", bob, 1, 3n * DIAMOND);

      await expect(markets.connect(outsider).cancel(early.market)).to.be.revertedWithCustomError(markets, "AccessControlUnauthorizedAccount");
      await expect(markets.connect(operator).cancel(early.market)).to.emit(markets, "Cancelled").withArgs(early.market);
      expect((await markets.marketOf(early.market)).state).to.equal(CANCELLED);
      expect(await claimed(ctx, alice, [a.ticket.id])).to.equal(2n * DIAMOND);
      expect(await claimed(ctx, bob, [b.ticket.id])).to.equal(3n * DIAMOND);

      const late = await termsOf("cancelled after its close");
      const c = await bet(ctx, late, "alice late", alice, 0, STAKE);
      await closed(late);
      await markets.connect(operator).cancel(late.market);
      expect(await claimed(ctx, alice, [c.ticket.id])).to.equal(STAKE);
      expect(await markets.fees()).to.equal(0n);
      await books(ctx);
    });

    it("lets anybody expire a market nobody settled a week after its close, and not a second before", async () => {
      const ctx = await loadFixture(deploy);
      const { markets, alice, bob, outsider } = ctx;
      const terms = await termsOf("forgotten");
      const a = await bet(ctx, terms, "alice on 0", alice, 0, 2n * DIAMOND);
      const b = await bet(ctx, terms, "bob on 1", bob, 1, 3n * DIAMOND);
      const at = terms.closesAt + WEEK;

      // Sent with its gas named, so the refusal is mined at that second rather than refused in the estimate.
      await time.setNextBlockTimestamp(at - 1n);
      await expect(markets.connect(outsider).expire(terms.market, { gasLimit: 200_000n }))
        .to.be.revertedWithCustomError(markets, "TooEarly")
        .withArgs(terms.market, at);
      await expect(markets.connect(outsider).expire(marketOf("never placed")))
        .to.be.revertedWithCustomError(markets, "UnknownMarket");

      await expect(markets.connect(outsider).expire(terms.market)).to.emit(markets, "Expired").withArgs(terms.market);
      expect((await markets.marketOf(terms.market)).state).to.equal(EXPIRED);
      expect(await claimed(ctx, alice, [a.ticket.id])).to.equal(2n * DIAMOND);
      expect(await claimed(ctx, bob, [b.ticket.id])).to.equal(3n * DIAMOND);
      await books(ctx);
    });
  });

  describe("claims", () => {
    it("pays several positions, in several markets, in one call, and marks each", async () => {
      const ctx = await loadFixture(deploy);
      const { markets, operator, alice, bob } = ctx;
      const won = await termsOf("won");
      const off = await termsOf("called off");
      const w1 = await bet(ctx, won, "alice won once", alice, 0, 1n * DIAMOND);
      const w2 = await bet(ctx, won, "alice won twice", alice, 0, 2n * DIAMOND);
      await bet(ctx, won, "bob lost", bob, 1, 3n * DIAMOND);
      const r1 = await bet(ctx, off, "alice called off", alice, 0, 4n * DIAMOND);
      await bet(ctx, off, "bob called off", bob, 1, 4n * DIAMOND);
      await closed(won);
      await markets.connect(operator).settle(won.market, 0);
      await markets.connect(operator).cancel(off.market);

      const ids = [w1.ticket.id, w2.ticket.id, r1.ticket.id];
      const tx = markets.connect(alice).claim(ids);
      await expect(tx).to.emit(markets, "Claimed").withArgs(w1.ticket.id, alice.address, 2n * DIAMOND);
      await expect(tx).to.emit(markets, "Claimed").withArgs(w2.ticket.id, alice.address, 4n * DIAMOND);
      await expect(tx).to.emit(markets, "Claimed").withArgs(r1.ticket.id, alice.address, 4n * DIAMOND);

      for (const id of ids) {
        expect((await markets.positionOf(id)).claimed).to.equal(true);
        expect(await markets.payoutOf(id)).to.equal(0n);
      }
      await books(ctx);
    });

    it("pays a position's own bettor whoever sends the claim, and the sender nothing", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, markets, operator, alice, bob, outsider } = ctx;
      const terms = await termsOf("claimed for them");
      const a = await bet(ctx, terms, "alice", alice, 0, STAKE);
      const b = await bet(ctx, terms, "bob", bob, 1, STAKE);
      await markets.connect(operator).cancel(terms.market);

      // A stranger claims alice's, and alice herself bob's.
      for (const [from, position, bettor] of [[outsider, a, alice], [alice, b, bob]] as const) {
        const tx = await markets.connect(from).claim([position.ticket.id]);
        await expect(tx).to.emit(markets, "Claimed").withArgs(position.ticket.id, bettor.address, STAKE);
        await expect(tx).to.changeTokenBalances(ethers, diamonds, [bettor, from, markets], [STAKE, 0n, -STAKE]);
      }
      await books(ctx);
    });

    it("refuses an empty list, a ticket never placed, two bettors' in one call, one claimed, and one whose market is open", async () => {
      const ctx = await loadFixture(deploy);
      const { markets, operator, alice, bob } = ctx;
      const terms = await termsOf("refused claims");
      const a = await bet(ctx, terms, "alice", alice, 0, STAKE);
      const b = await bet(ctx, terms, "bob", bob, 1, STAKE);

      await expect(markets.connect(alice).claim([])).to.be.revertedWithCustomError(markets, "NoTickets");
      await expect(markets.connect(alice).claim([ticketOf("never")]))
        .to.be.revertedWithCustomError(markets, "UnknownTicket")
        .withArgs(ticketOf("never"));
      await expect(markets.connect(alice).claim([a.ticket.id]))
        .to.be.revertedWithCustomError(markets, "MarketOpen")
        .withArgs(terms.market);
      expect(await markets.payoutOf(a.ticket.id)).to.equal(0n);

      await markets.connect(operator).cancel(terms.market);
      await expect(markets.connect(bob).claim([b.ticket.id, a.ticket.id]))
        .to.be.revertedWithCustomError(markets, "NotBettor")
        .withArgs(a.ticket.id, alice.address);
      expect((await markets.positionOf(b.ticket.id)).claimed).to.equal(false);
      await markets.connect(alice).claim([a.ticket.id]);
      await expect(markets.connect(alice).claim([a.ticket.id]))
        .to.be.revertedWithCustomError(markets, "AlreadyClaimed")
        .withArgs(a.ticket.id);
    });

    it("pays nothing for a list that holds a losing position or a position twice", async () => {
      const ctx = await loadFixture(deploy);
      const { markets, operator, alice, bob } = ctx;
      const terms = await termsOf("mixed list");
      const won = await bet(ctx, terms, "alice won", alice, 0, STAKE);
      const lost = await bet(ctx, terms, "alice lost", alice, 1, STAKE);
      await bet(ctx, terms, "bob", bob, 1, STAKE);
      await closed(terms);
      await markets.connect(operator).settle(terms.market, 0);

      await expect(markets.connect(alice).claim([won.ticket.id, lost.ticket.id]))
        .to.be.revertedWithCustomError(markets, "NothingOwed")
        .withArgs(lost.ticket.id);
      await expect(markets.connect(alice).claim([won.ticket.id, won.ticket.id]))
        .to.be.revertedWithCustomError(markets, "AlreadyClaimed")
        .withArgs(won.ticket.id);

      expect((await markets.positionOf(won.ticket.id)).claimed).to.equal(false);
      expect(await claimed(ctx, alice, [won.ticket.id])).to.equal(3n * STAKE);
    });

    it("says what claiming each position would pay, and nothing once it is claimed", async () => {
      const ctx = await loadFixture(deploy);
      const { markets, operator, alice, bob, carol } = ctx;
      const terms = await termsOf("payouts", { feeBps: 500 });
      const a = await bet(ctx, terms, "alice", alice, 0, 1n * DIAMOND);
      const b = await bet(ctx, terms, "bob", bob, 0, 2n * DIAMOND);
      const c = await bet(ctx, terms, "carol", carol, 1, 7n * DIAMOND);
      expect(await markets.payoutOf(a.ticket.id)).to.equal(0n);
      expect(await markets.payoutOf(ticketOf("never"))).to.equal(0n);

      await closed(terms);
      await markets.connect(operator).settle(terms.market, 0);
      const left = 10n * DIAMOND - (10n * DIAMOND * 500n) / 10_000n;

      expect(await markets.payoutOf(a.ticket.id)).to.equal(left / 3n);
      expect(await markets.payoutOf(c.ticket.id)).to.equal(0n);
      expect(await claimed(ctx, alice, [a.ticket.id])).to.equal(left / 3n);
      expect(await markets.payoutOf(a.ticket.id)).to.equal(0n);
      expect(await markets.payoutOf(b.ticket.id)).to.equal(left - left / 3n);
      expect(await claimed(ctx, bob, [b.ticket.id])).to.equal(left - left / 3n);
    });
  });

  describe("disputes", () => {
    /** Two bettors on two outcomes with a 5% fee, settled for outcome 0 under the dispute window. */
    async function settledUnderWindow(ctx: Ctx) {
      const { markets, operator, alice, bob } = ctx;
      const terms = await termsOf("disputed", { feeBps: 500 });
      const a = await bet(ctx, terms, "alice on 0", alice, 0, 10n * DIAMOND);
      const b = await bet(ctx, terms, "bob on 1", bob, 1, 10n * DIAMOND);
      await closed(terms);
      await markets.connect(operator).settle(terms.market, 0);

      return { terms, a, b, claimableAt: (await markets.marketOf(terms.market)).claimableAt };
    }

    it("holds a settled market's winners until its window has passed, and says what they will be paid", async () => {
      const ctx = await loadFixture(deployWithWindow);
      const { markets, alice } = ctx;
      const { terms, a, claimableAt } = await settledUnderWindow(ctx);

      expect(claimableAt).to.equal((await latest()) + DISPUTE);
      expect(await markets.payoutOf(a.ticket.id)).to.equal(19n * DIAMOND);

      // Sent with its gas named, so the refusal is mined at that second rather than refused in the estimate.
      await time.setNextBlockTimestamp(claimableAt - 1n);
      await expect(markets.connect(alice).claim([a.ticket.id], { gasLimit: 200_000n }))
        .to.be.revertedWithCustomError(markets, "NotYetClaimable")
        .withArgs(terms.market, claimableAt);

      expect(await claimed(ctx, alice, [a.ticket.id])).to.equal(19n * DIAMOND);
    });

    it("gives every stake back at once from a market that refunds, whatever the window", async () => {
      const ctx = await loadFixture(deployWithWindow);
      const { markets, operator, alice, bob } = ctx;
      const cancelled = await termsOf("cancelled under a window");
      const a = await bet(ctx, cancelled, "alice cancelled", alice, 0, DIAMOND);
      await markets.connect(operator).cancel(cancelled.market);
      const unbacked = await termsOf("nobody backed it under a window", { outcomes: 3 });
      const b = await bet(ctx, unbacked, "bob on 0", bob, 0, DIAMOND);
      await bet(ctx, unbacked, "alice on 1", alice, 1, DIAMOND);
      await closed(unbacked);
      await markets.connect(operator).settle(unbacked.market, 2);

      expect(await claimed(ctx, alice, [a.ticket.id])).to.equal(DIAMOND);
      expect(await claimed(ctx, bob, [b.ticket.id])).to.equal(DIAMOND);
    });

    it("lets the owner alone overturn a settlement in its window, giving every stake and the fee back", async () => {
      const ctx = await loadFixture(deployWithWindow);
      const { markets, admin, operator, alice, bob, outsider } = ctx;
      const { terms, a, b } = await settledUnderWindow(ctx);
      expect(await markets.fees()).to.equal(DIAMOND);

      for (const by of [operator, outsider]) {
        await expect(markets.connect(by).overturn(terms.market)).to.be.revertedWithCustomError(markets, "AccessControlUnauthorizedAccount");
      }
      await expect(markets.connect(admin).overturn(terms.market)).to.emit(markets, "Overturned").withArgs(terms.market);

      expect((await markets.marketOf(terms.market)).state).to.equal(CANCELLED);
      expect(await markets.fees()).to.equal(0n);
      expect(await markets.owed()).to.equal(20n * DIAMOND);
      expect(await claimed(ctx, alice, [a.ticket.id])).to.equal(10n * DIAMOND);
      expect(await claimed(ctx, bob, [b.ticket.id])).to.equal(10n * DIAMOND);
      await books(ctx);
    });

    it("overturns nothing after its window or not settled, and a market whose fee was withdrawn once it is put back", async () => {
      const ctx = await loadFixture(deployWithWindow);
      const { diamonds, markets, admin, operator, alice, bob } = ctx;
      const { terms } = await settledUnderWindow(ctx);

      await markets.connect(admin).withdrawFees(admin.address, DIAMOND);
      await expect(markets.connect(admin).overturn(terms.market))
        .to.be.revertedWithCustomError(markets, "InsufficientFees")
        .withArgs(0n, DIAMOND);
      await expect(markets.connect(admin).fund(0n)).to.be.revertedWithCustomError(markets, "ZeroAmount");
      await expect(markets.connect(alice).fund(DIAMOND)).to.be.revertedWithCustomError(markets, "AccessControlUnauthorizedAccount");
      await expect(markets.connect(admin).fund(DIAMOND), "not approved")
        .to.be.revertedWithCustomError(diamonds, "ERC20InsufficientAllowance")
        .withArgs(await markets.getAddress(), 0n, DIAMOND);
      await diamonds.connect(admin).approve(markets, DIAMOND);
      const funding = await markets.connect(admin).fund(DIAMOND);
      await expect(funding).to.emit(markets, "Funded").withArgs(admin.address, DIAMOND);
      await expect(funding).to.changeTokenBalances(ethers, diamonds, [admin, markets], [-DIAMOND, DIAMOND]);
      await expect(markets.connect(admin).overturn(terms.market)).to.emit(markets, "Overturned");
      await expect(markets.connect(admin).overturn(terms.market))
        .to.be.revertedWithCustomError(markets, "NotSettled")
        .withArgs(terms.market, CANCELLED);

      const later = await termsOf("past its window");
      await bet(ctx, later, "alice later", alice, 0, DIAMOND);
      await bet(ctx, later, "bob later", bob, 1, DIAMOND);
      await closed(later);
      await markets.connect(operator).settle(later.market, 0);
      const at = (await markets.marketOf(later.market)).claimableAt;
      await time.setNextBlockTimestamp(at);
      await expect(markets.connect(admin).overturn(later.market, { gasLimit: 200_000n }))
        .to.be.revertedWithCustomError(markets, "DisputeClosed")
        .withArgs(later.market, at);

      const open = await termsOf("still open", { closesAt: (await latest()) + HOUR });
      await bet(ctx, open, "alice open", alice, 0, DIAMOND);
      await expect(markets.connect(admin).overturn(open.market))
        .to.be.revertedWithCustomError(markets, "NotSettled")
        .withArgs(open.market, OPEN);
      await books(ctx);
    });

    it("lets the owner alone set the window, for markets settled from then on", async () => {
      const ctx = await loadFixture(deployWithWindow);
      const { markets, admin, operator, alice, bob } = ctx;
      const terms = await termsOf("window moved");
      const a = await bet(ctx, terms, "alice on 0", alice, 0, DIAMOND);
      await bet(ctx, terms, "bob on 1", bob, 1, DIAMOND);

      await expect(markets.connect(operator).setDisputeWindow(0)).to.be.revertedWithCustomError(markets, "AccessControlUnauthorizedAccount");
      await expect(markets.connect(admin).setDisputeWindow(DAY + 1n))
        .to.be.revertedWithCustomError(markets, "DisputeWindowTooLong")
        .withArgs(DAY + 1n);
      await expect(markets.connect(admin).setDisputeWindow(0)).to.emit(markets, "DisputeWindowChanged").withArgs(DISPUTE, 0);

      await closed(terms);
      await markets.connect(operator).settle(terms.market, 0);
      expect(await claimed(ctx, alice, [a.ticket.id])).to.equal(2n * DIAMOND);
    });
  });

  describe("the owner", () => {
    it("sends fees to the owner's choice, and never a stake, a share or a refund", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, markets, admin, operator, alice, bob, outsider } = ctx;
      const terms = await termsOf("fees", { feeBps: 500 });
      const a = await bet(ctx, terms, "alice", alice, 0, 10n * DIAMOND);
      await bet(ctx, terms, "bob", bob, 1, 10n * DIAMOND);
      await closed(terms);
      await markets.connect(operator).settle(terms.market, 0);
      const fee = DIAMOND;

      await expect(markets.connect(admin).withdrawFees(outsider.address, fee + 1n))
        .to.be.revertedWithCustomError(markets, "InsufficientFees")
        .withArgs(fee, fee + 1n);

      const before = await diamonds.balanceOf(outsider.address);
      await expect(markets.connect(admin).withdrawFees(outsider.address, fee)).to.emit(markets, "FeesWithdrawn").withArgs(outsider.address, fee);
      expect(await diamonds.balanceOf(outsider.address)).to.equal(before + fee);
      expect(await markets.fees()).to.equal(0n);

      expect(await claimed(ctx, alice, [a.ticket.id])).to.equal(19n * DIAMOND);
      expect(await diamonds.balanceOf(markets)).to.equal(0n);
    });

    it("refuses a withdrawal of nothing, to nobody, or by anybody but the owner", async () => {
      const { markets, admin, operator, outsider } = await loadFixture(deploy);

      await expect(markets.connect(admin).withdrawFees(ethers.ZeroAddress, 1n)).to.be.revertedWithCustomError(markets, "ZeroAddress");
      await expect(markets.connect(admin).withdrawFees(outsider.address, 0n)).to.be.revertedWithCustomError(markets, "ZeroAmount");
      await expect(markets.connect(operator).withdrawFees(operator.address, 1n)).to.be.revertedWithCustomError(markets, "AccessControlUnauthorizedAccount");
    });

    it("moves the operator in one call, for the owner alone, and the old one settles nothing more", async () => {
      const ctx = await loadFixture(deploy);
      const { markets, admin, operator, alice, bob, outsider } = ctx;
      const role = await markets.OPERATOR_ROLE();
      const terms = await termsOf("handed over");
      await bet(ctx, terms, "alice", alice, 0, STAKE);
      await bet(ctx, terms, "bob", bob, 1, STAKE);
      await closed(terms);

      await expect(markets.connect(outsider).setOperator(outsider.address)).to.be.revertedWithCustomError(markets, "AccessControlUnauthorizedAccount");
      await expect(markets.connect(admin).setOperator(ethers.ZeroAddress)).to.be.revertedWithCustomError(markets, "ZeroAddress");
      await expect(markets.connect(admin).setOperator(outsider.address)).to.emit(markets, "OperatorChanged").withArgs(operator.address, outsider.address);

      expect(await markets.operator()).to.equal(outsider.address);
      expect(await markets.hasRole(role, operator.address)).to.equal(false);
      await expect(markets.connect(operator).settle(terms.market, 0)).to.be.revertedWithCustomError(markets, "AccessControlUnauthorizedAccount");
      await expect(markets.connect(operator).cancel(terms.market)).to.be.revertedWithCustomError(markets, "AccessControlUnauthorizedAccount");
      await expect(markets.connect(outsider).settle(terms.market, 0)).to.emit(markets, "Settled");
    });

    it("stops new positions while paused, and nothing else", async () => {
      const ctx = await loadFixture(deploy);
      const { server, markets, admin, operator, alice, bob, outsider } = ctx;
      const settled = await termsOf("settled while paused");
      const won = await bet(ctx, settled, "alice", alice, 0, STAKE);
      await bet(ctx, settled, "bob", bob, 1, STAKE);
      const cancelled = await termsOf("cancelled while paused", { closesAt: (await latest()) + HOUR });
      const back = await bet(ctx, cancelled, "alice cancelled", alice, 0, STAKE);
      const expired = await termsOf("expired while paused");
      const old = await bet(ctx, expired, "alice expired", alice, 0, STAKE);
      const { ticket, signature, payment } = await ticketFor(ctx, cancelled, "during the pause", bob.address, 1, STAKE);

      await expect(markets.connect(outsider).pause()).to.be.revertedWithCustomError(markets, "AccessControlUnauthorizedAccount");
      await markets.connect(admin).pause();
      await expect(markets.connect(server).place(cancelled, ticket, signature, payment)).to.be.revertedWithCustomError(markets, "EnforcedPause");

      await closed(settled);
      await markets.connect(operator).settle(settled.market, 0);
      await markets.connect(operator).cancel(cancelled.market);
      await time.increaseTo(expired.closesAt + WEEK);
      await markets.connect(outsider).expire(expired.market);
      expect(await claimed(ctx, alice, [won.ticket.id, back.ticket.id, old.ticket.id])).to.equal(4n * STAKE);

      await markets.connect(admin).unpause();
      const fresh = await termsOf("after the pause");
      await bet(ctx, fresh, "after the pause", alice, 0, STAKE);
    });

    it("hands the contract to a new owner only once they accept, with the pauser role", async () => {
      const { markets, admin, alice, outsider } = await loadFixture(deploy);
      const ownerRole = await markets.DEFAULT_ADMIN_ROLE();
      const pauser = await markets.PAUSER_ROLE();

      await expect(markets.connect(alice).beginDefaultAdminTransfer(alice.address)).to.be.revertedWithCustomError(markets, "AccessControlUnauthorizedAccount");
      await expect(markets.connect(admin).grantRole(ownerRole, outsider.address)).to.be.revertedWithCustomError(markets, "AccessControlEnforcedDefaultAdminRules");

      await markets.connect(admin).beginDefaultAdminTransfer(outsider.address);
      await markets.connect(outsider).acceptDefaultAdminTransfer();

      expect(await markets.owner()).to.equal(outsider.address);
      expect(await markets.hasRole(pauser, admin.address)).to.equal(false);
      expect(await markets.hasRole(pauser, outsider.address)).to.equal(true);
      await expect(markets.connect(admin).pause()).to.be.revertedWithCustomError(markets, "AccessControlUnauthorizedAccount");
      await expect(markets.connect(admin).withdrawFees(admin.address, 1n)).to.be.revertedWithCustomError(markets, "AccessControlUnauthorizedAccount");
      await expect(markets.connect(outsider).pause()).to.emit(markets, "Paused");
    });

    it("takes no NURA at all, and counts Diamonds sent by a plain transfer as nobody's", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, markets, admin, alice } = ctx;

      await expect(alice.sendTransaction({ to: await markets.getAddress(), value: STAKE })).to.be.revert(ethers);
      expect(await ethers.provider.getBalance(await markets.getAddress())).to.equal(0n);

      await diamonds.connect(alice).transfer(markets, STAKE);
      expect(await markets.owed()).to.equal(0n);
      expect(await markets.fees()).to.equal(0n);
      expect(await markets.solvent()).to.equal(true);
      await expect(markets.connect(admin).withdrawFees(admin.address, 1n))
        .to.be.revertedWithCustomError(markets, "InsufficientFees")
        .withArgs(0n, 1n);
    });
  });

  describe("accounting", () => {
    it("stays solvent to the wei across markets, outcomes, fees, refunds and claims in any order", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, markets, operator, alice, bob, carol, dave, erin } = ctx;
      const people = [alice, bob, carol, dave, erin];
      const stakes = [1n, 7n, 333n, ethers.parseEther("0.123456789"), ethers.parseEther("50") + 13n, ethers.parseEther("499.999999999999999")];
      const fees = [0, 1, 99, 250, 499, 500];
      const placed: { id: string; from: Signer; market: number; outcome: number }[] = [];
      const terms: Terms[] = [];

      for (let m = 0; m < fees.length; ++m) {
        terms.push(await termsOf(`books ${m}`, { outcomes: 2 + (m % 3), feeBps: fees[m], closesAt: (await latest()) + HOUR }));
      }
      for (let i = 0; i < 36; ++i) {
        const m = i % terms.length;
        const outcome = (i * 7) % terms[m].outcomes;
        const from = people[(i * 3) % people.length];
        const { ticket } = await bet(ctx, terms[m], `books position ${i}`, from, outcome, stakes[(i * 5) % stakes.length]);
        placed.push({ id: ticket.id, from, market: m, outcome });
        await books(ctx);
      }

      await time.increase(HOUR);
      const resolved = await Promise.all(terms.map(async (t, m) => {
        if (m === 4) {
          await markets.connect(operator).cancel(t.market);
        } else {
          await markets.connect(operator).settle(t.market, m % t.outcomes);
        }
        await books(ctx);
        return (await markets.marketOf(t.market)).state;
      }));
      expect(resolved).to.include(SETTLED);

      for (const position of [...placed].reverse()) {
        if ((await markets.payoutOf(position.id)) === 0n) {
          continue;
        }
        await markets.connect(position.from).claim([position.id]);
        await books(ctx);
      }

      expect(await markets.owed()).to.equal(0n);
      expect(await diamonds.balanceOf(markets)).to.equal(await markets.fees());
    });

    it("says it is not solvent when the token's owner burns what it holds, and is again once it is minted back", async () => {
      const ctx = await loadFixture(deploy);
      const { diamonds, markets, admin, alice } = ctx;
      await bet(ctx, await termsOf("burnt"), "burnt", alice, 0, STAKE);

      await diamonds.connect(admin).adminBurn(markets, 1n);
      expect(await markets.solvent()).to.equal(false);
      await diamonds.connect(admin).mint(markets, 1n);
      expect(await markets.solvent()).to.equal(true);
    });
  });

  (measuring ? describe : describe.skip)("gas", () => {
    it("places, settles and claims within bounds", async () => {
      const ctx = await loadFixture(deploy);
      const { markets, operator, alice, bob } = ctx;
      const terms = await termsOf("gas", { feeBps: 100 });

      const first = await (await bet(ctx, terms, "gas first", alice, 0, STAKE)).tx.wait();
      const later = await (await bet(ctx, terms, "gas later", bob, 1, STAKE)).tx.wait();
      const a2 = await bet(ctx, terms, "gas alice again", alice, 0, STAKE);
      const a3 = await bet(ctx, terms, "gas alice third", alice, 0, STAKE);
      await closed(terms);
      const settle = await (await markets.connect(operator).settle(terms.market, 0)).wait();
      const one = await (await markets.connect(alice).claim([ticketOf("gas first")])).wait();
      const two = await (await markets.connect(alice).claim([a2.ticket.id, a3.ticket.id])).wait();

      console.log(`      place ${first!.gasUsed} (opening its market), ${later!.gasUsed} after; settle ${settle!.gasUsed}; claim one ${one!.gasUsed}, two ${two!.gasUsed}`);
      expect(first!.gasUsed).to.be.lessThan(340_000n);
      expect(later!.gasUsed).to.be.lessThan(240_000n);
      expect(settle!.gasUsed).to.be.lessThan(140_000n);
      expect(one!.gasUsed).to.be.lessThan(80_000n);
      expect(two!.gasUsed).to.be.lessThan(90_000n);
    });
  });
});
