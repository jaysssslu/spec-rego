// L038-arith: Arithmetic: `+ - * / %` and unary minus, exact over arbitrary-precision numbers, set difference, the
// text of a result. Its row is in DESIGN.md "Leaves".
//
// OPA v1.23.0 computes these in Go's math/big.Float (v1/topdown/arithmetic.go over
// v1/topdown/builtins NumberToFloat/FloatToNumber): each operand's decimal text is parsed into a
// big.Float of precision 64 (new(big.Float).SetString sets a zero precision to 64), the operation
// rounds its exact result to 64 mantissa bits, to nearest, ties to even, and the result's text is
// FloatToNumber's: Text('f', -1) when the value is an integer, else Text('g', -1), the shortest
// decimal that identifies the 64-bit value. So 1 / 3 is 0.33333333333333333334, 0.1 + 0.2 is 0.3,
// a 30-digit integer keeps only its top 64 bits, and a non-integer of decimal exponent below -4 or
// at least 6 prints in scientific form (1e-05, 1.2345675e+06) while an integer always prints whole.
// Unary minus is the parser's minus(0, x), so it needs nothing here. `rem` converts each operand
// through the same 64-bit float and then to an integer (NumberToInt): a non-integer value is
// "modulo on floating-point number", checked before the zero divisor's "modulo by zero", and the
// remainder itself is a big.Int remainder, with the dividend's sign.
//
// A float here is {neg, mant, exp}: zero is mant 0 (neg keeps -0), else 2^63 <= mant < 2^64 and
// the value is (-1)^neg * mant * 2^(exp - 63). Every operation forms its exact rational result
// with bigints and rounds it once, as big.Float does.
//
// L005-eval answers these five names inside the evaluator (eval/eval/builtins.js SIMPLE_BUILTINS)
// as a stopgap until this leaf lands, with exact decimal arithmetic and no set difference or
// operand errors. Registering the table entries alone would never be reached, so this module also
// retires the five names from SIMPLE_BUILTINS, as L015-compare does for its six: from then on the
// evaluator's builtin-table path calls the functions below.

import { SIMPLE_BUILTINS } from '../eval/eval/builtins.js';
import { InternalError } from '../core/errors.js';
import { decimalOf, num } from '../core/number.js';
import { builtinError, operandOf, operandTypeError } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { isNumber, isSet, setOf } from '../core/value.js';
import { approxQuotient, compareDecimalBig, floatOfBig, remBig, roundTop } from './arith/bigexp.js';

for (const name of ['plus', 'minus', 'mul', 'div', 'rem']) SIMPLE_BUILTINS.delete(name);

const bitLen = (x) => x.toString(2).length;
const zero = (neg) => ({ neg, mant: 0n, exp: 0n });

// The sign of num/den * 2^exp2 - 2^k, for positive num and den.
function comparePow2(num, den, exp2, k) {
  const d = exp2 - k;
  const left = d >= 0n ? num << d : num;
  const right = d >= 0n ? den : den << -d;
  return left < right ? -1 : left > right ? 1 : 0;
}

// The big.Float of (-1)^neg * num/den * 2^exp2 (num, den positive), rounded to 64 mantissa bits,
// to nearest, ties to even: big.Float's rounding of an exact result, and of a parsed operand.
function roundRational(neg, num, den, exp2) {
  if (num === 0n) return zero(neg);
  let exp = BigInt(bitLen(num) - bitLen(den)) + exp2;
  while (comparePow2(num, den, exp2, exp + 1n) >= 0) exp += 1n;
  while (comparePow2(num, den, exp2, exp) < 0) exp -= 1n;
  const shift = exp2 - exp + 63n;
  const scaledNum = shift >= 0n ? num << shift : num;
  const scaledDen = shift >= 0n ? den : den << -shift;
  let mant = scaledNum / scaledDen;
  const rest = scaledNum % scaledDen;
  if (2n * rest > scaledDen || (2n * rest === scaledDen && mant % 2n === 1n)) mant += 1n;
  if (mant === 1n << 64n) {
    mant >>= 1n;
    exp += 1n;
  }
  return { neg, mant, exp };
}

// NumberToFloat: a RegoNumber's text parsed at precision 64.
function floatOf(n) {
  const d = decimalOf(n);
  if (d.sign === 0) return zero(n.text.startsWith('-'));
  const k = d.exp - BigInt(d.digits.length);
  if (k > 2000n || k < -2000n) return floatOfBig(d.sign < 0, d.digits, k);
  const digits = BigInt(d.digits);
  if (k >= 0n) return roundRational(d.sign < 0, digits * 10n ** k, 1n, 0n);
  return roundRational(d.sign < 0, digits, 10n ** -k, 0n);
}

