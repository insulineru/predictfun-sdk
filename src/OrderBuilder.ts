import type {
  Addresses,
  BuildOrderInput,
  EIP712TypedData,
  Order,
  OrderStrategy,
  MarketHelperInput,
  Book,
  OrderAmounts,
  ProcessedBookAmounts,
  SignedOrder,
  LimitHelperInput,
  Erc1155Approval,
  Erc20Approval,
  Approval,
  TransactionResult,
  CancelOrdersOptions,
  RedeemPositionsOptions,
  MergePositionsOptions,
  SetApprovalsResult,
  Address,
  MarketHelperValueInput,
  LogLevel,
  CtfIdentifier,
  DepthLevel,
} from "./Types";
import type { PublicClient, WalletClient, Transport, Chain, Account, Hex } from "viem";
import type { ChainId } from "./Constants";
import type { Optional } from "./internal/Types";
import {
  parseEther,
  zeroAddress,
  zeroHash,
  maxInt256,
  maxUint256,
  concat,
  pad,
  toHex,
  hashTypedData,
  encodeFunctionData,
  hashMessage,
  getContract,
} from "viem";
import { eip712WrapHash, retainSignificantDigits } from "./internal/Utils";
import {
  FailedOrderSignError,
  FailedTypedDataEncoderError,
  InvalidExpirationError,
  InvalidNegRiskConfig,
  InvalidQuantityError,
  InvalidSignerError,
  MakerSignerMismatchError,
  MissingSignerError,
} from "./Errors";
import {
  Side,
  EIP712_DOMAIN,
  ORDER_STRUCTURE,
  PROTOCOL_NAME,
  PROTOCOL_VERSION,
  SignatureType,
  AddressesByChainId,
  KernelDomainByChainId,
  MAX_SALT,
  FIVE_MINUTES_SECONDS,
  createClientForChain,
} from "./Constants";
import {
  ConditionalTokensAbi,
  YieldBearingConditionalTokensAbi,
  CTFExchangeAbi,
  NegRiskAdapterAbi,
  NegRiskCtfExchangeAbi,
  ECDSAValidatorAbi,
  ERC20Abi,
  KernelAbi,
} from "./abis";
import { Logger } from "./Logger";

/**
 * @remarks The precision represents the number of decimals supported. By default, it's set to 18 (for wei).
 * @remarks When defining a `predictAccount` address the `OrderBuilder` signer must be the Privy exported wallet, from the account's settings.
 */
interface OrderBuilderOptions {
  addresses?: Addresses;
  precision?: number;
  /**
   * When defining a `predictAccount` address the `OrderBuilder` signer must be the Privy exported wallet, from the account's settings.
   */
  predictAccount?: Address;
  generateSalt?: () => string;
  logLevel?: LogLevel;
  /**
   * Optional custom transport for the public client (e.g., custom RPC URL).
   */
  transport?: Transport;
}

/**
 * Default function to generate a random salt for the order.
 *
 * @returns {string} A random numeric string value for the salt.
 */
export const generateOrderSalt = (): string => {
  return String(Math.round(Math.random() * MAX_SALT));
};

// Contract instance type that includes both read and write methods
// Using mapped types that always return defined functions to avoid "possibly undefined" errors
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ReadMethods = { [K: string]: (...args: any[]) => Promise<any> };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type WriteMethods = { [K: string]: (...args: any[]) => Promise<Hex> };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
interface ContractInstance<TAbi extends readonly any[] = readonly any[]> {
  address: Address;
  abi: TAbi;
  read: ReadMethods;
  write: WriteMethods;
}

type CTFExchangeContract = ContractInstance<typeof CTFExchangeAbi>;
type NegRiskCtfExchangeContract = ContractInstance<typeof NegRiskCtfExchangeAbi>;
type NegRiskAdapterContract = ContractInstance<typeof NegRiskAdapterAbi>;
type ConditionalTokensContract = ContractInstance<typeof ConditionalTokensAbi>;
type YieldBearingConditionalTokensContract = ContractInstance<typeof YieldBearingConditionalTokensAbi>;
type ERC20Contract = ContractInstance<typeof ERC20Abi>;
type KernelContract = ContractInstance<typeof KernelAbi>;
type ECDSAValidatorContract = ContractInstance<typeof ECDSAValidatorAbi>;

/**
 * Contract instances used by the OrderBuilder.
 */
interface ContractInstances {
  YIELD_BEARING_CTF_EXCHANGE: CTFExchangeContract;
  YIELD_BEARING_NEG_RISK_CTF_EXCHANGE: NegRiskCtfExchangeContract;
  YIELD_BEARING_NEG_RISK_ADAPTER: NegRiskAdapterContract;
  YIELD_BEARING_CONDITIONAL_TOKENS: YieldBearingConditionalTokensContract;
  YIELD_BEARING_NEG_RISK_CONDITIONAL_TOKENS: ConditionalTokensContract;

  CTF_EXCHANGE: CTFExchangeContract;
  NEG_RISK_CTF_EXCHANGE: NegRiskCtfExchangeContract;
  NEG_RISK_ADAPTER: NegRiskAdapterContract;
  CONDITIONAL_TOKENS: ConditionalTokensContract;
  NEG_RISK_CONDITIONAL_TOKENS: ConditionalTokensContract;

  USDT: ERC20Contract;
  KERNEL: KernelContract;
  ECDSA_VALIDATOR: ECDSAValidatorContract;
}

/**
 * Helper class to build orders.
 *
 * To create a new instance of the `OrderBuilder` class, call the async `make` method.
 */
export class OrderBuilder {
  private readonly executionMode: Hex = zeroHash;

