// Lexical analyser. Takes a string and yields tokens. Ported from lexer.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { S, SyntaxError_, strtod } from "./common.ts";

export const T = {
  Lname: 0, Cname: 1, Uletter: 2, String: 3, Varname: 4, Funcname: 5,
  Word: 6, Expr: 7, EVar: 8, Rest: 9, Number: 10, Dataset: 11,
  LE: 12, GE: 13, NE: 14, EQ: 15, Append: 16, Dots: 17, PlusMinus: 18,
  AddAssign: 19, SubAssign: 20,
  Open: 21, Close: 22, LSquare: 23, RSquare: 24, LCurly: 25, RCurly: 26,
  Plus: 27, Minus: 28, Mult: 29, Div: 30, Power: 31, LT: 32, GT: 33,
  Assign: 34, Comma: 35, Semicolon: 36, Dot: 37, Colon: 38, Tilde: 39,
  QMark: 40, Bang: 41, Nop: 42,
} as const;
export type TokenType = number;

const names = ["lower_case_name", "CamelCaseName", "Upper-case-letter",
  "'quoted-string'", "$variable_name", "%func_name", "word", "expr", "var-expr",
  "rest-of-line", "number", "@dataset", "<=", ">=", "!=", "==", ">>", "..", "+-",
  "+=", "-=", "(", ")", "[", "]", "{", "}", "+", "-", "*", "/", "^", "<", ">",
  "=", ",", ";", ".", ":", "~", "?", "!", "Nop"];
export const tokentype2str = (tt: TokenType) => names[tt];

export interface Token {
  src: string;      // the whole input
  pos: number;      // position in the input
  type: TokenType;
  length: number;   // raw string length (e.g. 3 for 'a')
  d: number;        // value.d or value.i
  extra?: unknown;  // parsed payload attached by the parser (VMData etc.)
}

export const tok_str = (t: Token) => t.src.substr(t.pos, t.length);
export const nop = (): Token => ({ src: "", pos: 0, type: T.Nop, length: 0, d: 0 });

export const kAll = -1, kNew = -2; // dataset special values

const isspace = (c: string) => c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\v" || c === "\f";
const isdigit = (c: string) => c >= "0" && c <= "9";
const isupper = (c: string) => c >= "A" && c <= "Z";
const isalpha = (c: string) => (c >= "a" && c <= "z") || isupper(c);
const isalnum = (c: string) => isalpha(c) || isdigit(c);

export function token2str(token: Token): string {
  const s = tokentype2str(token.type);
  switch (token.type) {
    case T.String: case T.Varname: case T.Funcname: case T.Lname: case T.Cname:
    case T.Uletter: case T.Word: case T.Rest: case T.EVar:
      return s + ' "' + tok_str(token) + '"';
    case T.Expr: return s + ' "' + tok_str(token) + '" (' + S(token.d) + ")";
    case T.Number: return s + " " + S(token.d);
    case T.Dataset:
      return s + (token.d === kAll ? " '*'" : token.d === kNew ? " '+'" : " " + token.d);
    default: return s;
  }
}

export class Lexer {
  readonly input: string;
  cur = 0;
  private peeked = false;
  private tok: Token;

  constructor(input: string) { this.input = input; this.tok = { ...nop(), src: input }; }

  static get_string(token: Token): string {
    const s = tok_str(token);
    switch (token.type) {
      case T.String: return s.slice(1, -1);
      case T.Varname: case T.Funcname: return s.slice(1);
      default: return s;
    }
  }

