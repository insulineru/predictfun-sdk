import type { Abi, Address, Hex, TypedDataDomain, PublicClient, WalletClient, GetContractReturnType } from "viem";
import { concat, domainSeparator, encodeAbiParameters, getContract, keccak256, toHex } from "viem";

/**
 * Creates a contract accessor function that returns the contract instance with a given client.
 *
 * @template TAbi - The ABI type for the contract.
 * @param {Address} address - The contract address.
 * @param {TAbi} abi - The contract ABI.
 * @returns A function that takes a client and returns the contract instance.
 */
export function makeContract<TAbi extends Abi>(address: Address, abi: TAbi) {
  return <TClient extends PublicClient | WalletClient>(
    client: TClient,
  ): GetContractReturnType<TAbi, TClient, Address> => {
    return getContract({
      address,
      abi,
      client,
    }) as GetContractReturnType<TAbi, TClient, Address>;
  };
}

/**
 * Hashes a message for the Kernel smart wallet.
 *
 * @param {Hex} messageHash - The message hash to wrap.
 * @returns {Hex} The wrapped message hash.
 */
export function hashKernelMessage(messageHash: Hex): Hex {
  const kernelTypeHash = keccak256(toHex("Kernel(bytes32 hash)", { size: undefined }));
  const encoded = encodeAbiParameters(
    [
      { type: "bytes32", name: "typeHash" },
      { type: "bytes32", name: "hash" },
    ],
    [kernelTypeHash, messageHash],
  );
  return keccak256(encoded);
}

/**
 * Wraps a message hash with EIP-712 domain separator for Kernel smart wallet.
 *
 * @param {Hex} messageHash - The message hash to wrap.
 * @param {TypedDataDomain} domain - The EIP-712 domain.
 * @returns {Hex} The EIP-712 wrapped hash.
 */
export function eip712WrapHash(messageHash: Hex, domain: TypedDataDomain): Hex {
  const domainHash = domainSeparator({ domain });
  const finalMessageHash = hashKernelMessage(messageHash);

  return keccak256(concat(["0x1901", domainHash, finalMessageHash]));
}

/**
 * Retains the specified number of significant digits.
 *
 * In the case of negative numbers, the significant digits are retained as
 * expected without the
 *
 *
 * @param num - The bigint number to truncate.
 * @param significantDigits - The number of significant digits to retain.
 *
 * @returns The bigint number with the specified significant digits retained.
 */
export function retainSignificantDigits(num: bigint, significantDigits: number): bigint {
  if (num === BigInt(0)) return BigInt(0);

  const isNegative = num < BigInt(0); // Check if the number is negative
  const absNum = isNegative ? -num : num; // Work with the absolute value

  // Convert to string to find magnitude (length before trailing zeros)
  const str = absNum.toString();
  const magnitude = str.length;

  // Calculate divisor to remove excess digits
  const excess = magnitude - significantDigits;
  if (excess <= 0) return num; // Return original number if no truncation is needed

  const divisor = BigInt(10) ** BigInt(excess);

  // Divide then multiply to truncate, and restore the sign
  return isNegative ? -(absNum / divisor) * divisor : (absNum / divisor) * divisor;
}