  /**
   * Initializes a new instance of the OrderBuilder class.
   *
   * @param {ChainId} chainId - The chain ID for the network.
   * @param {undefined} - Do not pass a wallet client, no contract functionality will be available.
   * @returns {OrderBuilder} A new OrderBuilder instance without contract functionality.
   */
  static make(chainId: ChainId, walletClient?: undefined, options?: OrderBuilderOptions): OrderBuilder;
  /**
   * Initializes a new instance of the OrderBuilder class with contract functionality.
   *
   * @param {ChainId} chainId - The chain ID for the network.
   * @param {WalletClient} walletClient - Wallet client for signing orders.
   * @param {OrderBuilderOptions} [options] - Optional order configuration options.
   * @returns {Promise<OrderBuilder>} A new OrderBuilder instance with contract functionality.
   */
  static make(
    chainId: ChainId,
    walletClient: WalletClient<Transport, Chain, Account>,
    options?: OrderBuilderOptions,
  ): Promise<OrderBuilder>;
  static make(
    chainId: ChainId,
    walletClient: WalletClient<Transport, Chain, Account> | undefined,
    options?: OrderBuilderOptions,
  ): OrderBuilder | Promise<OrderBuilder> {
    let contracts: ContractInstances | undefined = undefined;
    const addresses = options?.addresses ?? AddressesByChainId[chainId];
    const generateSalt = options?.generateSalt ?? generateOrderSalt;
    const precision = options?.precision ? 10n ** BigInt(options.precision) : BigInt(1e18);
    const predictAccount = options?.predictAccount;
    const logger = new Logger(options?.logLevel);

    // Create public client for read operations
    const publicClient = createClientForChain(chainId, options?.transport);

    if (walletClient) {
      const client = { public: publicClient, wallet: walletClient };

      // Cast to ContractInstances - viem's getContract returns contracts with read/write methods
      // but TypeScript's inference is overly conservative about their presence
      contracts = {
        YIELD_BEARING_CTF_EXCHANGE: getContract({
          address: addresses.YIELD_BEARING_CTF_EXCHANGE as Address,
          abi: CTFExchangeAbi,
          client,
        }),
        YIELD_BEARING_NEG_RISK_CTF_EXCHANGE: getContract({
          address: addresses.YIELD_BEARING_NEG_RISK_CTF_EXCHANGE as Address,
          abi: NegRiskCtfExchangeAbi,
          client,
        }),
        YIELD_BEARING_NEG_RISK_ADAPTER: getContract({
          address: addresses.YIELD_BEARING_NEG_RISK_ADAPTER as Address,
          abi: NegRiskAdapterAbi,
          client,
        }),
        YIELD_BEARING_CONDITIONAL_TOKENS: getContract({
          address: addresses.YIELD_BEARING_CONDITIONAL_TOKENS as Address,
          abi: YieldBearingConditionalTokensAbi,
          client,
        }),
        YIELD_BEARING_NEG_RISK_CONDITIONAL_TOKENS: getContract({
          address: addresses.YIELD_BEARING_NEG_RISK_CONDITIONAL_TOKENS as Address,
          abi: ConditionalTokensAbi,
          client,
        }),

        CTF_EXCHANGE: getContract({
          address: addresses.CTF_EXCHANGE as Address,
          abi: CTFExchangeAbi,
          client,
        }),
        NEG_RISK_CTF_EXCHANGE: getContract({
          address: addresses.NEG_RISK_CTF_EXCHANGE as Address,
          abi: NegRiskCtfExchangeAbi,
          client,
        }),
        NEG_RISK_ADAPTER: getContract({
          address: addresses.NEG_RISK_ADAPTER as Address,
          abi: NegRiskAdapterAbi,
          client,
        }),
        CONDITIONAL_TOKENS: getContract({
          address: addresses.CONDITIONAL_TOKENS as Address,
          abi: ConditionalTokensAbi,
          client,
        }),
        NEG_RISK_CONDITIONAL_TOKENS: getContract({
          address: addresses.NEG_RISK_CONDITIONAL_TOKENS as Address,
          abi: ConditionalTokensAbi,
          client,
        }),

        USDT: getContract({
          address: addresses.USDT as Address,
          abi: ERC20Abi,
          client,
        }),
        KERNEL: getContract({
          address: (predictAccount ?? addresses.KERNEL) as Address,
          abi: KernelAbi,
          client,
        }),
        ECDSA_VALIDATOR: getContract({
          address: addresses.ECDSA_VALIDATOR as Address,
          abi: ECDSAValidatorAbi,
          client,
        }),
      } as unknown as ContractInstances;

      if (predictAccount) {
        const contract = contracts.ECDSA_VALIDATOR;
        return contract.read.ecdsaValidatorStorage([predictAccount]).then((owner) => {
          if (owner !== walletClient.account.address) {
            throw new InvalidSignerError();
          }

          return new OrderBuilder(
            chainId,
            precision,
            addresses,
            generateSalt,
            logger,
            publicClient,
            walletClient,
            predictAccount,
            contracts,
          );
        });
      }
    }

    return new OrderBuilder(
      chainId,
      precision,
      addresses,
      generateSalt,
      logger,
      publicClient,
      walletClient,
      predictAccount,
      contracts,
    );
  }

  constructor(
    private readonly chainId: ChainId,
    private readonly precision: bigint,
    private readonly addresses: Addresses,
    private readonly generateOrderSalt: () => string,
    private readonly logger: Logger,
    private readonly publicClient: PublicClient,
    private readonly walletClient?: WalletClient<Transport, Chain, Account>,
    private readonly predictAccount?: Address,
    readonly contracts?: ContractInstances,
  ) {}

  /**
   * Helper function to handle transactions safely.
   *
   * @private
   * @async
   * @param {Function} writeFn - The contract write function to execute.
   * @returns {Promise<TransactionResult>} The result of the transaction.
   *
   * @throws {MissingSignerError} If a `signer` was not provided when instantiating the `OrderBuilder`.
   */
  private async handleTransaction(writeFn: () => Promise<Hex>): Promise<TransactionResult> {
    if (this.contracts === undefined || this.walletClient === undefined) {
      throw new MissingSignerError();
    }

    try {
      const hash = await writeFn();
      const receipt = await this.publicClient.waitForTransactionReceipt({ hash });

      return receipt.status === "success" ? { success: true, receipt } : { success: false, receipt };
    } catch (error) {
      return { success: false, cause: error as Error };
    }
  }

