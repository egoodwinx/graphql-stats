import { test } from "node:test";
import assert from "node:assert/strict";
import { lexicalStats } from "../src/lexical.js";

test("counts tokens, bytes and lines for a simple document", () => {
  const s = lexicalStats('query {\n  a\n  b\n}\n');
  assert.equal(s.tokens, 5); // query { a b }
  assert.equal(s.lines, 4);
  assert.equal(s.comments, 0);
});

test("comments count as ignored tokens, not lexical tokens", () => {
  const s = lexicalStats('# hello\nquery { a }\n');
  assert.equal(s.comments, 1);
  assert.equal(s.commentBytes, "# hello".length);
  assert.equal(s.tokens, 4); // query { a }
});

test("commas are counted and excluded from real tokens", () => {
  const s = lexicalStats("query { a, b, c }");
  assert.equal(s.commas, 2);
  assert.equal(s.tokens, 6); // query { a b c }
});

test("CRLF line terminators count as a single ignored token and two bytes", () => {
  const s = lexicalStats("query {\r\n  a\r\n}\r\n");
  assert.equal(s.lines, 3);
  const withoutCrlf = lexicalStats("query {\n  a\n}\n");
  assert.equal(s.ignoredTokens, withoutCrlf.ignoredTokens);
  assert.equal(s.ignoredBytes, withoutCrlf.ignoredBytes + 3); // one extra byte per \r\n pair
});

test("a trailing newline doesn't start a new line", () => {
  assert.equal(lexicalStats("query { a }\n").lines, 1);
  assert.equal(lexicalStats("query { a }").lines, 1);
  assert.equal(lexicalStats("").lines, 0);
});

test("multi-byte characters in strings count toward bytes, not tokens", () => {
  const s = lexicalStats('query { a(x: "é") }');
  assert.equal(s.bytes, Buffer.byteLength('query { a(x: "é") }', "utf8"));
});
