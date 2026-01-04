import type { WalletClient, Transport, Chain, Account } from "viem";
import { parseEther, formatEther, keccak256, toHex, zeroAddress, isAddress, getAddress, hashTypedData } from "viem";
import { OrderBuilder } from "../src/OrderBuilder";
import {
  ChainId,
  Side,
  SignatureType,
  EIP712_DOMAIN,
  ORDER_STRUCTURE,
  PROTOCOL_NAME,
  PROTOCOL_VERSION,
  AddressesByChainId,
} from "../src/Constants";
import { retainSignificantDigits, hashKernelMessage, eip712WrapHash } from "../src/internal/Utils";

/**
 * Compatibility tests to ensure viem functions work correctly
 * after migration from ethers.js
 */
describe("Viem Compatibility Tests", () => {
  const mockWalletClient = {
    account: {
      address: "0x0000000000000000000000000000000000000000",
    },
    signTypedData: jest.fn().mockResolvedValue("0xmocksignature"),
    signMessage: jest.fn().mockResolvedValue("0xmocksignature"),
  } as unknown as WalletClient<Transport, Chain, Account>;

  describe("parseEther and formatEther", () => {
    it("should parse ether correctly", () => {
      expect(parseEther("1")).toBe(1000000000000000000n);
      expect(parseEther("0.5")).toBe(500000000000000000n);
      expect(parseEther("100")).toBe(100000000000000000000n);
    });

    it("should format ether correctly", () => {
      expect(formatEther(1000000000000000000n)).toBe("1");
      expect(formatEther(500000000000000000n)).toBe("0.5");
      expect(formatEther(100000000000000000000n)).toBe("100");
    });

    it("should handle round-trip conversion", () => {
      const values = ["0.001", "1", "1000", "0.123456789012345678"];
      for (const value of values) {
        const parsed = parseEther(value);
        const formatted = formatEther(parsed);
        expect(formatted).toBe(value);
      }
    });
  });

  describe("keccak256 hashing", () => {
    it("should hash strings correctly", () => {
      const hash = keccak256(toHex("hello", { size: undefined }));
      expect(hash).toBe("0x1c8aff950685c2ed4bc3174f3472287b56d9517b9c948127319a09a7a36deac8");
    });

    it("should produce consistent hashes", () => {
      const input = toHex("test data", { size: undefined });
      const hash1 = keccak256(input);
      const hash2 = keccak256(input);
      expect(hash1).toBe(hash2);
    });

    it("should produce 32-byte hashes", () => {
      const hash = keccak256(toHex("any input", { size: undefined }));
      expect(hash.length).toBe(66); // 0x + 64 hex chars = 32 bytes
      expect(hash.startsWith("0x")).toBe(true);
    });
  });

  describe("Address utilities", () => {
    it("should validate addresses correctly", () => {
      expect(isAddress(zeroAddress)).toBe(true);
      expect(isAddress("0x1234567890123456789012345678901234567890")).toBe(true);
      expect(isAddress("invalid")).toBe(false);
      expect(isAddress("0x123")).toBe(false);
    });

    it("should checksum addresses correctly", () => {
      const lowercaseAddress = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045";
      const checksummed = getAddress(lowercaseAddress);
      expect(checksummed).toBe("0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045");
    });
  });

  describe("hashKernelMessage utility", () => {
    it("should hash kernel messages correctly", () => {
      const messageHash = keccak256(toHex("test message", { size: undefined }));
      const kernelHash = hashKernelMessage(messageHash);

      expect(kernelHash.length).toBe(66);
      expect(kernelHash.startsWith("0x")).toBe(true);
      expect(kernelHash).not.toBe(messageHash); // Should be different
    });
  });

  describe("retainSignificantDigits utility", () => {
    it("should retain significant digits correctly", () => {
      expect(retainSignificantDigits(123456789n, 3)).toBe(123000000n);
      expect(retainSignificantDigits(999n, 2)).toBe(990n);
      expect(retainSignificantDigits(0n, 5)).toBe(0n);
    });

    it("should handle negative numbers", () => {
      expect(retainSignificantDigits(-123456789n, 3)).toBe(-123000000n);
    });

    it("should not change numbers shorter than significant digits", () => {
      expect(retainSignificantDigits(99n, 5)).toBe(99n);
    });
  });

  describe("EIP-712 typed data", () => {
    it("should build valid typed data for orders", () => {
      const orderBuilder = OrderBuilder.make(ChainId.BnbMainnet, undefined, {
        generateSalt: () => "12345",
      });

      const order = orderBuilder.buildOrder("LIMIT", {
        side: Side.BUY,
        signer: zeroAddress,
        tokenId: "123",
        makerAmount: parseEther("10"),
        takerAmount: parseEther("5"),
        feeRateBps: 0,
      });

      const typedData = orderBuilder.buildTypedData(order, { isNegRisk: false, isYieldBearing: false });

      expect(typedData.primaryType).toBe("Order");
      expect(typedData.domain.name).toBe(PROTOCOL_NAME);
      expect(typedData.domain.version).toBe(PROTOCOL_VERSION);
      expect(typedData.domain.chainId).toBe(ChainId.BnbMainnet);
      expect(typedData.types).toEqual({
        EIP712Domain: EIP712_DOMAIN,
        Order: ORDER_STRUCTURE,
      });
    });

    it("should produce valid typed data hash", () => {
      const orderBuilder = OrderBuilder.make(ChainId.BnbMainnet, undefined, {
        generateSalt: () => "12345",
      });

      const order = orderBuilder.buildOrder("LIMIT", {
        side: Side.BUY,
        signer: zeroAddress,
        tokenId: "123",
        makerAmount: parseEther("10"),
        takerAmount: parseEther("5"),
        feeRateBps: 0,
      });

      const typedData = orderBuilder.buildTypedData(order, { isNegRisk: false, isYieldBearing: false });
      const hash = orderBuilder.buildTypedDataHash(typedData);

      expect(hash.length).toBe(66);
      expect(hash.startsWith("0x")).toBe(true);
    });

    it("should produce different hashes for different orders", () => {
      const orderBuilder = OrderBuilder.make(ChainId.BnbMainnet, undefined, {
        generateSalt: () => "12345",
      });

      const order1 = orderBuilder.buildOrder("LIMIT", {
        side: Side.BUY,
        signer: zeroAddress,
        tokenId: "123",
        makerAmount: parseEther("10"),
        takerAmount: parseEther("5"),
        feeRateBps: 0,
      });

      const order2 = orderBuilder.buildOrder("LIMIT", {
        side: Side.SELL,
        signer: zeroAddress,
        tokenId: "123",
        makerAmount: parseEther("10"),
        takerAmount: parseEther("5"),
        feeRateBps: 0,
      });

      const typedData1 = orderBuilder.buildTypedData(order1, { isNegRisk: false, isYieldBearing: false });
      const typedData2 = orderBuilder.buildTypedData(order2, { isNegRisk: false, isYieldBearing: false });
      const hash1 = orderBuilder.buildTypedDataHash(typedData1);
      const hash2 = orderBuilder.buildTypedDataHash(typedData2);

      expect(hash1).not.toBe(hash2);
    });
  });

  describe("Contract address configuration", () => {
    it("should have valid addresses for BNB mainnet", () => {
      const addresses = AddressesByChainId[ChainId.BnbMainnet];

      expect(isAddress(addresses.CTF_EXCHANGE)).toBe(true);
      expect(isAddress(addresses.NEG_RISK_CTF_EXCHANGE)).toBe(true);
      expect(isAddress(addresses.NEG_RISK_ADAPTER)).toBe(true);
      expect(isAddress(addresses.CONDITIONAL_TOKENS)).toBe(true);
      expect(isAddress(addresses.USDT)).toBe(true);
    });

    it("should have valid addresses for BNB testnet", () => {
      const addresses = AddressesByChainId[ChainId.BnbTestnet];

      expect(isAddress(addresses.CTF_EXCHANGE)).toBe(true);
      expect(isAddress(addresses.NEG_RISK_CTF_EXCHANGE)).toBe(true);
      expect(isAddress(addresses.NEG_RISK_ADAPTER)).toBe(true);
      expect(isAddress(addresses.CONDITIONAL_TOKENS)).toBe(true);
      expect(isAddress(addresses.USDT)).toBe(true);
    });
  });

  describe("Order building consistency", () => {
    it("should produce consistent orders with same inputs", () => {
      const orderBuilder = OrderBuilder.make(ChainId.BnbMainnet, undefined, {
        generateSalt: () => "fixed-salt",
      });

      const orderParams = {
        side: Side.BUY,
        signer: "0x1234567890123456789012345678901234567890" as `0x${string}`,
        tokenId: "999",
        makerAmount: parseEther("100"),
        takerAmount: parseEther("50"),
        feeRateBps: 100,
      };

      const order1 = orderBuilder.buildOrder("LIMIT", orderParams);
      const order2 = orderBuilder.buildOrder("LIMIT", orderParams);

      expect(order1.salt).toBe(order2.salt);
      expect(order1.maker).toBe(order2.maker);
      expect(order1.makerAmount).toBe(order2.makerAmount);
      expect(order1.takerAmount).toBe(order2.takerAmount);
    });
  });
});