  /**
   * Helper function to encode the calldata for the `execute` function.
   *
   * @private
   * @param {Address} to - The address of the contract to execute the calldata on.
   * @param {Hex} calldata - The calldata to execute.
   * @param {bigint} [value] - The value to send with the calldata. Defaults to 0.
   * @returns {Hex} The encoded calldata.
   */
  private encodeExecutionCalldata(to: Address, calldata: Hex, value: bigint = 0n): Hex {
    return concat([to, pad(toHex(value), { size: 32 }), calldata]);
  }

  /**
   * Helper function to get the exchange identifier based on isNegRisk and isYieldBearing flags.
   *
   * @private
   * @param {boolean} isNegRisk - Whether the exchange is for a neg risk market.
   * @param {boolean} isYieldBearing - Whether the exchange is for a yield-bearing market.
   * @returns {keyof Addresses} The exchange identifier key.
   */
  private getExchangeIdentifier(isNegRisk: boolean, isYieldBearing: boolean): keyof Addresses {
    if (isNegRisk) {
      return isYieldBearing ? "YIELD_BEARING_NEG_RISK_CTF_EXCHANGE" : "NEG_RISK_CTF_EXCHANGE";
    } else {
      return isYieldBearing ? "YIELD_BEARING_CTF_EXCHANGE" : "CTF_EXCHANGE";
    }
  }

  /**
   * Helper function to get the conditional tokens identifier based on isNegRisk and isYieldBearing flags.
   *
   * @private
   * @param {boolean} isNegRisk - Whether the market is a neg risk market.
   * @param {boolean} isYieldBearing - Whether the market is yield-bearing.
   * @returns The conditional tokens identifier key.
   */
  private getCtfIdentifier(isNegRisk: boolean, isYieldBearing: boolean): CtfIdentifier {
    if (isYieldBearing) {
      return isNegRisk ? "YIELD_BEARING_NEG_RISK_CONDITIONAL_TOKENS" : "YIELD_BEARING_CONDITIONAL_TOKENS";
    } else {
      return isNegRisk ? "NEG_RISK_CONDITIONAL_TOKENS" : "CONDITIONAL_TOKENS";
    }
  }

  private getApprovalOps(key: keyof Addresses, type: "ERC1155", ctfIdentifier: CtfIdentifier): Erc1155Approval;
  private getApprovalOps(key: keyof Addresses, type: "ERC20"): Erc20Approval;

  /**
   * Helper function to get the approval operations for the given contract and type.
   *
   * @private
   * @param {keyof Addresses} key - The key of the contract in the `Addresses` object.
   * @param {"ERC1155" | "ERC20"} type - The type of approval to get.
   * @param {CtfIdentifier} [ctfIdentifier] - The conditional tokens contract identifier (only required for ERC1155).
   * @returns {Approval} The approval operations for the given contract and type.
   *
   * @throws {MissingSignerError} If a `signer` was not provided when instantiating the `OrderBuilder`.
   */
  private getApprovalOps(key: keyof Addresses, type: "ERC1155" | "ERC20", ctfIdentifier?: CtfIdentifier): Approval {
    const address = this.addresses[key] as Address;

    if (this.contracts === undefined || this.walletClient === undefined) {
      throw new MissingSignerError();
    }

    const contracts = this.contracts;
    const walletClient = this.walletClient;

    if (this.predictAccount) {
      const kernel = contracts.KERNEL;
      const predictAccountAddress = this.predictAccount;

      switch (type) {
        case "ERC1155": {
          if (ctfIdentifier === undefined) {
            throw new Error("ctfIdentifier is required for ERC1155 approvals");
          }

          const contract = contracts[ctfIdentifier];
          const ctfAddress = this.addresses[ctfIdentifier] as Address;

          return {
            isApprovedForAll: () => contract.read.isApprovedForAll([predictAccountAddress, address]),
            setApprovalForAll: (approved: boolean = true) => {
              const encoded = encodeFunctionData({
                abi: ConditionalTokensAbi,
                functionName: "setApprovalForAll",
                args: [address, approved],
              });
              const calldata = this.encodeExecutionCalldata(ctfAddress, encoded);

              return this.handleTransaction(() => kernel.write.execute([this.executionMode, calldata]));
            },
          };
        }
        case "ERC20": {
          const contract = contracts.USDT;
          const usdtAddress = this.addresses.USDT as Address;

          return {
            allowance: () => contract.read.allowance([predictAccountAddress, address]),
            approve: (amount: bigint = maxUint256) => {
              const encoded = encodeFunctionData({
                abi: ERC20Abi,
                functionName: "approve",
                args: [address, amount],
              });
              const calldata = this.encodeExecutionCalldata(usdtAddress, encoded);

              return this.handleTransaction(() => kernel.write.execute([this.executionMode, calldata]));
            },
          };
        }
      }
    } else {
      switch (type) {
        case "ERC1155": {
          if (ctfIdentifier === undefined) {
            throw new Error("ctfIdentifier is required for ERC1155 approvals");
          }

          const contract = contracts[ctfIdentifier];
          const walletAddress = walletClient.account.address;

          return {
            isApprovedForAll: () => contract.read.isApprovedForAll([walletAddress, address]),
            setApprovalForAll: (approved: boolean = true) =>
              this.handleTransaction(() => contract.write.setApprovalForAll([address, approved])),
          };
        }
        case "ERC20": {
          const contract = contracts.USDT;
          const walletAddress = walletClient.account.address;

          return {
            allowance: () => contract.read.allowance([walletAddress, address]),
            approve: (amount: bigint = maxUint256) =>
              this.handleTransaction(() => contract.write.approve([address, amount])),
          };
        }
      }
    }
  }

