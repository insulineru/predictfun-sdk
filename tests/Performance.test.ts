import type { WalletClient, Transport, Chain, Account } from "viem";
import { parseEther, keccak256, toHex, zeroAddress, hashTypedData } from "viem";
import { OrderBuilder } from "../src/OrderBuilder";
import {
  ChainId,
  Side,
  EIP712_DOMAIN,
  ORDER_STRUCTURE,
  PROTOCOL_NAME,
  PROTOCOL_VERSION,
  AddressesByChainId,
} from "../src/Constants";
import { retainSignificantDigits, hashKernelMessage, eip712WrapHash } from "../src/internal/Utils";

/**
 * Performance tests to ensure viem operations are performant
 * These tests measure operation times and ensure they stay within acceptable bounds
 */
describe("Performance Tests", () => {
  const ITERATIONS = 1000;
  const MAX_TIME_MS = 5000; // Max time for 1000 iterations

  const mockWalletClient = {
    account: {
      address: "0x0000000000000000000000000000000000000000",
    },
    signTypedData: jest.fn().mockResolvedValue("0xmocksignature"),
    signMessage: jest.fn().mockResolvedValue("0xmocksignature"),
  } as unknown as WalletClient<Transport, Chain, Account>;

  describe("parseEther performance", () => {
    it(`should parse ${ITERATIONS} values within ${MAX_TIME_MS}ms`, () => {
      const start = performance.now();
      for (let i = 0; i < ITERATIONS; i++) {
        parseEther(`${i}.${i}`);
      }
      const elapsed = performance.now() - start;

      console.log(
        `parseEther: ${ITERATIONS} iterations in ${elapsed.toFixed(2)}ms (${(elapsed / ITERATIONS).toFixed(4)}ms/op)`,
      );
      expect(elapsed).toBeLessThan(MAX_TIME_MS);
    });
  });

  describe("keccak256 performance", () => {
    it(`should hash ${ITERATIONS} values within ${MAX_TIME_MS}ms`, () => {
      const testData = toHex("test data for hashing", { size: undefined });

      const start = performance.now();
      for (let i = 0; i < ITERATIONS; i++) {
        keccak256(testData);
      }
      const elapsed = performance.now() - start;

      console.log(
        `keccak256: ${ITERATIONS} iterations in ${elapsed.toFixed(2)}ms (${(elapsed / ITERATIONS).toFixed(4)}ms/op)`,
      );
      expect(elapsed).toBeLessThan(MAX_TIME_MS);
    });
  });

  describe("hashKernelMessage performance", () => {
    it(`should hash ${ITERATIONS} kernel messages within ${MAX_TIME_MS}ms`, () => {
      const messageHash = keccak256(toHex("test message", { size: undefined }));

      const start = performance.now();
      for (let i = 0; i < ITERATIONS; i++) {
        hashKernelMessage(messageHash);
      }
      const elapsed = performance.now() - start;

      console.log(
        `hashKernelMessage: ${ITERATIONS} iterations in ${elapsed.toFixed(2)}ms (${(elapsed / ITERATIONS).toFixed(4)}ms/op)`,
      );
      expect(elapsed).toBeLessThan(MAX_TIME_MS);
    });
  });

  describe("retainSignificantDigits performance", () => {
    it(`should process ${ITERATIONS} values within ${MAX_TIME_MS}ms`, () => {
      const start = performance.now();
      for (let i = 0; i < ITERATIONS; i++) {
        retainSignificantDigits(BigInt(i * 1000000000), 5);
      }
      const elapsed = performance.now() - start;

      console.log(
        `retainSignificantDigits: ${ITERATIONS} iterations in ${elapsed.toFixed(2)}ms (${(elapsed / ITERATIONS).toFixed(4)}ms/op)`,
      );
      expect(elapsed).toBeLessThan(MAX_TIME_MS);
    });
  });

  describe("Order building performance", () => {
    let orderBuilder: OrderBuilder;

    beforeAll(() => {
      let counter = 0;
      orderBuilder = OrderBuilder.make(ChainId.BnbMainnet, undefined, {
        generateSalt: () => String(counter++),
      });
    });

    it(`should build ${ITERATIONS} limit orders within ${MAX_TIME_MS}ms`, () => {
      const start = performance.now();
      for (let i = 0; i < ITERATIONS; i++) {
        orderBuilder.buildOrder("LIMIT", {
          side: i % 2 === 0 ? Side.BUY : Side.SELL,
          signer: zeroAddress,
          tokenId: String(i),
          makerAmount: parseEther("10"),
          takerAmount: parseEther("5"),
          feeRateBps: 0,
        });
      }
      const elapsed = performance.now() - start;

      console.log(
        `buildOrder (LIMIT): ${ITERATIONS} iterations in ${elapsed.toFixed(2)}ms (${(elapsed / ITERATIONS).toFixed(4)}ms/op)`,
      );
      expect(elapsed).toBeLessThan(MAX_TIME_MS);
    });

    it(`should build ${ITERATIONS} market orders within ${MAX_TIME_MS}ms`, () => {
      const start = performance.now();
      for (let i = 0; i < ITERATIONS; i++) {
        orderBuilder.buildOrder("MARKET", {
          side: i % 2 === 0 ? Side.BUY : Side.SELL,
          signer: zeroAddress,
          tokenId: String(i),
          makerAmount: parseEther("10"),
          takerAmount: parseEther("5"),
          feeRateBps: 0,
        });
      }
      const elapsed = performance.now() - start;

      console.log(
        `buildOrder (MARKET): ${ITERATIONS} iterations in ${elapsed.toFixed(2)}ms (${(elapsed / ITERATIONS).toFixed(4)}ms/op)`,
      );
      expect(elapsed).toBeLessThan(MAX_TIME_MS);
    });
  });

  describe("Typed data building performance", () => {
    let orderBuilder: OrderBuilder;

    beforeAll(() => {
      let counter = 0;
      orderBuilder = OrderBuilder.make(ChainId.BnbMainnet, undefined, {
        generateSalt: () => String(counter++),
      });
    });

    it(`should build ${ITERATIONS} typed data objects within ${MAX_TIME_MS}ms`, () => {
      const order = orderBuilder.buildOrder("LIMIT", {
        side: Side.BUY,
        signer: zeroAddress,
        tokenId: "123",
        makerAmount: parseEther("10"),
        takerAmount: parseEther("5"),
        feeRateBps: 0,
      });

      const start = performance.now();
      for (let i = 0; i < ITERATIONS; i++) {
        orderBuilder.buildTypedData(order, { isNegRisk: i % 2 === 0, isYieldBearing: i % 3 === 0 });
      }
      const elapsed = performance.now() - start;

      console.log(
        `buildTypedData: ${ITERATIONS} iterations in ${elapsed.toFixed(2)}ms (${(elapsed / ITERATIONS).toFixed(4)}ms/op)`,
      );
      expect(elapsed).toBeLessThan(MAX_TIME_MS);
    });

    it(`should hash ${ITERATIONS} typed data objects within ${MAX_TIME_MS}ms`, () => {
      const order = orderBuilder.buildOrder("LIMIT", {
        side: Side.BUY,
        signer: zeroAddress,
        tokenId: "123",
        makerAmount: parseEther("10"),
        takerAmount: parseEther("5"),
        feeRateBps: 0,
      });
      const typedData = orderBuilder.buildTypedData(order, { isNegRisk: false, isYieldBearing: false });

      const start = performance.now();
      for (let i = 0; i < ITERATIONS; i++) {
        orderBuilder.buildTypedDataHash(typedData);
      }
      const elapsed = performance.now() - start;

      console.log(
        `buildTypedDataHash: ${ITERATIONS} iterations in ${elapsed.toFixed(2)}ms (${(elapsed / ITERATIONS).toFixed(4)}ms/op)`,
      );
      expect(elapsed).toBeLessThan(MAX_TIME_MS);
    });
  });

  describe("Limit order amounts calculation performance", () => {
    let orderBuilder: OrderBuilder;

    beforeAll(() => {
      orderBuilder = OrderBuilder.make(ChainId.BnbMainnet);
    });

    it(`should calculate ${ITERATIONS} limit order amounts within ${MAX_TIME_MS}ms`, () => {
      const start = performance.now();
      for (let i = 0; i < ITERATIONS; i++) {
        orderBuilder.getLimitOrderAmounts({
          side: i % 2 === 0 ? Side.BUY : Side.SELL,
          pricePerShareWei: parseEther("0.5"),
          quantityWei: parseEther("100"),
        });
      }
      const elapsed = performance.now() - start;

      console.log(
        `getLimitOrderAmounts: ${ITERATIONS} iterations in ${elapsed.toFixed(2)}ms (${(elapsed / ITERATIONS).toFixed(4)}ms/op)`,
      );
      expect(elapsed).toBeLessThan(MAX_TIME_MS);
    });
  });

  describe("Market order amounts calculation performance", () => {
    let orderBuilder: OrderBuilder;
    const mockBook = {
      updateTimestampMs: Date.now(),
      asks: [
        [0.5, 100],
        [0.6, 200],
        [0.7, 300],
      ] as [number, number][],
      bids: [
        [0.4, 100],
        [0.3, 200],
        [0.2, 300],
      ] as [number, number][],
    };

    beforeAll(() => {
      orderBuilder = OrderBuilder.make(ChainId.BnbMainnet);
    });

    it(`should calculate ${ITERATIONS} market order amounts within ${MAX_TIME_MS}ms`, () => {
      const start = performance.now();
      for (let i = 0; i < ITERATIONS; i++) {
        orderBuilder.getMarketOrderAmounts(
          {
            side: i % 2 === 0 ? Side.BUY : Side.SELL,
            quantityWei: parseEther("50"),
          },
          mockBook,
        );
      }
      const elapsed = performance.now() - start;

      console.log(
        `getMarketOrderAmounts: ${ITERATIONS} iterations in ${elapsed.toFixed(2)}ms (${(elapsed / ITERATIONS).toFixed(4)}ms/op)`,
      );
      expect(elapsed).toBeLessThan(MAX_TIME_MS);
    });
  });

  describe("Full order workflow performance", () => {
    let orderBuilder: OrderBuilder;

    beforeAll(async () => {
      let counter = 0;
      orderBuilder = await OrderBuilder.make(ChainId.BnbMainnet, mockWalletClient, {
        generateSalt: () => String(counter++),
      });
    });

    it(`should complete ${ITERATIONS / 10} full order workflows within ${MAX_TIME_MS}ms`, async () => {
      const iterations = ITERATIONS / 10; // Fewer iterations since this is more complex

      const start = performance.now();
      for (let i = 0; i < iterations; i++) {
        // 1. Calculate amounts
        const amounts = orderBuilder.getLimitOrderAmounts({
          side: Side.BUY,
          pricePerShareWei: parseEther("0.5"),
          quantityWei: parseEther("100"),
        });

        // 2. Build order
        const order = orderBuilder.buildOrder("LIMIT", {
          side: Side.BUY,
          signer: zeroAddress,
          tokenId: String(i),
          makerAmount: amounts.makerAmount,
          takerAmount: amounts.takerAmount,
          feeRateBps: 0,
        });

        // 3. Build typed data
        const typedData = orderBuilder.buildTypedData(order, { isNegRisk: false, isYieldBearing: false });

        // 4. Hash typed data
        orderBuilder.buildTypedDataHash(typedData);

        // 5. Sign order
        await orderBuilder.signTypedDataOrder(typedData);
      }
      const elapsed = performance.now() - start;

      console.log(
        `Full workflow: ${iterations} iterations in ${elapsed.toFixed(2)}ms (${(elapsed / iterations).toFixed(4)}ms/op)`,
      );
      expect(elapsed).toBeLessThan(MAX_TIME_MS);
    });
  });
});
