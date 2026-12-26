import { network } from "hardhat";

const { ethers } = await network.getOrCreate();

/**
 * How a player pays in Diamonds, shared by the test/Arcade*.test.ts suites: they sign a payment
 * (EIP-3009, `ReceiveWithAuthorization`), and the contract it names takes it when anybody sends it.
 */

export const PAYMENT_TYPES = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};

export const CANCEL_TYPES = {
  CancelAuthorization: [
    { name: "authorizer", type: "address" },
    { name: "nonce", type: "bytes32" },
  ],
};

type Signer = Awaited<ReturnType<typeof ethers.getSigners>>[number];

type Addressable = { getAddress(): Promise<string> };

export type Payment = {
  from: string;
  to: string;
  value: bigint;
  validBefore: bigint;
  nonce: string;
  /** 0 in every payment Arcade asks for. */
  validAfter?: bigint;
};

/** The EIP-712 domain payments are signed under: the token at this address, on this chain. */
export async function diamondsDomain(diamonds: Addressable, chainId?: bigint) {
  return {
    name: "Baziche Diamonds",
    version: "1",
    chainId: chainId ?? (await ethers.provider.getNetwork()).chainId,
    verifyingContract: await diamonds.getAddress(),
  };
}

/** `by`'s signature over a payment out of `payment.from`, which is their own wallet unless a test is about another. */
export async function signPayment(diamonds: Addressable, by: Signer, payment: Payment, chainId?: bigint) {
  return by.signTypedData(await diamondsDomain(diamonds, chainId), PAYMENT_TYPES, { ...payment, validAfter: payment.validAfter ?? 0n });
}

/** `by` takes one of their signed payments back, before anybody used it. */
export async function cancelPayment(diamonds: Addressable, by: Signer, nonce: string) {
  const token = await ethers.getContractAt("ArcadeDiamonds", await diamonds.getAddress());
  const signature = await by.signTypedData(await diamondsDomain(diamonds), CANCEL_TYPES, { authorizer: by.address, nonce });

  return token.cancelAuthorization(by.address, nonce, signature);
}
