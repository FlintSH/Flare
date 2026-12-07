/**
 * A live run's host calls: requests go out through the webhook transport,
 * the store is kept in the database, and changes to the file go through the
 * services the API uses, so audit, locks and the owner's role apply. The
 * checks before each one are `RunCalls`'s (`calls.ts`), shared with dry runs.
 */
import { Prisma } from '@prisma/client'

import { withPluginAudit } from '@/lib/audit'
import { lockPluginStore, lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { addFileExpiration, fileExpiry } from '@/lib/files/expiry'
import { insertFolder } from '@/lib/folders/service'
import { nameKey } from '@/lib/library/names'
import { EXPIRY_EFFECTS, allows } from '@/lib/permissions/actions'
import { getUserAccess } from '@/lib/permissions/server'

import { type Field, FileGone, RunCalls, STORE_FULL } from './calls'
import {
  CallRefused,
  type FetchArgs,
  type FetchContext,
  pluginFetch,
} from './fetch'
import { STORE } from './limits'
import { type UploadChanges, expiryDuration } from './results'
import { type DropReason, tagIdsFor } from './uploads'

export class LiveCalls extends RunCalls {
  protected send(args: FetchArgs, context: FetchContext) {
    return pluginFetch(args, context)
  }

  private where(key: string) {
    return {
      pluginId_userId_gen_key: {
        pluginId: this.context.plugin.id,
        userId: this.context.actor.id,
        gen: this.context.storeGen,
        key,
      },
    }
  }

  protected async read(key: string) {
    const row = await prisma.pluginStore.findUnique({
      where: this.where(key),
      select: { value: true },
    })
    return row ? { value: row.value } : null
  }

  /** Takes the person's store and checks it wasn't cleared since the run started. */
  private async writable(tx: Prisma.TransactionClient) {
    await lockPluginStore(tx, this.context.plugin.id, this.context.actor.id)
    const plugin = await tx.plugin.findUnique({
      where: { id: this.context.plugin.id },
      select: { storeGen: true },
    })
    if (!plugin || plugin.storeGen !== this.context.storeGen)
      throw new CallRefused(
        'The store was cleared by an update since this run started'
      )
  }

  protected async write(key: string, value: unknown, bytes: number) {
    // A required Json column takes a stored null only as JsonNull.
    const json =
      value === null ? Prisma.JsonNull : (value as Prisma.InputJsonValue)
    await prisma.$transaction(async (tx) => {
      await this.writable(tx)
      const used = await tx.pluginStore.aggregate({
        where: {
          pluginId: this.context.plugin.id,
          userId: this.context.actor.id,
          gen: this.context.storeGen,
          key: { not: key },
        },
        _sum: { bytes: true },
      })
      if ((used._sum.bytes ?? 0) + bytes > STORE.bytes)
        throw new CallRefused(STORE_FULL)
      const where = this.where(key)
      await tx.pluginStore.upsert({
        where,
        create: { ...where.pluginId_userId_gen_key, value: json, bytes },
        update: { value: json, bytes },
      })
    })
  }

  protected async remove(key: string) {
    await prisma.$transaction(async (tx) => {
      await this.writable(tx)
      await tx.pluginStore.deleteMany({
        where: this.where(key).pluginId_userId_gen_key,
      })
    })
  }

  /**
   * Applies a change as far as the owner's role allows now. What it doesn't
   * allow is left out and noted on the run, never an error.
   */
  protected async change(changes: UploadChanges): Promise<UploadChanges> {
    const { actor, plugin, fileId } = this.context
    const access = await getUserAccess(actor.id)
    const drop = (field: Field, reason: DropReason) =>
      this.dropped.push({ field, reason })
    const audited = <T>(work: () => Promise<T>) =>
      withPluginAudit({ id: plugin.id, name: plugin.name }, work, actor)
    const applied: UploadChanges = {}
    await prisma.$transaction(async (tx) => {
      await lockUserRow(tx, actor.id)
      const file = await tx.file.findFirst({
        where: { id: fileId, userId: actor.id },
        select: {
          id: true,
          userId: true,
          name: true,
          visibility: true,
          folderId: true,
          uploadOptions: true,
        },
      })
      if (!file) throw new FileGone()
      if (changes.visibility) {
        if (!allows(access, 'shareFiles')) drop('visibility', 'role')
        else if (file.visibility !== 'PRIVATE') {
          await audited(() =>
            tx.file.update({
              where: { id: file.id },
              data: { visibility: 'PRIVATE' },
            })
          )
          applied.visibility = 'private'
        }
      }
      if (changes.expires) {
        const action =
          changes.expires.then === 'delete' ? 'DELETE' : 'SET_PRIVATE'
        const ms = expiryDuration(changes.expires.after)
        const expiry =
          ms === null ? null : fileExpiry(new Date(Date.now() + ms), action)
        if (
          !expiry ||
          !allows(access, 'manageExpiration') ||
          !allows(access, EXPIRY_EFFECTS[action])
        )
          drop('expires', 'role')
        else if (!(await audited(() => addFileExpiration(tx, file, expiry))))
          drop('expires', 'expires')
        else applied.expires = changes.expires
      }
      if (changes.folder) {
        if (!allows(access, 'moveFiles')) drop('folder', 'role')
        else {
          const existing = await tx.vaultFolder.findFirst({
            where: {
              userId: actor.id,
              parentId: null,
              normalizedName: nameKey(changes.folder),
            },
            select: { id: true, shareToken: true },
          })
          if (existing?.shareToken) drop('folder', 'shared')
          else {
            const folderId =
              existing?.id ??
              (
                await audited(() =>
                  insertFolder(
                    tx,
                    actor.id,
                    { name: changes.folder!, parentId: null },
                    { id: true }
                  )
                )
              ).id
            if (folderId !== file.folderId)
              await audited(() =>
                tx.file.update({
                  where: { id: file.id },
                  data: { folderId },
                })
              )
            applied.folder = changes.folder
          }
        }
      }
      if (changes.tags?.length) {
        if (!allows(access, 'tagFiles')) drop('tags', 'role')
        else {
          const tagIds = await audited(() =>
            tagIdsFor(tx, actor.id, changes.tags!)
          )
          // A tag the owner took off the file stays off.
          await audited(() =>
            tx.vaultFileTag.createMany({
              data: tagIds.map((tagId) => ({ fileId: file.id, tagId })),
              skipDuplicates: true,
            })
          )
          applied.tags = changes.tags
        }
      }
    })
    for (const field of Object.keys(applied) as Field[]) this.fields.add(field)
    return applied
  }
}
