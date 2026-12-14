// The lexer of template strings (L036-interpolation): `$"…{expr}…"` and the raw, multi-line form
// $`…{expr}…`. The token it returns is {type: 'template', value: parts, ...} where parts alternate
// literal strings (decoded, `\{` read as a plain `{`) and {expr} records holding a template
// expression's source text, for the parse function to read as a term. A literal string always
// stands first and last, empty when the template begins or ends with an expression.

import { CODES, regoError } from '../../core/errors.js';

const ESCAPES = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const HEX4 = /^[0-9a-fA-F]{4}$/;

function fail(message) {
  throw regoError(CODES.parse, message);
}

// One escape sequence after a backslash in the double-quoted form, as the string scanner reads
// them (src/lexer/scan.js); `\{` is the template form's own and is read by the caller.
function readEscape(s) {
  if (s.eof()) fail('unterminated string');
  const ch = s.advance();
  if (ESCAPES[ch] !== undefined) return ESCAPES[ch];
  if (ch !== 'u') fail(`invalid escape \\${ch}`);
  const hex = s.source.slice(s.pos, s.pos + 4);
  if (!HEX4.test(hex)) fail('invalid \\u escape');
  for (let i = 0; i < 4; i++) s.advance();
  return String.fromCharCode(parseInt(hex, 16));
}

// A double-quoted string inside a template expression, skipped whole: braces in it are text.
function skipString(s) {
  s.advance(); // opening "
  while (!s.eof()) {
    const ch = s.advance();
    if (ch === '"') return;
    if (ch === '\n') fail('invalid newline in string');
    if (ch === '\\' && !s.eof()) s.advance();
  }
  fail('unterminated string');
}

// A raw string inside a template expression, skipped whole. No escape is read in it, so a
// backtick always ends it, as in the lexer's own raw strings.
function skipRawString(s) {
  s.advance(); // opening `
  while (!s.eof()) {
    if (s.advance() === '`') return;
  }
  fail('unterminated raw string');
}

// A comment inside a template expression, skipped to its line's end.
function skipComment(s) {
  while (!s.eof() && s.peek() !== '\n' && s.peek() !== '\r') s.advance();
}

// The source of a raw template's expression, whose opening `{` is consumed, up to and
// consuming its matching `}`: the text as written. Braces nest (sets, objects,
// comprehensions), and strings, raw strings, nested template strings and comments inside it
// hide their braces.
function scanRawExpr(s) {
  const start = s.pos;
  let depth = 1;
  while (!s.eof()) {
    const ch = s.peek();
    if (ch === '"') skipString(s);
    else if (ch === '`') skipRawString(s);
    else if (ch === '$' && (s.peek(1) === '"' || s.peek(1) === '`')) scanTemplate(s);
    else if (ch === '#') skipComment(s);
    else if (ch === '{') {
      depth += 1;
      s.advance();
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const source = s.source.slice(start, s.pos);
        s.advance();
        return source;
      }
      s.advance();
    } else s.advance();
  }
  fail('unterminated template string');
}

// A string inside a double-quoted template's expression, its opening quote consumed, read to
// its closing quote and answered as source text. The string is written with escaped quotes
// (`{\"foo\"}`), so an escaped quote closes it and every other escape stands as written for
// the expression's own reading; a bare quote opens and closes one alike.
function scanInnerString(s, escaped) {
  let out = '"';
  while (!s.eof()) {
    const ch = s.peek();
    if (ch === '\n') fail('invalid newline in string');
    if (escaped && ch === '\\' && s.peek(1) === '"') {
      s.advance();
      s.advance();
      return `${out}"`;
    }
    if (!escaped && ch === '"') {
      s.advance();
      return `${out}"`;
    }
    if (ch === '\\') {
      out += s.advance();
      if (!s.eof()) out += s.advance();
    } else if (escaped && ch === '"') {
      s.advance();
      out += '\\"';
    } else {
      out += s.advance();
    }
  }
  fail('unterminated string');
}

// The source of a double-quoted template's expression, whose opening `{` is consumed, up to
// and consuming its matching `}`. A string in it is written with escaped quotes, which the
// source answered here writes plainly again; a nested raw template stands as written, and
// braces in strings and raw strings are text.
function scanQuotedExpr(s) {
  let out = '';
  let depth = 1;
  while (!s.eof()) {
    const ch = s.peek();
    if (ch === '\n') fail('invalid newline in string');
    if (ch === '\\' && s.peek(1) === '"') {
      s.advance();
      s.advance();
      out += scanInnerString(s, true);
    } else if (ch === '"') {
      s.advance();
      out += scanInnerString(s, false);
    } else if (ch === '`') {
      const start = s.pos;
      skipRawString(s);
      out += s.source.slice(start, s.pos);
    } else if (ch === '$' && s.peek(1) === '`') {
      const start = s.pos;
      scanTemplate(s);
      out += s.source.slice(start, s.pos);
    } else if (ch === '{') {
      depth += 1;
      out += s.advance();
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        s.advance();
        return out;
      }
      out += s.advance();
    } else {
      out += s.advance();
    }
  }
  fail('unterminated template string');
}

// One literal character of the double-quoted form, checked as the string scanner checks it.
function literalChar(s, ch) {
  if (ch === '\n') fail('invalid newline in string');
  if (ch.charCodeAt(0) < 0x20 && ch !== '\r' && ch !== '\t') fail('invalid control character in string');
  return s.advance();
}

// The parts of the template string at the scanner, its `$` the current character. The
// double-quoted form reads the string escapes and `\{`; the raw form reads no escape but `\{`,
// keeps its text exactly as written (newlines and all), and ends at the next backtick.
function scanTemplate(s) {
  s.advance(); // $
  const quote = s.advance();
  const multiline = quote === '`';
  const parts = [];
  let literal = '';
  const flush = () => {
    parts.push(multiline ? literal : literal.toWellFormed());
    literal = '';
  };
  for (;;) {
    if (s.eof()) fail('unterminated template string');
    const ch = s.peek();
    if (ch === quote) {
      s.advance();
      flush();
      return parts;
    }
    if (ch === '{') {
      s.advance();
      flush();
      parts.push({ expr: multiline ? scanRawExpr(s) : scanQuotedExpr(s) });
    } else if (ch === '\\' && s.peek(1) === '{') {
      s.advance();
      s.advance();
      literal += '{';
    } else if (ch === '\\' && !multiline) {
      s.advance();
      literal += readEscape(s);
    } else if (multiline) {
      const before = s.pos;
      s.advance();
      literal += s.source.slice(before, s.pos);
    } else {
      literal += literalChar(s, ch);
    }
  }
}

/** The template token at the scanner `s` (its `$` current), `nl` as the lexer computed it. */
export function lexTemplate(s, nl) {
  const { pos: start, line, col } = s;
  const value = scanTemplate(s);
  return { type: 'template', value, text: s.source.slice(start, s.pos), start, end: s.pos, line, col, nl };
}