function addFloats(x, y) {
  if (x.mant === 0n || y.mant === 0n) {
    if (x.mant === 0n && y.mant === 0n) return zero(x.neg && y.neg);
    return x.mant === 0n ? y : x;
  }
  // An operand more than 130 binades below the other cannot move the rounded sum: it is far
  // inside half an ulp of the larger, on either side of it.
  if (x.exp - y.exp > 130n) return x;
  if (y.exp - x.exp > 130n) return y;
  const base = x.exp < y.exp ? x.exp : y.exp;
  const sx = (x.neg ? -x.mant : x.mant) << (x.exp - base);
  const sy = (y.neg ? -y.mant : y.mant) << (y.exp - base);
  const sum = sx + sy;
  if (sum === 0n) return zero(false);
  return roundRational(sum < 0n, sum < 0n ? -sum : sum, 1n, base - 63n);
}

const subtractFloats = (x, y) => addFloats(x, { neg: !y.neg, mant: y.mant, exp: y.exp });

function multiplyFloats(x, y) {
  if (x.mant === 0n || y.mant === 0n) return zero(x.neg !== y.neg);
  return roundRational(x.neg !== y.neg, x.mant * y.mant, 1n, x.exp + y.exp - 126n);
}

function divideFloats(x, y) {
  if (y.mant === 0n) throw builtinError('div', 'divide by zero');
  if (x.mant === 0n) return zero(x.neg !== y.neg);
  return roundRational(x.neg !== y.neg, x.mant, y.mant, x.exp - y.exp);
}

// Whether the float's value is an integer, and that integer (big.Float IsInt and Int).
const isIntFloat = (f) => f.mant === 0n || f.exp >= 63n || (f.exp >= 0n && f.mant % (1n << (63n - f.exp)) === 0n);
const intOfFloat = (f) => (f.exp >= 63n ? f.mant << (f.exp - 63n) : f.mant >> (63n - f.exp));

// The sign of c * 10^t - m * 2^s, for positive c and m.
function compareDecimal(c, t, m, s) {
  if (t > 2000n || t < -2000n) return compareDecimalBig(c, t, m, s);
  const left = c * (t >= 0n ? 10n ** t : 1n) * (s < 0n ? 1n << -s : 1n);
  const right = m * (s >= 0n ? 1n << s : 1n) * (t < 0n ? 10n ** -t : 1n);
  return left < right ? -1 : left > right ? 1 : 0;
}

// floor(log10 of the float's magnitude), for a nonzero float.
function decimalExponent(f) {
  let d = (f.exp * 3010299956639812n) / 10000000000000000n;
  if (f.exp < 0n && (f.exp * 3010299956639812n) % 10000000000000000n !== 0n) d -= 1n;
  while (compareDecimal(1n, d, f.mant, f.exp - 63n) > 0) d -= 1n;
  while (compareDecimal(1n, d + 1n, f.mant, f.exp - 63n) <= 0) d += 1n;
  return d;
}

// Whether c * 10^t identifies f at 64 bits: Go's roundShortest interval, half an ulp either side
// of f, the bounds themselves included exactly when f's mantissa is even (ties to even).
function identifies(c, t, f) {
  const inclusive = f.mant % 2n === 0n;
  const lower = compareDecimal(c, t, 2n * f.mant - 1n, f.exp - 64n);
  if (lower < 0 || (lower === 0 && !inclusive)) return false;
  const upper = compareDecimal(c, t, 2n * f.mant + 1n, f.exp - 64n);
  return upper < 0 || (upper === 0 && inclusive);
}

// The shortest decimal identifying f, as {digits, exp} with value digits[0].digits[1..] * 10^exp:
// the fewest significant digits in the interval above, the nearer of the two at that length, a
// tie going up in magnitude, as Go's roundShortest chooses.
function shortestDecimal(f) {
  const decExp = decimalExponent(f);
  for (let k = 1; k <= 25; k += 1) {
    const t = decExp - BigInt(k) + 1n;
    const huge = t > 2000n || t < -2000n;
    const scaledNum = huge ? 0n
      : f.mant * (f.exp >= 63n ? 1n << (f.exp - 63n) : 1n) * (t < 0n ? 10n ** -t : 1n);
    const scaledDen = huge ? 1n
      : (f.exp < 63n ? 1n << (63n - f.exp) : 1n) * (t >= 0n ? 10n ** t : 1n);
    let c = null;
    if (huge) {
      const center = approxQuotient(f.mant, f.exp, t);
      for (let cand = center - 3n; cand <= center + 3n; cand += 1n) {
        if (cand < 1n || !identifies(cand, t, f)) continue;
        if (c === null || compareDecimal(c + cand, t, f.mant, f.exp - 62n) <= 0) c = cand;
      }
      if (c === null) continue;
    } else {
      const floor = scaledNum / scaledDen;
      const exact = scaledNum % scaledDen === 0n;
      const downOk = identifies(floor, t, f);
      const upOk = !exact && identifies(floor + 1n, t, f);
      if (!downOk && !upOk) continue;
      c = floor;
      if (upOk && (!downOk || compareDecimal(2n * floor + 1n, t, f.mant, f.exp - 62n) <= 0)) c = floor + 1n;
    }
    let exp = decExp;
    if (c === 10n ** BigInt(k)) {
      c /= 10n;
      exp += 1n;
    }
    return { digits: c.toString().replace(/0+$/, '') || '0', exp };
  }
  throw new InternalError('no shortest decimal for an arithmetic result');
}

