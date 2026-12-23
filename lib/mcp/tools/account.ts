import * as z from 'zod'

import { getConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { getBuildInfo } from '@/lib/releases'
import { storageQuotaBytes, uploadCapacity } from '@/lib/uploads/capacity'
import { tokenFixesUploads } from '@/lib/uploads/options'
import { profileView } from '@/lib/uploads/profiles'
import { mbToBytes } from '@/lib/utils/size'

import { ungranted } from '../access'
import { TOOL_NAMES, toolAllowed, toolListed } from '../catalog'
import { compact } from '../results'
import { defineTool } from '../tool'
import { accountSettingsSchema, readAccountSettings } from './profile'
import {
  profileFolderPaths,
  profileTagNames,
  uploadProfileRow,
  uploadProfileSchema,
} from './upload-profiles'

/** Every upload profile of the account, with its settings and revision. */
async function managedProfiles(
  userId: string,
  defaultId: string | null | undefined
) {
  const profiles = (
    await prisma.uploadProfile.findMany({
      where: { userId },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, options: true, updatedAt: true },
    })
  ).map(profileView)
  const [tagNames, folderPaths] = await Promise.all([
    profileTagNames(userId, profiles),
    profileFolderPaths(userId, profiles),
  ])
  return profiles.map((profile) =>
    uploadProfileRow(profile, defaultId, tagNames, folderPaths)
  )
}

const nonEmpty = <T>(list: T[]) => (list.length ? list : undefined)

