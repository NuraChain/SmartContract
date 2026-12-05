import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

/**
 * ArcadeDiamonds alone, from contracts/baziche - deployed by `npm run deploy:nurachain:bazichediamonds`,
 * or `npx hardhat deploy --sc bazichediamonds --network <network>`. A group of its own so that a
 * chain which already holds the vault, the achievements, the shop, the gifts' contract, the markets
 * and the looks is not given a second of each.
 *
 *   {
 *     "bazichediamonds": {
 *       "owner": "0xYourOwnerWallet"
 *     }
 *   }
 *
 * `owner` defaults to the deployer, and is the only key that mints and burns. It is handed on in
 * two steps, `transferOwnership(next)` then `acceptOwnership()`, and cannot be renounced.
 *
 * Nothing is minted at deployment. Afterwards the owner mints stock into the Arcade server's
 * treasury wallet, `mint(treasury, amount)`, and the server sends paid packs from it with
 * `transfer`. The treasury is deliberately not the owner: the server's env holds the treasury's
 * key, which cannot mint.
 */
export default buildModule("bazichediamonds", (m) => {
  const owner = m.getParameter("owner", m.getAccount(0));

  const diamonds = m.contract("ArcadeDiamonds", [owner]);

  return { diamonds };
});