  /**
   * Processes the order book to help derive the average price and last price to be used for a MARKET strategy order.
   *
   * @private
   * @param {DepthLevel[]} depths - Array of price levels and their quantities, sorted by price in ascending order.
   * @param {bigint} quantityWei - The total quantity of shares being bought or sold in wei.
   * @returns {ProcessedBookAmounts} An object containing the total quantity, total cost, and last price.
   */
  private processBook(depths: DepthLevel[], quantityWei: bigint): ProcessedBookAmounts {
    const reduceInit = { quantityWei: 0n, priceWei: 0n, lastPriceWei: 0n };

    return depths.reduce((acc, [price, qty]) => {
      const remainingQtyWei = quantityWei - acc.quantityWei;
      const priceWei = parseEther(price.toString());
      const qtyWei = parseEther(qty.toString());

      if (remainingQtyWei <= 0n) {
        return acc;
      }

      return remainingQtyWei < qtyWei
        ? {
            quantityWei: acc.quantityWei + remainingQtyWei,
            priceWei: acc.priceWei + (priceWei * remainingQtyWei) / this.precision,
            lastPriceWei: priceWei,
          }
        : {
            quantityWei: acc.quantityWei + qtyWei,
            priceWei: acc.priceWei + (priceWei * qtyWei) / this.precision,
            lastPriceWei: priceWei,
          };
    }, reduceInit);
  }

  private getMarketOrderAmountsByQuantity(data: MarketHelperInput, book: Optional<Book, "marketId">): OrderAmounts {
    const { asks, bids } = book;

    const qty = retainSignificantDigits(data.quantityWei, 5);

    if (qty !== data.quantityWei) {
      this.logger.debug("[DEBUG]: getMarketOrderAmountsByQuantity truncated quantityWei to 5 significant digits");
    }

    if (qty < BigInt(1e16)) {
      throw new InvalidQuantityError();
    }

    switch (data.side) {
      case Side.BUY: {
        const { priceWei, quantityWei, lastPriceWei } = this.processBook(asks, qty);
        return {
          lastPrice: lastPriceWei,
          pricePerShare: quantityWei > 0n ? (priceWei * this.precision) / quantityWei : 0n,
          makerAmount: (lastPriceWei * quantityWei) / this.precision,
          takerAmount: quantityWei,
        };
      }
      case Side.SELL: {
        const { priceWei, quantityWei, lastPriceWei } = this.processBook(bids, qty);
        return {
          lastPrice: lastPriceWei,
          pricePerShare: quantityWei > 0n ? (priceWei * this.precision) / quantityWei : 0n,
          makerAmount: quantityWei,
          takerAmount: (lastPriceWei * quantityWei) / this.precision,
        };
      }
    }
  }

  private getMarketOrderAmountsByValue(data: MarketHelperValueInput, book: Optional<Book, "marketId">): OrderAmounts {
    const { asks } = book;

    if (data.valueWei < BigInt(1e18)) {
      throw new InvalidQuantityError();
    }

    const currencyAmountWei = data.valueWei;
    const { numberOfShares } = asks.reduce(
      (acc, [_price, _qty]) => {
        const priceWei = parseEther(_price.toString());
        const qtyWei = parseEther(_qty.toString());

        const remainingSpend = currencyAmountWei - acc.totalPrice;

        if (remainingSpend <= 0n) {
          return acc;
        }

        const tierTotalPrice = (priceWei * qtyWei) / this.precision;

        // check if the market buy can consume this entire price tier
        // and consume it all if so.
        if (tierTotalPrice <= remainingSpend) {
          acc.numberOfShares += qtyWei;
          acc.totalPrice += (priceWei * qtyWei) / this.precision;

          return acc;
        }

        // consume as much as we can
        const fractionalShareAmount = priceWei > 0n ? (remainingSpend * this.precision) / priceWei : 0n;

        acc.numberOfShares += fractionalShareAmount;
        acc.totalPrice += (priceWei * fractionalShareAmount) / this.precision;

        return acc;
      },
      {
        numberOfShares: 0n,
        totalPrice: 0n,
      },
    );

    const roundedShares = retainSignificantDigits(numberOfShares, 5);
    const amounts = this.getMarketOrderAmountsByQuantity({ side: data.side, quantityWei: roundedShares }, book);
    const { lastPrice, pricePerShare } = amounts;

    return {
      pricePerShare,
      makerAmount: (lastPrice * roundedShares) / this.precision, // max user can spend (signed against highest asl)
      takerAmount: roundedShares, // min shares they should get for their spend
      lastPrice,
    };
  }

  /**
   * Fetches the USDT balance of the connected account or a specific address.
   *
   * @param {"USDT"} [token="USDT"] - The token to fetch the balance for.
   * @param {Address | undefined} address - The address to fetch the balance for.
   * @returns {Promise<bigint>} The USDT balance for the signer or address.
   */
  async balanceOf(token: "USDT" = "USDT", address?: Address): Promise<bigint> {
    if (!this.contracts || !this.walletClient) {
      throw new MissingSignerError();
    }

    const contract = this.contracts[token];
    const signer = this.predictAccount ?? this.walletClient.account.address;

    return contract.read.balanceOf([address ?? signer]);
  }

