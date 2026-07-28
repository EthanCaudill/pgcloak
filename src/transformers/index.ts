import { createHmac } from "node:crypto";
import { Faker, en } from "@faker-js/faker";
import type { TransformerName } from "../lib/types.js";

/**
 * Turns (secret, original value) into a deterministic 32-bit seed.
 *
 * This is the piece that makes masking safe to actually use: the same input
 * always produces the same fake output, everywhere it appears. Without it,
 * alice@example.com in `users.email` and `orders.customer_email` would come
 * out as two different fake addresses and every join across those tables
 * would silently break in the masked copy.
 *
 * It also gives unique columns free uniqueness -- distinct inputs hash to
 * distinct seeds, so a column with a unique index keeps behaving like one.
 * (As with any hash-based approach, a collision is possible in principle;
 * for masking dev/test data the odds are acceptable. Greenmask, the leading
 * open-source engine in this space, has the same caveat for the same reason.)
 */
function seedFrom(secret: string, value: string): number {
  const digest = createHmac("sha256", secret).update(value).digest();
  return digest.readUInt32BE(0);
}

// A dedicated Faker instance (not the shared default export) so seeding here
// never races with anything else touching faker's global RNG state.
const faker = new Faker({ locale: [en] });

function withSeed<T>(secret: string, value: string, fn: () => T): T {
  faker.seed(seedFrom(secret, value));
  return fn();
}

const PRESERVE_FORMAT_SEED_SALT = "preserve_format";

function preserveFormat(secret: string, value: string): string {
  return withSeed(secret, PRESERVE_FORMAT_SEED_SALT + value, () => {
    let result = "";
    for (const ch of value) {
      if (/[A-Z]/.test(ch)) {
        result += String.fromCharCode(65 + Math.floor(faker.number.float() * 26));
      } else if (/[a-z]/.test(ch)) {
        result += String.fromCharCode(97 + Math.floor(faker.number.float() * 26));
      } else if (/[0-9]/.test(ch)) {
        result += String(faker.number.int({ min: 0, max: 9 }));
      } else {
        result += ch;
      }
    }
    return result;
  });
}

const PARTIAL_MASK_VISIBLE_CHARS = 4;
const PARTIAL_MASK_CHAR = "*";

/**
 * Masks every character except the last 4, preserving length -- the
 * "•••• 1234" convention used everywhere from bank statements to support
 * tickets, for cases where a full fake replacement or a full redaction
 * isn't what's wanted (e.g. support needs to confirm "is this the right
 * card" without seeing the whole number).
 *
 * Deterministic by construction: it's a pure function of the real value,
 * not seeded fake data, so it needs no secret at all -- the same input
 * always reveals the same last 4 characters. Values at or under the
 * visible-character count are masked in full rather than left completely
 * exposed, since revealing "all of a 3-character value" defeats the point.
 */
function partialMask(value: string): string {
  if (value.length <= PARTIAL_MASK_VISIBLE_CHARS) {
    return PARTIAL_MASK_CHAR.repeat(value.length);
  }
  const masked = PARTIAL_MASK_CHAR.repeat(value.length - PARTIAL_MASK_VISIBLE_CHARS);
  const visible = value.slice(-PARTIAL_MASK_VISIBLE_CHARS);
  return masked + visible;
}

export function transformValue(
  transformer: TransformerName,
  value: unknown,
  secret: string
): unknown {
  if (value === null || value === undefined) return value;
  const original = String(value);

  switch (transformer) {
    case "fake_email":
      return withSeed(secret, original, () => faker.internet.email().toLowerCase());
    case "fake_full_name":
      return withSeed(secret, original, () => faker.person.fullName());
    case "fake_first_name":
      return withSeed(secret, original, () => faker.person.firstName());
    case "fake_last_name":
      return withSeed(secret, original, () => faker.person.lastName());
    case "fake_phone":
      // A fixed short format (12 chars) rather than faker's locale-default
      // phone format -- that default can include extensions/country codes
      // long enough to overflow a real schema's varchar(20)-ish column.
      return withSeed(secret, original, () => {
        const digits = faker.string.numeric(10);
        return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
      });
    case "fake_address":
      return withSeed(secret, original, () => faker.location.streetAddress());
    case "fake_ip":
      return withSeed(secret, original, () => faker.internet.ipv4());
    case "redact":
      return "[REDACTED]";
    case "null_out":
      return null;
    case "preserve_format":
      return preserveFormat(secret, original);
    case "partial_mask":
      return partialMask(original);
    case "none":
      return value;
    default: {
      const exhaustiveCheck: never = transformer;
      throw new Error(`Unknown transformer: ${exhaustiveCheck}`);
    }
  }
}
