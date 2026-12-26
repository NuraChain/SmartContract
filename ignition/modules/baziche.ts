import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

/**
 * ArcadeVault, from contracts/baziche — deployed by `npm run deploy:nurachain:baziche`,
 * or `npx hardhat deploy --sc baziche --network <network>`. It holds the Diamonds players stake
 * on Arcade's paid tables. The folder's other contracts each have a group of their own.
 *
 *   {
 *     "baziche": {
 *       "diamonds":      "0xArcadeDiamonds",
 *       "admin":         "0xYourAdminWallet",
 *       "referee":       "0xTheArcadeServersKey",
 *       "fee":           500,
 *       "maxStake":      "1000000000000000000000n",
 *       "reclaimAfter":  259200
 *     }
 *   }
 *
 * `diamonds` is ArcadeDiamonds' address on the same chain, from `bazichediamonds`, which is deployed
 * first. It has no default and cannot be changed afterwards.
 *
 * `admin` defaults to the deployer and receives the vault's admin and pauser roles.
 *
 * `referee` is the address of the Arcade server's key (its `NURA_REFEREE_KEY`), the only key
 * that can open, pay and refund games. It defaults to the deployer, which is fine for a local
 * chain and a bad idea anywhere real: the deployer would then be the key that says who won.
 * The admin can move the role later with `grantRole` and `revokeRole`. `admin` itself is handed
 * on in two steps: `beginDefaultAdminTransfer(next)`, then `acceptDefaultAdminTransfer()` from
 * the next owner.
 *
 * `fee` is in basis points (500 is 5%, from 100 to 1,500), `maxStake` is the most one player may
 * stake on one game, with 18 decimals (1,000 Diamonds by default), and `reclaimAfter` is how many seconds
 * after a game opens anybody may return its stakes if it was never paid (three days by
 * default, between one and thirty). The last one is immutable.
 */
export default buildModule("baziche", (m) => {
  const diamonds = m.getParameter<string>("diamonds");
  const admin = m.getParameter("admin", m.getAccount(0));
  const referee = m.getParameter("referee", m.getAccount(0));
  const fee = m.getParameter("fee", 500);
  const maxStake = m.getParameter("maxStake", 1_000n * 10n ** 18n);
  const reclaimAfter = m.getParameter("reclaimAfter", 3 * 24 * 60 * 60);

  const vault = m.contract("ArcadeVault", [diamonds, admin, referee, fee, maxStake, reclaimAfter]);

  return { vault };
});