const getAccount = defineTool({
  name: 'get_account',
  description:
    "Who this connection acts as in Flare and what it may do: the account, the scopes and tools this connection has, the permissions it lacks with the tools they would add, storage used and quota, the largest file it may upload, and the upload profiles it can name when uploading. A connection that may change account settings also gets them as they stand, under `settings`, in the form update_profile answers. One that may change upload profiles gets each profile with its settings and `revision`, as save_upload_profile takes them. Tools it may call only on other accounts' content, with `account`, are named under `moderator_only`. Call it when no tool seems to fit a request: `not_granted` names what the owner can still allow.",
  input: z.strictObject({}),
  output: z.object({
    account: z.object({
      id: z.string(),
      name: z.string().optional(),
      roles: z.array(z.string()),
    }),
    instance: z.object({
      url: z.string(),
      version: z.string(),
    }),
    connection: z.object({
      scopes: z.array(z.string()),
      tools: z.array(z.string()),
      not_granted: z
        .array(
          z.object({
            permission: z.string().describe('What Flare calls it'),
            scope: z.string(),
            tools: z
              .array(z.string())
              .describe(
                "The tools it would add, or let act on other accounts' content"
              ),
          })
        )
        .optional()
        .describe(
          "Permissions this connection was not given. Flare can do what these tools do: say which permission is missing rather than that it can't. A tool neither here nor in `tools` is one the account's role does not allow"
        ),
      how_to_allow: z
        .string()
        .optional()
        .describe('How the permissions under `not_granted` are given'),
      moderator_only: z
        .array(z.string())
        .optional()
        .describe(
          "Tools of `tools` this connection may call only with `account`, on another account's content as a moderator, and not on its own"
        ),
      upload_profile: z
        .object({ id: z.string(), name: z.string().optional() })
        .optional()
        .describe(
          'Set when this token is bound to one upload profile: every upload uses it, and no other profile or setting it fixes can be chosen'
        ),
      upload_settings_fixed: z
        .boolean()
        .optional()
        .describe(
          'true when this token uploads with settings its owner saved, on the token or in the profile it is bound to: an upload cannot state an option differently, and the token cannot change upload profiles or the default upload settings'
        ),
    }),
    storage: z
      .object({
        used_bytes: z.number(),
        quota_bytes: z.number().optional().describe('Absent without a quota'),
      })
      .optional(),
    uploads: z
      .object({
        max_file_bytes: z
          .number()
          .optional()
          .describe('Per-file upload limit in bytes; absent when unlimited'),
        remaining_bytes: z
          .number()
          .optional()
          .describe('What the quota has left; absent without a quota'),
      })
      .optional(),
    upload_profiles: z
      // The settings and the revision are for a connection that may change
      // profiles; one that only uploads gets the names.
      .array(uploadProfileSchema.partial({ revision: true }))
      .optional()
      .describe(
        'Saved upload presets; pass an ID or name as `profile`. With its settings and `revision` when this connection may change upload profiles: a setting that is absent follows the account settings'
      ),
    settings: accountSettingsSchema
      .optional()
      .describe(
        'What update_profile can change, as it stands now; present when this connection may change account settings'
      ),
  }),
  async run(_args, { principal, origin, allows }) {
    const { user } = principal
    const [config, account] = await Promise.all([
      getConfig(),
      prisma.user.findUnique({
        where: { id: user.id },
        select: { storageUsed: true, defaultUploadProfileId: true },
      }),
    ])
    const usedMb = account?.storageUsed ?? user.storageUsed
    const quota = storageQuotaBytes(config, user)
    const capacity = uploadCapacity(config, user, usedMb)
    // Storage is the account's to see with a scope that lists or adds files,
    // while its role still lets it do either.
    const seesStorage = (
      [
        ['files:read', 'files.read'],
        ['files:upload', 'files.upload'],
      ] as const
    ).some(
      ([scope, permission]) =>
        principal.scopes.includes(scope) && principal.can(permission)
    )
    const bound = user.apiToken?.profileId ?? null
    const fixed = tokenFixesUploads(user.apiToken)
    const defaultId = account?.defaultUploadProfileId
    const missing = ungranted(principal)
    const manages = allows('manage_upload_profiles')
    // A connection that may change profiles sees every one as
    // save_upload_profile answers it. Any other only names one to upload
    // with. A token whose upload settings are fixed may change none, so
    // whatever its scopes it is shown names alone; one bound to a profile
    // uploads with that one, so that one is all it is shown.
    const profiles =
      manages && !fixed
        ? await managedProfiles(user.id, defaultId)
        : manages || allows('upload_profiles')
          ? (
              await prisma.uploadProfile.findMany({
                where: { userId: user.id, ...(bound && { id: bound }) },
                orderBy: { name: 'asc' },
                select: { id: true, name: true },
              })
            ).map((profile) =>
              compact({
                id: profile.id,
                name: profile.name,
                default: profile.id === defaultId || undefined,
              })
            )
          : null
    return {
      structured: compact({
        account: compact({
          id: user.id,
          name: principal.name ?? undefined,
          roles: user.roles.map((role) => role.name),
        }),
        instance: { url: origin, version: getBuildInfo().version },
        connection: compact({
          scopes: [...principal.scopes],
          // Listed in either mode, so the list matches what the client sees.
          tools: TOOL_NAMES.filter((name) => toolListed(name, principal)),
          not_granted: nonEmpty(missing.permissions),
          how_to_allow: missing.advice || undefined,
          moderator_only: nonEmpty(
            TOOL_NAMES.filter(
              (name) =>
                toolListed(name, principal) && !toolAllowed(name, principal)
            )
          ),
          upload_profile: bound
            ? compact({
                id: bound,
                name: profiles?.find((profile) => profile.id === bound)?.name,
              })
            : undefined,
          upload_settings_fixed: fixed || undefined,
        }),
        storage: seesStorage
          ? compact({
              used_bytes: Math.round(mbToBytes(usedMb)),
              quota_bytes: quota === null ? undefined : Math.floor(quota),
            })
          : undefined,
        uploads: allows('upload_limits')
          ? compact({
              max_file_bytes: Number.isFinite(capacity.fileBytes)
                ? Math.floor(capacity.fileBytes)
                : undefined,
              remaining_bytes: Number.isFinite(capacity.quotaBytes)
                ? Math.max(0, Math.floor(capacity.quotaBytes))
                : undefined,
            })
          : undefined,
        upload_profiles: profiles ?? undefined,
        settings: allows('profile_settings')
          ? ((await readAccountSettings(user.id, origin)) ?? undefined)
          : undefined,
      }),
    }
  },
})

export const accountTools = [getAccount]