// Text('g', -1) of a non-integer float: scientific below 1e-4 and from 1e6, fixed between.
function gText(f) {
  const { digits, exp } = shortestDecimal(f);
  const sign = f.neg ? '-' : '';
  if (exp < -4n || exp >= 6n) {
    const frac = digits.length > 1 ? `.${digits.slice(1)}` : '';
    const e = exp < 0n ? -exp : exp;
    return `${sign}${digits[0]}${frac}e${exp < 0n ? '-' : '+'}${e < 10n ? '0' : ''}${e}`;
  }
  const point = Number(exp) + 1;
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${'0'.repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

// FloatToNumber: Text('f', -1) of an integer, Text('g', -1) of anything else.
function textOfFloat(f) {
  if (f.mant === 0n) return f.neg ? '-0' : '0';
  // An integer past some 200,000 digits prints in the short form instead: its whole text
  // could never stand in a result (over 64KiB is refused), and forming it may not finish.
  if (isIntFloat(f) && f.exp <= 700000n) return `${f.neg ? '-' : ''}${intOfFloat(f)}`;
  return gText(f);
}

const numberResult = (f) => num(textOfFloat(f));

function numbersOf(name, a, b) {
  operandOf(name, 1, a, 'number');
  operandOf(name, 2, b, 'number');
  return [floatOf(a), floatOf(b)];
}

defineBuiltin('plus', {
  fn: ([a, b]) => {
    const [x, y] = numbersOf('plus', a, b);
    return numberResult(addFloats(x, y));
  },
});

defineBuiltin('minus', {
  fn: ([a, b]) => {
    if (isNumber(a) && isNumber(b)) return numberResult(subtractFloats(floatOf(a), floatOf(b)));
    if (isSet(a) && isSet(b)) return setOf([...a].filter((v) => !b.has(v)));
    if (isNumber(a)) throw operandTypeError('minus', 2, b, 'number');
    if (isSet(a)) throw operandTypeError('minus', 2, b, 'set');
    throw operandTypeError('minus', 1, a, 'number', 'set');
  },
});

defineBuiltin('mul', {
  fn: ([a, b]) => {
    const [x, y] = numbersOf('mul', a, b);
    return numberResult(multiplyFloats(x, y));
  },
});

defineBuiltin('div', {
  fn: ([a, b]) => {
    const [x, y] = numbersOf('div', a, b);
    return numberResult(divideFloats(x, y));
  },
});

defineBuiltin('rem', {
  fn: ([a, b]) => {
    const [x, y] = numbersOf('rem', a, b);
    if (!isIntFloat(x) || !isIntFloat(y)) throw builtinError('rem', 'modulo on floating-point number');
    if (y.mant === 0n) throw builtinError('rem', 'modulo by zero');
    if (x.exp > 2000n || y.exp > 2000n) {
      const r = remBig(x, y);
      if (r.inner === 0n) return num('0');
      if (r.shift > 700000n) return num(gText(roundTop(r.neg, { mant: r.inner, exp2: r.shift, sticky: false })));
      return num(`${r.neg ? '-' : ''}${r.inner << r.shift}`);
    }
    const divisor = y.neg ? -intOfFloat(y) : intOfFloat(y);
    if (divisor === 0n) throw builtinError('rem', 'modulo by zero');
    const dividend = x.neg ? -intOfFloat(x) : intOfFloat(x);
    return num(dividend % divisor);
  },
});

// add(a, b): the RegoNumber a + b.
export function add(a, b) {
  return numberResult(addFloats(floatOf(a), floatOf(b)));
}

// subtract(a, b): the RegoNumber a - b.
export function subtract(a, b) {
  return numberResult(subtractFloats(floatOf(a), floatOf(b)));
}

// multiply(a, b): the RegoNumber a * b.
export function multiply(a, b) {
  return numberResult(multiplyFloats(floatOf(a), floatOf(b)));
}

// divide(a, b): the RegoNumber a / b; throws div's errors.
export function divide(a, b) {
  return numberResult(divideFloats(floatOf(a), floatOf(b)));
}