  /**
   * Redeems positions for a given condition ID and index set.
   *
   * @param {RedeemPositionsOptions} options - The options for redeeming positions.
   * @param {Hex} options.conditionId - The condition ID to redeem positions for.
   * @param {1 | 2} options.indexSet - The index set to redeem positions for.
   * @param {bigint} [options.amount] - The amount of tokens to redeem. Required for NegRisk markets.
   * @param {boolean} options.isNegRisk - Whether this is a NegRisk market.
   * @param {boolean} options.isYieldBearing - Whether this is a yield-bearing market.
   * @returns {Promise<TransactionResult>} A promise that resolves to a `TransactionResult` object.
   *
   * @throws {MissingSignerError} If a signer was not provided when instantiating the OrderBuilder.
   * @throws {Error} If amount is not provided for NegRisk markets.
   */
  async redeemPositions(options: RedeemPositionsOptions): Promise<TransactionResult> {
    const { conditionId, indexSet, amount, isNegRisk, isYieldBearing } = options;

    if (!this.contracts || !this.walletClient) {
      throw new MissingSignerError();
    }

    const contracts = this.contracts;

    if (isNegRisk) {
      if (amount === undefined) {
        throw new Error("amount is required for NegRisk markets");
      }

      const identifier = isYieldBearing ? "YIELD_BEARING_NEG_RISK_ADAPTER" : "NEG_RISK_ADAPTER";
      const contract = contracts[identifier];
      const amounts: readonly [bigint, bigint] = indexSet === 1 ? [amount, 0n] : [0n, amount];

      if (this.predictAccount) {
        const kernel = contracts.KERNEL;
        const encoded = encodeFunctionData({
          abi: NegRiskAdapterAbi,
          functionName: "redeemPositions",
          args: [conditionId, amounts],
        });
        const calldata = this.encodeExecutionCalldata(this.addresses[identifier] as Address, encoded);

        return this.handleTransaction(() => kernel.write.execute([this.executionMode, calldata]));
      } else {
        return this.handleTransaction(() => contract.write.redeemPositions([conditionId, amounts]));
      }
    } else {
      const identifier = isYieldBearing ? "YIELD_BEARING_CONDITIONAL_TOKENS" : "CONDITIONAL_TOKENS";
      const contract = contracts[identifier];
      const amounts = [BigInt(indexSet)];

      if (this.predictAccount) {
        const kernel = contracts.KERNEL;
        const encoded = encodeFunctionData({
          abi: ConditionalTokensAbi,
          functionName: "redeemPositions",
          args: [this.addresses.USDT as Address, zeroHash, conditionId, amounts],
        });
        const calldata = this.encodeExecutionCalldata(this.addresses[identifier] as Address, encoded);

        return this.handleTransaction(() => kernel.write.execute([this.executionMode, calldata]));
      } else {
        return this.handleTransaction(() =>
          contract.write.redeemPositions([this.addresses.USDT as Address, zeroHash, conditionId, amounts]),
        );
      }
    }
  }

  /**
   * Merges positions for a given condition ID.
   *
   * This combines both outcome tokens back into the collateral token (USDT).
   * Both outcome positions must have equal amounts to merge.
   *
   * @param {MergePositionsOptions} options - The options for merging positions.
   * @param {Hex} options.conditionId - The condition ID to merge positions for.
   * @param {bigint} options.amount - The amount of each outcome token to merge.
   * @param {boolean} options.isNegRisk - Whether this is a NegRisk market.
   * @param {boolean} options.isYieldBearing - Whether this is a yield-bearing market.
   * @returns {Promise<TransactionResult>} A promise that resolves to a `TransactionResult` object.
   *
   * @throws {MissingSignerError} If a signer was not provided when instantiating the OrderBuilder.
   */
  async mergePositions(options: MergePositionsOptions): Promise<TransactionResult> {
    const { conditionId, amount, isNegRisk, isYieldBearing } = options;

    if (!this.contracts || !this.walletClient) {
      throw new MissingSignerError();
    }

    const contracts = this.contracts;

    if (isNegRisk) {
      const identifier = isYieldBearing ? "YIELD_BEARING_NEG_RISK_ADAPTER" : "NEG_RISK_ADAPTER";
      const contract = contracts[identifier];

      if (this.predictAccount) {
        const kernel = contracts.KERNEL;
        const encoded = encodeFunctionData({
          abi: NegRiskAdapterAbi,
          functionName: "mergePositions",
          args: [conditionId, amount],
        });
        const calldata = this.encodeExecutionCalldata(this.addresses[identifier] as Address, encoded);

        return this.handleTransaction(() => kernel.write.execute([this.executionMode, calldata]));
      } else {
        return this.handleTransaction(() => contract.write.mergePositions([conditionId, amount]));
      }
    } else {
      const identifier = isYieldBearing ? "YIELD_BEARING_CONDITIONAL_TOKENS" : "CONDITIONAL_TOKENS";
      const contract = contracts[identifier];
      const partition: readonly [bigint, bigint] = [1n, 2n];

      if (this.predictAccount) {
        const kernel = contracts.KERNEL;
        const encoded = encodeFunctionData({
          abi: ConditionalTokensAbi,
          functionName: "mergePositions",
          args: [this.addresses.USDT as Address, zeroHash, conditionId, partition, amount],
        });
        const calldata = this.encodeExecutionCalldata(this.addresses[identifier] as Address, encoded);

        return this.handleTransaction(() => kernel.write.execute([this.executionMode, calldata]));
      } else {
        return this.handleTransaction(() =>
          contract.write.mergePositions([this.addresses.USDT as Address, zeroHash, conditionId, partition, amount]),
        );
      }
    }
  }

  /**
   * Helper function to sign a message for a Predict account.
   *
   * @private
   * @async
   * @param {string | { raw: Hex }} message - The message to sign.
   * @returns {Promise<Hex>} The signed message.
   *
   * @throws {MissingSignerError} If a `signer` or `predictAccount` was not provided when instantiating the `OrderBuilder`.
   */
  async signPredictAccountMessage(message: string | { raw: Hex }): Promise<Hex> {
    if (!this.walletClient || !this.predictAccount) {
      throw new MissingSignerError();
    }

    const validatorAddress = this.addresses.ECDSA_VALIDATOR as Address;
    const kernelDomain = KernelDomainByChainId[this.chainId];

    const messageHash = typeof message === "string" ? hashMessage(message) : message.raw;
    const digest = eip712WrapHash(messageHash, { ...kernelDomain, verifyingContract: this.predictAccount });

    const signedMessage = await this.walletClient.signMessage({
      message: { raw: digest },
    });

    return concat([concat(["0x01", validatorAddress]), signedMessage]);
  }

