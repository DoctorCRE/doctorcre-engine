const places = 30;
const scale = 10n ** BigInt(places);

function roundedQuotient(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  const magnitude = remainder < 0n ? -remainder : remainder;
  const divisor = denominator < 0n ? -denominator : denominator;
  if (magnitude * 2n < divisor) return quotient;
  return quotient + (numerator < 0n === denominator < 0n ? 1n : -1n);
}

export function decimal(value: number): bigint {
  const text = String(value);
  const [coefficient = text, exponent = "0"] = text.split("e");
  const point = coefficient.indexOf(".");
  const fractionalPlaces = point < 0 ? 0 : coefficient.length - point - 1;
  const digits = BigInt(coefficient.replace(".", ""));
  const shift = places + Number(exponent) - fractionalPlaces;
  return shift >= 0 ? digits * 10n ** BigInt(shift) : roundedQuotient(digits, 10n ** BigInt(-shift));
}

export function multiply(left: bigint, right: bigint): bigint {
  return roundedQuotient(left * right, scale);
}

export function divide(dividend: bigint, divisor: bigint): bigint {
  return roundedQuotient(dividend * scale, divisor);
}

export function toNumber(value: bigint, digits = places): number {
  const factor = 10n ** BigInt(places - digits);
  return Number(`${roundedQuotient(value, factor)}e-${digits}`);
}
