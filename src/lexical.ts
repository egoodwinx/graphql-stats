import { Lexer, Source, TokenKind, type Token } from "graphql";

/**
 * Lexical ("parse cost") statistics for one GraphQL document.
 *
 * Terminology follows the GraphQL spec (§2.1):
 *  - tokens          = lexical tokens: punctuators, names, numbers, strings
 *                      (excludes comments; same thing graphql-js `maxTokens` limits)
 *  - ignored tokens  = UnicodeBOM, WhiteSpace, LineTerminator, Comment, Comma.
 *                      Each whitespace character, each line terminator (\r\n counts once),
 *                      each comma and each comment is one ignored token.
 */
export interface LexicalStats {
  bytes: number;
  maxLexicalTokenLength: number;
  maxCommentLength: number;
  lines: number;
  tokens: number;
  ignoredTokens: number;
  ignoredBytes: number;
  comments: number;
  commentBytes: number;
  commas: number;
}

const utf8 = (s: string) => Buffer.byteLength(s, "utf8");

export function lexicalStats(body: string): LexicalStats {
  const stats: LexicalStats = {
    bytes: utf8(body),
    maxLexicalTokenLength: 0,
    maxCommentLength: 0,
    lines: countLines(body),
    tokens: 0,
    ignoredTokens: 0,
    ignoredBytes: 0,
    comments: 0,
    commentBytes: 0,
    commas: 0,
  };

  // Lex to EOF. graphql-js keeps COMMENT tokens in the token linked list, so after
  // advancing to EOF we can walk SOF -> EOF and see every token, comments included.
  // Throws GraphQLSyntaxError on invalid input; callers handle that.
  const lexer = new Lexer(new Source(body));
  const sof: Token = lexer.token;
  while (lexer.advance().kind !== TokenKind.EOF) {
    /* advance */
  }

  let prevEnd = 0;
  for (let t: Token | null = sof; t; t = t.next) {
    // Gap between the previous token and this one holds only whitespace,
    // line terminators, commas and a BOM — all ignored tokens.
    if (t.start > prevEnd) countGap(body.slice(prevEnd, t.start), stats);
    if (t.kind === TokenKind.COMMENT) {
      const text = body.slice(t.start, t.end);
      stats.maxCommentLength = Math.max(stats.maxCommentLength, utf8(text));
      stats.comments++;
      stats.commentBytes += utf8(text);
      stats.ignoredTokens++;
      stats.ignoredBytes += utf8(text);
    } else if (t.kind !== TokenKind.SOF && t.kind !== TokenKind.EOF) {
      stats.maxLexicalTokenLength = Math.max(stats.maxLexicalTokenLength, utf8(body.slice(t.start, t.end)));
      stats.tokens++;
    }
    prevEnd = Math.max(prevEnd, t.end);
    if (t.kind === TokenKind.EOF) break;
  }
  return stats;
}

function countGap(gap: string, stats: LexicalStats) {
  for (let i = 0; i < gap.length; i++) {
    const c = gap[i];
    if (c === "\r" && gap[i + 1] === "\n") {
      i++; // \r\n is a single LineTerminator
      stats.ignoredBytes++;
    }
    if (c === ",") stats.commas++;
    stats.ignoredTokens++;
    stats.ignoredBytes += utf8(c);
  }
}

function countLines(body: string): number {
  if (body.length === 0) return 0;
  let lines = 1;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "\n") lines++;
    else if (c === "\r") {
      lines++;
      if (body[i + 1] === "\n") i++;
    }
  }
  // A trailing newline ends the last line rather than starting a new one.
  if (body.endsWith("\n") || body.endsWith("\r")) lines--;
  return lines;
}