  /**
   * Helper function to calculate the amounts for a LIMIT strategy order.
   *
   * @param {LimitHelperInput} data - The data required to calculate the amounts.
   * @returns {OrderAmounts} An object containing the price per share (as per input), maker amount, and taker amount.
   *
   * @throws {InvalidQuantityError} quantityWei must be greater than 1e18.
   */
  getLimitOrderAmounts(data: LimitHelperInput): OrderAmounts {
    if (data.quantityWei < BigInt(1e16)) {
      throw new InvalidQuantityError();
    }

    // Truncate to 3 significant digits for price, and 5 for quantity
    // This helps avoid precision loss when calculating the amounts.
    const price = retainSignificantDigits(data.pricePerShareWei, 3);
    const qty = retainSignificantDigits(data.quantityWei, 5);

    if (price !== data.pricePerShareWei) {
      this.logger.debug("[DEBUG]: getLimitOrderAmounts truncated pricePerShareWei to 3 significant digits");
    }

    if (qty !== data.quantityWei) {
      this.logger.debug("[DEBUG]: getLimitOrderAmounts truncated quantityWei to 5 significant digits");
    }

    switch (data.side) {
      case Side.BUY: {
        return {
          pricePerShare: price,
          makerAmount: (price * qty) / this.precision,
          takerAmount: qty,
          lastPrice: price,
        };
      }
      case Side.SELL: {
        return {
          pricePerShare: price,
          makerAmount: qty,
          takerAmount: (price * qty) / this.precision,
          lastPrice: price,
        };
      }
    }
  }

  /**
   * Helper function to calculate the amounts for a MARKET strategy order.
   * @remarks The order book should be retrieved from the `GET /markets/{marketId}/orderbook` endpoint.
   *
   * @param {MarketHelperInput | MarketHelperValueInput} data - The data required to calculate the amounts. Quantity represents value for
   *                                   a market buy, and share quantity for a market sell.
   * @param {Book} book - The order book to use for the calculation. The depth levels sorted by price in ascending order.
   * @returns {OrderAmounts} An object containing the average price per share, maker amount, and taker amount.
   *
   * @throws {InvalidQuantityError} quantityWei must be greater than 1e16.
   */
  getMarketOrderAmounts(
    data: MarketHelperInput | MarketHelperValueInput,
    book: Optional<Book, "marketId">,
  ): OrderAmounts {
    if (data.side === Side.BUY && "valueWei" in data) {
      return this.getMarketOrderAmountsByValue(data, book);
    }

    return this.getMarketOrderAmountsByQuantity(data, book);
  }

  /**
   * Builds an order based on the provided strategy and order data.
   *
   * @remarks The current `feeRateBps` should be fetched via the `GET /markets` endpoint.
   * @remarks The expiration for market orders is ignored.
   *
   * @param {OrderStrategy} strategy - The order strategy (e.g., 'MARKET' or 'LIMIT').
   * @param {BuildOrderInput} data - The data required to build the order; some fields are optional.
   * @returns {Order} The constructed order object.
   *
   * @throws {InvalidExpirationError} If the expiration is not in the future.
   */
  buildOrder(strategy: OrderStrategy, data: BuildOrderInput): Order {
    // The fallback date is an arbitrary date to represents an order without an expiration, any date can be used.
    const expiresAt = data.expiresAt ?? new Date("2100-01-01T00:00:00Z");

    const limitExpiration = Math.floor(expiresAt.getTime() / 1000);
    const marketExpiration = Math.floor(Date.now() / 1000 + FIVE_MINUTES_SECONDS);

    if (this.predictAccount && (data?.maker || data?.signer)) {
      this.logger.warn("[WARN]: When using a Predict account the maker and signer are ignored.");
    }

    if (strategy === "MARKET" && data.expiresAt) {
      this.logger.warn("[WARN]: expiresAt for market orders is ignored.");
    }

    if (strategy !== "MARKET" && expiresAt && expiresAt.getTime() <= Date.now()) {
      throw new InvalidExpirationError();
    }

    const signer = data?.signer ?? this.walletClient?.account?.address ?? zeroAddress;
    if (data?.maker && signer !== data.maker) {
      throw new MakerSignerMismatchError();
    }

    return {
      salt: String(data.salt ?? this.generateOrderSalt()),
      maker: this.predictAccount ?? data?.maker ?? signer,
      signer: this.predictAccount ?? signer,
      taker: data.taker ?? zeroAddress,
      tokenId: String(data.tokenId),
      makerAmount: String(data.makerAmount),
      takerAmount: String(data.takerAmount),
      expiration: String(strategy === "MARKET" ? marketExpiration : limitExpiration),
      nonce: String(data.nonce ?? 0n),
      feeRateBps: String(data.feeRateBps),
      side: data.side,
      signatureType: data.signatureType ?? SignatureType.EOA,
    };
  }

  /**
   * Builds the typed data for an order.
   *
   * @remarks The param `isNegRisk` can be found via the `GET /markets` or `GET /categories` endpoints.
   *
   * @param {Order} order - The order to build the typed data for.
   * @param {boolean} options.isNegRisk - Whether the order is for a neg risk market (winner takes all).
   * @param {boolean} options.isYieldBearing - Whether the order is for a market that has yield enabled.
   * @returns {EIP712TypedData} The typed data for the order.
   */
  buildTypedData(order: Order, options: { isNegRisk: boolean; isYieldBearing: boolean }): EIP712TypedData {
    const identifier = this.getExchangeIdentifier(options.isNegRisk, options.isYieldBearing);
    const verifyingContract = this.addresses[identifier];

    return {
      primaryType: "Order",
      types: {
        EIP712Domain: EIP712_DOMAIN,
        Order: ORDER_STRUCTURE,
      },
      domain: {
        name: PROTOCOL_NAME,
        version: PROTOCOL_VERSION,
        chainId: this.chainId,
        verifyingContract,
      },
      message: {
        ...order,
      } satisfies Order,
    };
  }

