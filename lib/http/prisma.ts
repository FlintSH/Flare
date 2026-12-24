import { Prisma } from '@prisma/client'

import type { HttpError } from './errors'

type KnownCode = 'P2002' | 'P2003' | 'P2025'

/** Answers for the database errors a route family can explain: conflicts and vanished rows. */
export function prismaAnswers(answers: Partial<Record<KnownCode, HttpError>>) {
  return (error: unknown) =>
    error instanceof Prisma.PrismaClientKnownRequestError
      ? answers[error.code as KnownCode]
      : undefined
}

/**
 * The answer to a failure nobody expected: 503 while no connection to
 * PostgreSQL can be made, and 500 otherwise. A connection lost during a query
 * stays a 500, because clients repeat a 503 and that query may have stored
 * something.
 */
export function failureAnswer(error: unknown) {
  const away =
    error instanceof Prisma.PrismaClientInitializationError ||
    (error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P1001')
  return away
    ? { status: 503, headers: { 'Retry-After': '5' } }
    : { status: 500, headers: undefined }
}
