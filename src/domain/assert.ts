/** Exhaustiveness helper for switches over the `as const` unions in src/domain. */
export function assertNever(value: never, message = 'Unexpected value'): never {
  throw new Error(`${message}: ${JSON.stringify(value)}`);
}
