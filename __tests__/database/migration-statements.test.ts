import { describe, expect, it } from 'vitest'

import {
  endsTransaction,
  splitStatements,
  startsTransaction,
} from '@/lib/database/migrations/statements'

const texts = (script: string) => splitStatements(script).map((s) => s.text)

describe('splitStatements', () => {
  it('splits at semicolons and leaves out what is empty or only comments', () => {
    expect(
      texts(`-- CreateTable
CREATE TABLE "A" (id int);;
/* nothing here */ ;

ALTER TABLE "A"
  ADD COLUMN b text; -- the last one
`)
    ).toEqual([
      'CREATE TABLE "A" (id int)',
      'ALTER TABLE "A"\n  ADD COLUMN b text',
    ])
    expect(texts('')).toEqual([])
    expect(texts(' \n;; -- only a comment;')).toEqual([])
    expect(texts('SELECT 1')).toEqual(['SELECT 1'])
  })

  it.each([
    ['a string', `INSERT INTO a VALUES ('x;y', 'it''s; fine')`],
    ['a string with prefix', `SELECT N'a;b', B'1', X'ff', U&'d\\0061t;'`],
    ['a string with escapes', `SELECT E'it\\'s; fine', e'\\\\', 'x'`],
    [
      'a string with escapes that goes on in the next line',
      `SELECT E'one;\\\\' -- a comment;\n  'two\\'; still two'`,
    ],
    ['a quoted name', `CREATE TABLE "a;b" ("c"";d" int)`],
    ['a dollar quote', `DO $$ BEGIN PERFORM 1; PERFORM 2; END $$`],
    [
      'a dollar quote with a tag',
      `DO $fn$ BEGIN EXECUTE $$SELECT 1; SELECT 2$$; EXECUTE $f$;$f$; END $fn$`,
    ],
    ['a line comment', `SELECT 1 -- not; here\n + 1`],
    ['a line comment that Windows ended', `SELECT 1 -- not; here\r\n + 1`],
    ['nested block comments', `SELECT 1 /* a; /* b; */ c; */ + 1`],
    [
      'the commands of a rule',
      `CREATE RULE r AS ON DELETE TO a DO ALSO (SELECT 1; SELECT (2); SELECT 3)`,
    ],
    [
      'a function with an SQL body',
      `CREATE OR REPLACE FUNCTION f(a int) RETURNS int BEGIN ATOMIC
  SELECT CASE WHEN a > 1 THEN 1 ELSE 2 END; SELECT a;
END`,
    ],
  ])('keeps the semicolons in %s', (_, statement) => {
    expect(texts(`${statement};\nSELECT 'next'`)).toEqual([
      statement,
      "SELECT 'next'",
    ])
  })

  it.each([
    ['a backslash in a plain string', `SELECT 'C:\\'`],
    ['a dollar sign in a name', `ALTER TABLE a$b$c ADD d$ int`],
    ['a parameter', `SELECT $1, $2`],
    ['a name that ends like a string prefix', `SELECT 1 AS note, 'a\\'`],
    ['a division and a minus', `SELECT 4 / 2 - 1 * 3`],
    ['a parenthesis too many', `SELECT 1)`],
  ])('is not misled by %s', (_, statement) => {
    expect(texts(`${statement}; SELECT 'next'`)).toEqual([
      statement,
      "SELECT 'next'",
    ])
  })

  it('takes BEGIN ATOMIC for a body only where a function is created', () => {
    expect(texts('BEGIN; SELECT atomic; END')).toEqual([
      'BEGIN',
      'SELECT atomic',
      'END',
    ])
  })

  it.each([
    `SELECT 'never closed; SELECT 2`,
    `SELECT "never closed; SELECT 2`,
    `SELECT E'never closed\\'; SELECT 2`,
    `DO $$ never closed; SELECT 2`,
    `SELECT 1 /* never closed; SELECT 2`,
    `CREATE TABLE a (id int; SELECT 2`,
  ])('leaves an unfinished one to PostgreSQL: %s', (script) => {
    expect(texts(script)).toEqual([script])
  })

  it('knows the line each statement starts on', () => {
    const script = `-- one

CREATE TABLE a (
  id int
); SELECT ';
';

/*
*/ SELECT 3;`
    const lines = splitStatements(script).map(({ line }) => line)
    expect(lines).toEqual([3, 5, 9])
    const windows = splitStatements(script.replaceAll('\n', '\r\n'))
    expect(windows.map(({ line }) => line)).toEqual([3, 5, 9])
  })
})

describe('transaction control', () => {
  const statement = (script: string) => splitStatements(script)[0]

  it.each([
    'BEGIN',
    'begin transaction isolation level serializable',
    'START TRANSACTION',
    '/* first */ Begin',
  ])('%s starts a transaction', (script) => {
    expect(startsTransaction(statement(script))).toBe(true)
  })

  it.each([
    'COMMIT',
    'commit work',
    'END TRANSACTION',
    'ROLLBACK',
    'ABORT',
    'COMMIT AND NO CHAIN',
  ])('%s ends one', (script) => {
    expect(endsTransaction(statement(script))).toBe(true)
  })

  it.each([
    'ROLLBACK TO SAVEPOINT a',
    'ROLLBACK TRANSACTION TO a',
    'COMMIT AND CHAIN',
    "COMMIT PREPARED 'a'",
    'SAVEPOINT a',
    'CREATE TABLE "begin" (id int)',
    'DO $$ BEGIN COMMIT; END $$',
  ])('%s does neither', (script) => {
    expect(startsTransaction(statement(script))).toBe(false)
    expect(endsTransaction(statement(script))).toBe(false)
  })
})
