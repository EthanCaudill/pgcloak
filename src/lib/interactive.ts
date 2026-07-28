import { createInterface } from "node:readline";
import type { TransformerName } from "./types.js";

export interface LineReader {
  next(): Promise<string | undefined>;
  close(): void;
}

/**
 * Wraps stdin as an async line source for interactive prompts.
 *
 * Deliberately NOT built on `readline/promises`'s `Interface.question()` --
 * on this stack (Windows, Node 22), a second sequential `question()` call
 * hangs forever when stdin is anything other than a live TTY (piped input,
 * redirected from a file), which is exactly how this had to be tested.
 * Manually pulling from the plain `readline` module's async iterator
 * (`rl[Symbol.asyncIterator]()`) doesn't have that problem and works
 * identically for both TTY and non-TTY stdin.
 */
export function createLineReader(): LineReader {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  const lines = rl[Symbol.asyncIterator]();
  return {
    async next() {
      const { value, done } = await lines.next();
      return done ? undefined : value;
    },
    close: () => rl.close(),
  };
}

export type FindingDecision =
  | { action: "accept" }
  | { action: "change"; transformer: TransformerName }
  | { action: "skip" };

/**
 * Applies a parallel array of user decisions (one per finding, same order)
 * to a list of findings, producing the subset that should actually go into
 * the config -- skipped findings are dropped, changed ones get the user's
 * transformer and an updated reason, accepted ones pass through unchanged.
 *
 * A missing decision (shorter `decisions` than `items`) is treated as skip
 * rather than silently defaulting to accept -- nothing goes into the config
 * without an explicit decision.
 *
 * Pure and I/O-free so the actual prompt loop (readline, `commands/init.ts`)
 * can be tested by just checking it produces the right decisions, without
 * needing to drive a real terminal.
 */
export function applyFindingDecisions<T extends { suggestedTransformer: TransformerName; reason: string }>(
  items: T[],
  decisions: FindingDecision[]
): T[] {
  const result: T[] = [];
  items.forEach((item, i) => {
    const decision = decisions[i];
    if (!decision || decision.action === "skip") return;
    if (decision.action === "accept") {
      result.push(item);
      return;
    }
    result.push({
      ...item,
      suggestedTransformer: decision.transformer,
      reason: "manually selected during interactive init",
    });
  });
  return result;
}
