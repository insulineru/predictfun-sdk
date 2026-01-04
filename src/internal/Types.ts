import type { Hash, TransactionReceipt } from "viem";

/**
 * Type utils
 */
export type Pretty<T> = {
  [K in keyof T]: T[K];
} extends infer U
  ? U
  : never;

export type Optional<T, K extends keyof T> = Pretty<Pick<Partial<T>, K> & Omit<T, K>>;

export type NonEmptyArray<T> = [T, ...T[]];

/**
 * Transaction result type for write operations.
 */
export interface TransactionResult {
  hash: Hash;
  receipt: TransactionReceipt;
}