  /**
   * Signs an order using the EIP-712 typed data standard.
   * @remarks The param `isNegRisk` can be found via the `GET /markets` endpoint.
   *
   * @async
   * @param {EIP712TypedData} typedData - The typed data to sign.
   * @returns {Promise<SignedOrder>} The signed order.
   *
   * @throws {MissingSignerError} If a `signer` was not provided when instantiating the `OrderBuilder`.
   * @throws {FailedOrderSignError} If viem's `signTypedData` failed. See `cause` for more details.
   */
  async signTypedDataOrder(typedData: EIP712TypedData): Promise<SignedOrder> {
    if (!this.walletClient) {
      throw new MissingSignerError();
    }

    const order = typedData.message as unknown as Order;
    const { EIP712Domain: _, ...typedDataTypes } = typedData.types;

    try {
      if (this.predictAccount) {
        const hash = this.buildTypedDataHash(typedData);
        const signature = await this.signPredictAccountMessage({ raw: hash });

        return { ...order, signature };
      } else {
        const signature = await this.walletClient.signTypedData({
          domain: {
            name: typedData.domain.name as string,
            version: typedData.domain.version as string,
            chainId: BigInt(typedData.domain.chainId as number),
            verifyingContract: typedData.domain.verifyingContract as Address,
          },
          types: typedDataTypes as Record<string, readonly { name: string; type: string }[]>,
          primaryType: "Order",
          message: {
            salt: BigInt(order.salt),
            maker: order.maker as Address,
            signer: order.signer as Address,
            taker: order.taker as Address,
            tokenId: BigInt(order.tokenId),
            makerAmount: BigInt(order.makerAmount),
            takerAmount: BigInt(order.takerAmount),
            expiration: BigInt(order.expiration),
            nonce: BigInt(order.nonce),
            feeRateBps: BigInt(order.feeRateBps),
            side: order.side,
            signatureType: order.signatureType,
          },
        });

        return { ...order, signature };
      }
    } catch (error) {
      throw new FailedOrderSignError(error as Error);
    }
  }

  /**
   * Builds the typed data hash.
   *
   * @param {EIP712TypedData} typedData - The typed data to hash.
   * @returns {Hex} The hash of the typed data.
   *
   * @throws {FailedTypedDataEncoderError} If viem's `hashTypedData` failed. See `cause` for more details.
   */
  buildTypedDataHash(typedData: EIP712TypedData): Hex {
    const { EIP712Domain: _, ...typedDataTypes } = typedData.types;
    const order = typedData.message as unknown as Order;

    try {
      return hashTypedData({
        domain: {
          name: typedData.domain.name as string,
          version: typedData.domain.version as string,
          chainId: BigInt(typedData.domain.chainId as number),
          verifyingContract: typedData.domain.verifyingContract as Address,
        },
        types: typedDataTypes as Record<string, readonly { name: string; type: string }[]>,
        primaryType: "Order",
        message: {
          salt: BigInt(order.salt),
          maker: order.maker as Address,
          signer: order.signer as Address,
          taker: order.taker as Address,
          tokenId: BigInt(order.tokenId),
          makerAmount: BigInt(order.makerAmount),
          takerAmount: BigInt(order.takerAmount),
          expiration: BigInt(order.expiration),
          nonce: BigInt(order.nonce),
          feeRateBps: BigInt(order.feeRateBps),
          side: order.side,
          signatureType: order.signatureType,
        },
      });
    } catch (error) {
      throw new FailedTypedDataEncoderError(error as Error);
    }
  }

  /**
   * Check and manage the approval for the CTF Exchange to transfer the Conditional Tokens.
   *
   * @param {boolean} isNegRisk - Whether to set approval for the Neg Risk CTF Exchange.
   * @param {boolean} isYieldBearing - Whether to set approval for the yield-bearing exchange.
   * @param {boolean} [approved=true] - Whether to approve the CTF Exchange to transfer the Conditional Tokens.
   * @returns {Promise<TransactionResult>} The result of the approval transaction.
   *
   * @throws {MissingSignerError} If a `signer` was not provided when instantiating the `OrderBuilder`.
   */
  async setCtfExchangeApproval(
    isNegRisk: boolean,
    isYieldBearing: boolean,
    approved: boolean = true,
  ): Promise<TransactionResult> {
    const identifier = this.getExchangeIdentifier(isNegRisk, isYieldBearing);
    const ctfIdentifier = this.getCtfIdentifier(isNegRisk, isYieldBearing);
    const { isApprovedForAll, setApprovalForAll } = this.getApprovalOps(identifier, "ERC1155", ctfIdentifier);

    const isApproved = await isApprovedForAll();

    if (isApproved !== approved) {
      return setApprovalForAll(approved);
    }

    return { success: true };
  }

  /**
   * Check and manage the approval for the Neg Risk Adapter to transfer the Conditional Tokens.
   *
   * @param {boolean} isYieldBearing - Whether to set approval for the yield-bearing neg risk adapter.
   * @param {boolean} [approved=true] - Whether to approve the Neg Risk Adapter to transfer the Conditional Tokens.
   * @returns {Promise<TransactionResult>} The result of the approval transaction.
   *
   * @throws {MissingSignerError} If a `signer` was not provided when instantiating the `OrderBuilder`.
   */
  async setNegRiskAdapterApproval(isYieldBearing: boolean, approved: boolean = true): Promise<TransactionResult> {
    const identifier = isYieldBearing ? "YIELD_BEARING_NEG_RISK_ADAPTER" : "NEG_RISK_ADAPTER";
    const ctfIdentifier = this.getCtfIdentifier(true, isYieldBearing);
    const { isApprovedForAll, setApprovalForAll } = this.getApprovalOps(identifier, "ERC1155", ctfIdentifier);

    const isApproved = await isApprovedForAll();

    if (isApproved !== approved) {
      return setApprovalForAll(approved);
    }

    return { success: true };
  }

