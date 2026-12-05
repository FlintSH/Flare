import { Prisma } from '@prisma/client'

/**
 * A time as the timestamp columns hold it, in UTC, whatever the database
 * session's time zone.
 */
export function utc(time: Date) {
  return Prisma.sql`(${time}::timestamptz AT TIME ZONE 'UTC')`
}
