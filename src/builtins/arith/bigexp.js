// Large exponents for L038-arith: values like 1e999999999, whose exact integer text no
// result may hold (a result over 64KiB is refused whole), must still parse, add, compare
// and divide in bounded time -- forming 10^999999999 as a bigint never finishes. A "top"
// here is {mant, exp2, sticky}: the value is at least mant * 2^exp2 and, when sticky,
// a little more (relative error under 2^-150, from truncating products to 160 bits).
// Rounding such a value to 64 mantissa bits is exact: an exact tie at 64 bits would need
// the value to be an odd multiple of a power of two, which a decimal with a huge exponent
// never is (its factor 5^|k| cannot cancel), so the sticky bit only ever breaks a tie
// that is not one.

const TOP = 160n;
const bitLen = (x) => BigInt(x.toString(2).length);

function truncTop(mant, exp2, sticky) {
  const bits = bitLen(mant);
  if (bits <= TOP) return { mant, exp2, sticky };
  const drop = bits - TOP;
  const dropped = mant & ((1n << drop) - 1n);
  return { mant: mant >> drop, exp2: exp2 + drop, sticky: sticky || dropped !== 0n };
}

const mulTop = (a, b) => truncTop(a.mant * b.mant, a.exp2 + b.exp2, a.sticky || b.sticky);

/** The top of 10^n, for n >= 0. */
export function topPow10(n) {
  let result = { mant: 1n, exp2: 0n, sticky: false };
  let base = { mant: 10n, exp2: 0n, sticky: false };
  let e = n;
  while (e > 0n) {
    if (e & 1n) result = mulTop(result, base);
    e >>= 1n;
    if (e > 0n) base = mulTop(base, base);
  }
  return result;
}

/** The 64-bit float {neg, mant, exp} (value mant * 2^(exp - 63)) a top rounds to. */
export function roundTop(neg, top) {
  if (top.mant === 0n) return { neg, mant: 0n, exp: 0n };
  const bits = bitLen(top.mant);
  if (bits <= 64n) {
    const up = 64n - bits;
    return { neg, mant: top.mant << up, exp: top.exp2 - up + 63n };
  }
  const drop = bits - 64n;
  let mant = top.mant >> drop;
  const dropped = top.mant & ((1n << drop) - 1n);
  const half = 1n << (drop - 1n);
  if (dropped > half || (dropped === half && (top.sticky || mant % 2n === 1n))) mant += 1n;
  let exp = top.exp2 + drop + 63n;
  if (mant === 1n << 64n) {
    mant >>= 1n;
    exp += 1n;
  }
  return { neg, mant, exp };
}

/** The 64-bit float of (-1)^neg * digits * 10^k, digits a decimal string, |k| large. */
export function floatOfBig(neg, digits, k) {
  const head = digits.slice(0, 60);
  const rest = digits.slice(60);
  const d = truncTop(BigInt(head), 0n, /[1-9]/.test(rest));
  const k2 = k + BigInt(rest.length);
  if (k2 >= 0n) return roundTop(neg, mulTop(d, topPow10(k2)));
  const p = topPow10(-k2);
  const q = (d.mant << 400n) / p.mant;
  const sticky = d.sticky || p.sticky || (d.mant << 400n) % p.mant !== 0n;
  return roundTop(neg, { mant: q, exp2: d.exp2 - p.exp2 - 400n, sticky });
}

// The sign of a top against m * 2^s, for positive m.
function compareTop(top, m, s) {
  const leftBits = bitLen(top.mant) + top.exp2;
  const rightBits = bitLen(m) + s;
  if (leftBits !== rightBits) return leftBits < rightBits ? -1 : 1;
  const shift = top.exp2 - s;
  const left = shift >= 0n ? top.mant << shift : top.mant;
  const right = shift >= 0n ? m : m << -shift;
  if (left !== right) return left < right ? -1 : 1;
  return top.sticky ? 1 : 0;
}

/** The sign of c * 10^t - m * 2^s, for positive c and m and |t| large. */
export function compareDecimalBig(c, t, m, s) {
  if (t >= 0n) return compareTop(mulTop(truncTop(c, 0n, false), topPow10(t)), m, s);
  return -compareTop(mulTop(truncTop(m, s, false), topPow10(-t)), c, 0n);
}

/**
 * An approximation (within a few) of floor(mant * 2^(exp - 63) / 10^t), the quotient the
 * shortest-decimal search starts from when |t| is large; the caller checks neighbours.
 */
export function approxQuotient(mant, exp, t) {
  let num = { mant, exp2: exp - 63n, sticky: false };
  let den = { mant: 1n, exp2: 0n, sticky: false };
  if (t >= 0n) den = topPow10(t);
  else num = mulTop(num, topPow10(-t));
  // The quotient scaled by 2^90, then unscaled: the shift stays small because the
  // denominator's exponent tracks t and the numerator's tracks the value's magnitude.
  let shift = num.exp2 - den.exp2 + 90n;
  if (shift > 400n) shift = 400n;
  if (shift < -400n) shift = -400n;
  const q = shift >= 0n ? (num.mant << shift) / den.mant : num.mant / (den.mant << -shift);
  return q >> 90n;
}

function powmod(base, exp, mod) {
  let result = 1n % mod;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    e >>= 1n;
    if (e > 0n) b = (b * b) % mod;
  }
  return result;
}

/**
 * The remainder of integer floats x and y (y nonzero) as {neg, inner, shift}: the value
 * (-1)^neg * inner * 2^shift, for when an exponent is too large to shift out. An integer
 * float's value is mant * 2^(exp - 63) at exp >= 63, and a small integer below that.
 */
export function remBig(x, y) {
  const parts = (f) => (f.exp >= 63n
    ? { mant: f.mant, shift: f.exp - 63n }
    : { mant: f.mant >> (63n - f.exp), shift: 0n });
  const a = parts(x);
  const b = parts(y);
  const neg = x.neg;
  if (a.mant === 0n) return { neg, inner: 0n, shift: 0n };
  if (a.shift >= b.shift) {
    const inner = ((a.mant % b.mant) * powmod(2n, a.shift - b.shift, b.mant)) % b.mant;
    return { neg, inner, shift: b.shift };
  }
  const gap = b.shift - a.shift;
  if (gap > 70n) return { neg, inner: a.mant, shift: a.shift }; // |x| < |y| outright
  return { neg, inner: a.mant % (b.mant << gap), shift: a.shift };
}