  /**
   * Check and manage the approval for the CTF Exchange to transfer the USDT collateral.
   *
   * @param {boolean} isNegRisk - Whether to set approval for the Neg Risk CTF Exchange.
   * @param {boolean} isYieldBearing - Whether to set approval for the yield-bearing exchange.
   * @param {bigint} [minAmount=maxInt256] - The minimum amount of USDT tokens to approve for.
   * @param {bigint} [maxAmount=maxUint256] - The maximum amount of USDT tokens to approve for.
   * @returns {Promise<TransactionResult>} The result of the approval transaction.
   *
   * @throws {MissingSignerError} If a `signer` was not provided when instantiating the `OrderBuilder`.
   */
  async setCtfExchangeAllowance(
    isNegRisk: boolean,
    isYieldBearing: boolean,
    minAmount: bigint = maxInt256,
    maxAmount: bigint = maxUint256,
  ): Promise<TransactionResult> {
    const identifier = this.getExchangeIdentifier(isNegRisk, isYieldBearing);
    const { allowance, approve } = this.getApprovalOps(identifier, "ERC20");

    const currentAllowance = await allowance();

    if (currentAllowance < minAmount) {
      return approve(maxAmount);
    }

    return { success: true };
  }

  /**
   * Sets all necessary approvals for trading on the Predict protocol.
   *
   * @returns {Promise<SetApprovalsResult>} An object containing:
   *   - success: A boolean indicating if all approvals were successful.
   *   - transactions: An array of TransactionResult objects for each approval operation.
   *
   * @throws {MissingSignerError} If a signer was not provided when instantiating the OrderBuilder.
   */

  async setApprovals(): Promise<SetApprovalsResult> {
    const results: TransactionResult[] = [];
    const approvals = [
      this.setCtfExchangeApproval.bind(this, false, false),
      this.setCtfExchangeApproval.bind(this, true, false),
      this.setNegRiskAdapterApproval.bind(this, false),
      this.setCtfExchangeAllowance.bind(this, false, false),
      this.setCtfExchangeAllowance.bind(this, true, false),

      this.setCtfExchangeApproval.bind(this, false, true),
      this.setCtfExchangeApproval.bind(this, true, true),
      this.setNegRiskAdapterApproval.bind(this, true),
      this.setCtfExchangeAllowance.bind(this, false, true),
      this.setCtfExchangeAllowance.bind(this, true, true),
    ];

    for (const approval of approvals) {
      const result = await approval();
      results.push(result);
    }

    const success = results.every((r) => r.success);

    return { success, transactions: results };
  }

  /**
   * Validates the token IDs against the CTF Exchange or Neg Risk CTF Exchange based on the `isNegRisk` flag.
   *
   * @async
   * @param {bigint[]} tokenIds - The token IDs to validate.
   * @param {boolean} isNegRisk - Whether the order is for a multi-outcome market.
   * @param {boolean} isYieldBearing - Whether the order is for a market that has yield enabled.
   * @returns {Promise<boolean>} Whether the token IDs are valid.
   *
   * @throws {MissingSignerError} If a `signer` was not provided when instantiating the `OrderBuilder`.
   */
  async validateTokenIds(tokenIds: bigint[], isNegRisk: boolean, isYieldBearing: boolean): Promise<boolean> {
    if (!this.contracts) {
      throw new MissingSignerError();
    }

    const identifier = this.getExchangeIdentifier(isNegRisk, isYieldBearing);
    const contract = this.contracts[identifier] as CTFExchangeContract | NegRiskCtfExchangeContract;

    const validations = tokenIds.map((tokenId) => contract.read.validateTokenId([tokenId]));

    const results = await Promise.allSettled(validations);
    return results.every((result) => result.status === "fulfilled");
  }

  /**
   * Cancels orders for the CTF Exchange or Neg Risk CTF Exchange.
   *
   * @async
   * @param {Order[]} orders - The orders to cancel.
   * @param {CancelOrdersOptions} options - The options for the cancellation.
   * @returns {Promise<TransactionResult>} The result of the cancellation.
   *
   * @throws {MissingSignerError} If a `signer` was not provided when instantiating the `OrderBuilder`.
   * @throws {InvalidNegRiskConfig} If the token IDs are invalid for the selected CTF Exchange.
   */
  async cancelOrders(orders: Order[], options: CancelOrdersOptions): Promise<TransactionResult> {
    if (orders.length === 0) {
      return { success: true };
    }

    if (!this.contracts || !this.walletClient) {
      throw new MissingSignerError();
    }

    const contracts = this.contracts;

    if (options?.withValidation ?? true) {
      const tokenIds = orders.map((order) => BigInt(order.tokenId));
      const isValid = await this.validateTokenIds(tokenIds, options.isNegRisk, options.isYieldBearing);

      if (!isValid) {
        throw new InvalidNegRiskConfig();
      }
    }

    const identifier = this.getExchangeIdentifier(options.isNegRisk, options.isYieldBearing);
    const contract = contracts[identifier] as CTFExchangeContract | NegRiskCtfExchangeContract;
    const address = this.addresses[identifier] as Address;

    // Convert orders to the format expected by the contract
    const orderStructs = orders.map((order) => ({
      salt: BigInt(order.salt),
      maker: order.maker as Address,
      signer: order.signer as Address,
      taker: order.taker as Address,
      tokenId: BigInt(order.tokenId),
      makerAmount: BigInt(order.makerAmount),
      takerAmount: BigInt(order.takerAmount),
      expiration: BigInt(order.expiration),
      nonce: BigInt(order.nonce),
      feeRateBps: BigInt(order.feeRateBps),
      side: order.side,
      signatureType: order.signatureType,
    }));

    if (this.predictAccount) {
      const kernel = contracts.KERNEL;
      const encoded = encodeFunctionData({
        abi: CTFExchangeAbi,
        functionName: "cancelOrders",
        args: [orderStructs],
      });
      const calldata = this.encodeExecutionCalldata(address, encoded);

      return this.handleTransaction(() => kernel.write.execute([this.executionMode, calldata]));
    } else {
      return this.handleTransaction(() => contract.write.cancelOrders([orderStructs]));
    }
  }
}