  private read_token(allow_glob = false): void {
    const s = this.input;
    let p = this.cur;
    while (p < s.length && isspace(s[p])) ++p;
    const start = p;
    const ch = (i: number) => (i < s.length ? s[i] : "\0");
    let type: TokenType = T.Nop;
    let d = 0;
    const one = (t: TokenType) => { type = t; ++p; };
    switch (ch(p)) {
      case "\0": case "#": type = T.Nop; break;
      case "'": {
        const end = s.indexOf("'", p + 1);
        if (end === -1) throw new SyntaxError_("unfinished string");
        type = T.String; p = end + 1;
        break;
      }
      case ">":
        ++p;
        if (ch(p) === "=") { type = T.GE; ++p; }
        else if (ch(p) === ">") { type = T.Append; ++p; }
        else type = T.GT;
        break;
      case "<":
        ++p;
        if (ch(p) === "=") { type = T.LE; ++p; }
        else if (ch(p) === ">") { type = T.NE; ++p; }
        else type = T.LT;
        break;
      case "=":
        ++p;
        if (ch(p) === "=") { type = T.EQ; ++p; } else type = T.Assign;
        break;
      case "+":
        ++p;
        if (ch(p) === "-") { type = T.PlusMinus; ++p; }
        else if (ch(p) === "=") { type = T.AddAssign; ++p; }
        else type = T.Plus;
        break;
      case "-":
        ++p;
        if (ch(p) === "=") { type = T.SubAssign; ++p; } else type = T.Minus;
        break;
      case "!":
        ++p;
        if (ch(p) === "=") { type = T.NE; ++p; } else type = T.Bang;
        break;
      case ".":
        ++p;
        if (isdigit(ch(p))) {
          const [v, len] = strtod(s, p - 1);
          d = v; p = p - 1 + len; type = T.Number;
        } else if (ch(p) === ".") {
          ++p;
          if (ch(p) === ".") ++p; // 3rd dot
          type = T.Dots;
        } else type = T.Dot;
        break;
      case "@":
        ++p;
        type = T.Dataset;
        if (ch(p) === "*") { d = kAll; ++p; }
        else if (ch(p) === "+") { d = kNew; ++p; }
        else if (isdigit(ch(p))) {
          const b = p;
          while (isdigit(ch(p))) ++p;
          d = parseInt(s.slice(b, p), 10);
        } else throw new SyntaxError_("unexpected character after '@'");
        break;
      case "$": case "%": {
        const c0 = ch(p);
        ++p;
        // allow_glob decides if the '*' is read ("delete $p*") or not ("$c=$a*$b")
        if (!(isalpha(ch(p)) || ch(p) === "_" || ch(p) === "*"))
          throw new SyntaxError_("unexpected character after '" + c0 + "'");
        ++p;
        type = c0 === "$" ? T.Varname : T.Funcname;
        while (isalnum(ch(p)) || ch(p) === "_" || (allow_glob && ch(p) === "*")) ++p;
        break;
      }
      case "(": one(T.Open); break;
      case ")": one(T.Close); break;
      case "[": one(T.LSquare); break;
      case "]": one(T.RSquare); break;
      case "{": one(T.LCurly); break;
      case "}": one(T.RCurly); break;
      case "*": one(T.Mult); break;
      case "/": one(T.Div); break;
      case "^": one(T.Power); break;
      case ",": one(T.Comma); break;
      case ";": one(T.Semicolon); break;
      case ":": one(T.Colon); break;
      case "~": one(T.Tilde); break;
      case "?": one(T.QMark); break;
      default:
        if (isdigit(ch(p))) {
          const [v, len] = strtod(s, p);
          d = v; p += len; type = T.Number;
        } else if (isupper(ch(p))) {
          ++p;
          if (isalnum(ch(p))) {
            while (isalnum(ch(p))) ++p;
            type = T.Cname;
          } else type = T.Uletter;
        } else if (isalpha(ch(p)) || ch(p) === "_") {
          while (isalnum(ch(p)) || ch(p) === "_") ++p;
          type = T.Lname;
        } else throw new SyntaxError_("unexpected character: " + ch(p));
    }
    this.tok = { src: s, pos: start, type, length: p - start, d };
    this.cur = p;
  }

  get_token(): Token {
    if (!this.peeked) this.read_token();
    this.peeked = false;
    return { ...this.tok };
  }

  /// look ahead and read the next token without removing it
  peek_token(): Token {
    if (!this.peeked) this.read_token();
    this.peeked = true;
    return this.tok;
  }

  go_back(token: Token): void { this.cur = token.pos; this.peeked = false; }

  /// Unlike get_token(), allow '*' in $variables and %functions.
  get_glob_token(): Token {
    if (this.peeked) { this.cur = this.tok.pos; this.peeked = false; }
    this.read_token(true);
    return { ...this.tok };
  }

  private extend(t: Token, type: TokenType, stop: (c: string) => boolean): Token {
    if (t.type === T.String || t.type === T.Nop) return t;
    const s = this.input;
    while (this.cur < s.length && !stop(s[this.cur])) ++this.cur;
    t.type = type;
    t.length = this.cur - t.pos;
    return t;
  }

  /// Reads a quoted string or a sequence of non-blank, non-[;#] characters
  get_word_token(): Token {
    return this.extend(this.get_token(), T.Word, c => isspace(c) || c === ";" || c === "#");
  }

  get_rest_of_cmd(): Token {
    return this.extend(this.get_token(), T.Rest, c => c === ";" || c === "#");
  }

  get_rest_of_line(): Token {
    const s = this.input;
    while (this.cur < s.length && isspace(s[this.cur])) ++this.cur;
    const pos = this.peeked ? this.tok.pos : this.cur;
    this.peeked = false;
    this.cur = s.length;
    return { src: s, pos, type: T.Rest, length: this.cur - pos, d: 0 };
  }

  /// accepts token types (numbers) and raw strings; any match is fine
  get_expected_token(...alts: (TokenType | string)[]): Token {
    const pk = this.peek_token();
    const p = pk.type, s = tok_str(pk);
    if (!alts.some(a => (typeof a === "string" ? s === a : p === a))) {
      const anyRaw = alts.some(a => typeof a === "string");
      const msg = "expected " + alts.map(a =>
        typeof a === "string" ? "`" + a + "'" : tokentype2str(a)).join(" or ");
      this.throw_syntax_error(p === T.Nop ? msg
        : msg + " instead of " + (anyRaw ? "`" + s + "'" : tokentype2str(p)));
    }
    return this.get_token();
  }

  /// if the next token is of type `tt' get it, otherwise return kTokenNop
  get_token_if(tt: TokenType): Token {
    if (this.peek_token().type === tt) return this.get_token();
    return { src: this.input, pos: this.cur, type: T.Nop, length: 0, d: 0 };
  }

  discard_token_if(tt: TokenType): boolean { return this.get_token_if(tt).type !== T.Nop; }

  throw_syntax_error(msg = ""): never {
    const pos = this.cur;
    let s = String(pos);
    if (pos >= 10) s += ", near `" + this.input.slice(pos - 10, pos) + "'";
    throw new SyntaxError_("at " + s + ": " + msg);
  }

  pchar(): number { return this.peeked ? this.tok.pos : this.cur; }
  scanned_chars(): number { return this.pchar(); }
}
