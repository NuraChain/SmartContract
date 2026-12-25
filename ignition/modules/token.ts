import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

/**
 * Everything in contracts/token — deployed by `npm run deploy:nurachain:token`,
 * or `npx hardhat deploy --sc token --network <network>`: the bridge tokens and WNURA.
 *
 * The bridge tokens' admin defaults to the deploying account. To hand the roles to a
 * multisig instead, put this in ignition/params.json and pass --parameters:
 *
 *   { "token": { "admin": "0xYourMultisig" } }
 *
 * WNURA takes no constructor arguments and has no admin. ignition/modules/univ3.ts does
 * not find it by itself: pass its address as { "univ3": { "wnura": "0x..." } }. Deploying
 * this group again under another --deployment-id gives a second WNURA, and two wrapped
 * NURAs would split every native pool in half, so keep V3 on one of them.
 */
export default buildModule("token", (m) => {
  const admin = m.getParameter("admin", m.getAccount(0));

  const bridgeUSDT = m.contract("BridgeUSDT", [admin]);
  const bridgeBNB = m.contract("BridgeBNB", [admin]);
  const bridgeETH = m.contract("BridgeETH", [admin]);
  const bridgeBTC = m.contract("BridgeBTC", [admin]);
  const wnura = m.contract("WNURA");

  return { bridgeUSDT, bridgeBNB, bridgeETH, bridgeBTC, wnura };
});
