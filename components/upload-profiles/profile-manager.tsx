'use client'

import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useRef,
  useState,
} from 'react'

import { useRouter } from 'next/navigation'

import {
  AlertCircle,
  ChevronDown,
  Download,
  Plus,
  Star,
  Trash2,
  Upload,
} from 'lucide-react'

import { ProfileToolDownloads } from '@/components/profile/tools/profile-tools'
import { MetaLine } from '@/components/shared/meta-line'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

import { defaultsWritten, setDefaultProfile } from '@/lib/client/profile'
import { apiRequest } from '@/lib/client/request'
import type { TagView as Tag } from '@/lib/tags/schema'
import {
  PROFILE_NAME_MAX_LENGTH,
  PROFILE_TAG_LIMIT,
  RECIPE_MAX_BYTES,
  type UploadProfileOptions,
  type UploadProfileView,
  uploadRecipeSchema,
} from '@/lib/uploads/schema'
import { cn } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { useAccountRefresh } from '@/hooks/use-account-query'
import { useTags } from '@/hooks/use-tags'
import { useToast } from '@/hooks/use-toast'

import {
  type ProfilesData,
  UPLOAD_PROFILES,
  useUploadProfiles,
} from './profile-picker'

// Profiles and recipes are insets inside their cards; both lists share it.
const listItemClassName =
  'w-full rounded-xl border px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background'
// Drawn like SelectTrigger, so the tag picker lines up with the selects.
const tagTriggerClassName =
  'flex h-9 w-full items-center justify-between gap-2 whitespace-nowrap rounded-md border border-control bg-transparent px-3 py-2 text-left text-base shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 md:text-sm'

const controls: {
  key: Exclude<keyof UploadProfileOptions, 'tagIds'>
  label: string
  choices: [string, string][]
}[] = [
  {
    key: 'visibility',
    label: 'Visibility',
    choices: [
      ['PUBLIC', 'Public'],
      ['PRIVATE', 'Private (only me)'],
    ],
  },
  {
    key: 'expiration',
    label: 'Expiration',
    choices: [
      ['DISABLED', 'No expiration'],
      ['HOUR', 'After one hour'],
      ['DAY', 'After one day'],
      ['WEEK', 'After one week'],
      ['MONTH', 'After one month'],
    ],
  },
  {
    key: 'expiryAction',
    label: 'When it expires',
    choices: [
      ['DELETE', 'Delete file'],
      ['SET_PRIVATE', 'Make private'],
    ],
  },
  {
    key: 'randomizeFileUrls',
    label: 'File naming',
    choices: [
      ['false', 'Keep original name'],
      ['true', 'Random name'],
    ],
  },
  {
    key: 'shareStyle',
    label: 'Share page',
    choices: [
      ['minimal', 'Minimal'],
      ['framed', 'Framed'],
      ['delivery', 'Delivery'],
    ],
  },
]
// Descriptions stay short enough for one line in the narrow desktop column,
// so the three recipes keep one height.
const starters: {
  name: string
  description: string
  options: UploadProfileOptions
}[] = [
  {
    name: 'Public screenshots',
    description: 'Minimal share page and random filenames.',
    options: {
      visibility: 'PUBLIC',
      randomizeFileUrls: true,
      shareStyle: 'minimal',
    },
  },
  {
    name: 'Private work',
    description: 'Private files that expire after 24 hours.',
    options: {
      visibility: 'PRIVATE',
      expiration: 'DAY',
      expiryAction: 'DELETE',
      shareStyle: 'delivery',
    },
  },
  {
    name: 'Temporary clips',
    description: 'Public links that go private after an hour.',
    options: {
      visibility: 'PUBLIC',
      expiration: 'HOUR',
      expiryAction: 'SET_PRIVATE',
      shareStyle: 'framed',
    },
  },
]

/** Whether two option sets save the same choices (tag order aside). */
function sameOptions(a: UploadProfileOptions, b: UploadProfileOptions) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<
    keyof UploadProfileOptions
  >
  return [...keys].every((key) => {
    if (key === 'tagIds') {
      const left = a.tagIds ?? []
      const right = new Set(b.tagIds)
      return (
        left.length === (b.tagIds ?? []).length &&
        left.every((id) => right.has(id))
      )
    }
    return a[key] === b[key]
  })
}

function request<T>(url: string, method: string, body?: unknown) {
  return apiRequest<T>(url, {
    method,
    body,
    fallback: 'Could not save your changes.',
  })
}

/** Reads an imported recipe file, or throws why it can't be used. */
async function readRecipe(file: File) {
  if (file.size > RECIPE_MAX_BYTES)
    throw new Error(
      `Recipes must be smaller than ${RECIPE_MAX_BYTES / 1024} KB.`
    )
  return uploadRecipeSchema.parse(JSON.parse(await file.text()))
}

export function ProfileManager({ embedded = false }: { embedded?: boolean }) {
  const { data, error } = useUploadProfiles()
  const { toast } = useToast()
  const {
    tags,
    loading: tagsLoading,
    error: tagsError,
    reload: reloadTags,
  } = useTags()
  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<UploadProfileView | null>(null)
  const [name, setName] = useState('')
  const [options, setOptions] = useState<UploadProfileOptions>({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [tagSearch, setTagSearch] = useState('')
  const editorTrigger = useRef<HTMLElement | null>(null)
  const newProfileTrigger = useRef<HTMLButtonElement | null>(null)
  const importInput = useRef<HTMLInputElement>(null)
  const refresh = useAccountRefresh(UPLOAD_PROFILES)
  const choose = (profile: UploadProfileView | null) => {
    if (!editorOpen)
      editorTrigger.current = document.activeElement as HTMLElement
    setEditorOpen(true)
    setEditing(profile)
    setName(profile?.name || '')
    setOptions(profile?.options || {})
    setMessage('')
    setTagSearch('')
  }

  const router = useRouter()
  async function perform(action: () => Promise<void>) {
    setBusy(true)
    setMessage('')
    try {
      await action()
      void refresh()
      // The dashboard's paste card and drop overlay show the saved settings
      // from the layout, which this brings up to date.
      router.refresh()
    } catch (failure) {
      setMessage(
        failure instanceof Error ? failure.message : 'Please try again.'
      )
    }
    setBusy(false)
  }

  async function save() {
    await perform(async () => {
      const profile = await request<UploadProfileView>(
        editing ? `/api/upload-profiles/${editing.id}` : '/api/upload-profiles',
        editing ? 'PUT' : 'POST',
        { name, options, ...(editing ? { revision: editing.updatedAt } : {}) }
      )
      choose(profile)
      toast({
        title: 'Upload profile saved',
        description: 'It is ready for your next upload.',
      })
    })
  }

  // Card headings sit one level below the section heading.
  const CardHeading = embedded ? 'h4' : 'h2'
  // Save waits for something to save: a name for a new profile, and a
  // change for a saved one.
  const unchanged =
    !!editing &&
    name.trim() === editing.name &&
    sameOptions(options, editing.options)

  return (
    <div
      id={embedded ? 'upload-profiles' : undefined}
      className="scroll-mt-28 space-y-6"
    >
      <ProfilesHeader
        embedded={embedded}
        busy={busy}
        newProfileTrigger={newProfileTrigger}
        onImport={() => importInput.current?.click()}
        onNew={() => choose(null)}
      />
      <input
        ref={importInput}
        type="file"
        accept="application/json,.json"
        className="hidden"
        aria-label="Import upload profile recipe"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (!file) return
          void perform(async () => {
            const recipe = await readRecipe(file)
            choose(
              await request<UploadProfileView>(
                '/api/upload-profiles',
                'POST',
                recipe
              )
            )
            toast({
              title: 'Recipe imported',
              description: 'Review it before making it your default.',
            })
          })
        }}
      />
      <ProfilesStatus
        failure={(message && !editorOpen) || error ? message || error : ''}
        loading={!data && !error}
      />
      <div className="space-y-6">
        <div className="grid min-w-0 gap-6 md:grid-cols-2">
          <ProfileList
            CardHeading={CardHeading}
            data={data}
            editingId={editing?.id}
            busy={busy}
            onChoose={choose}
            onClearDefault={() =>
              void perform(async () => {
                await setDefaultProfile(null, 'Could not save your changes.')
              })
            }
          />
          <RecipeList
            CardHeading={CardHeading}
            onPick={(starter) => {
              editorTrigger.current = document.activeElement as HTMLElement
              setEditorOpen(true)
              setEditing(null)
              setName(starter.name)
              setOptions(starter.options)
              setMessage('')
            }}
          />
        </div>
        <Dialog
          open={editorOpen}
          onOpenChange={(open) => {
            if (!busy) {
              setEditorOpen(open)
              setMessage('')
            }
          }}
        >
          <DialogContent
            showCloseButton={!busy}
            className="max-w-2xl"
            onCloseAutoFocus={(event) => {
              if (editorTrigger.current?.isConnected) {
                event.preventDefault()
                editorTrigger.current.focus()
              }
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {editing ? 'Edit profile' : 'Create a profile'}
              </DialogTitle>
              <DialogDescription>
                “Inherit” follows your account or instance settings. Changes
                apply to future uploads.
              </DialogDescription>
            </DialogHeader>
            {message && (
              <p role="alert" className="text-sm text-destructive">
                {message}
              </p>
            )}
            <div className="space-y-6">
              <ProfileFields
                name={name}
                onNameChange={setName}
                options={options}
                onOptionsChange={setOptions}
                tags={tags}
                tagsLoading={tagsLoading}
                tagsError={!!tagsError}
                onReloadTags={() => void reloadTags()}
                tagSearch={tagSearch}
                onTagSearchChange={setTagSearch}
              />
              {/* Form actions: the primary at the end on wider screens; full
                width and on top on phones, like dialog footers. */}
              <div className="flex flex-col-reverse gap-2 border-t pt-5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end">
                {editing && (
                  <EditingActions
                    editing={editing}
                    isDefault={data?.defaultProfileId === editing.id}
                    busy={busy}
                    onDelete={() =>
                      void perform(async () => {
                        // Deleting the default clears it: an older Undo
                        // must not bring back the profile before it
                        // (counted as it starts, like every write).
                        if (data?.defaultProfileId === editing.id)
                          defaultsWritten.profile += 1
                        await request(
                          `/api/upload-profiles/${editing.id}`,
                          'DELETE'
                        )
                        editorTrigger.current = newProfileTrigger.current
                        setEditorOpen(false)
                        setEditing(null)
                        toast({
                          title: 'Profile deleted',
                          description: 'Existing files are unchanged.',
                        })
                      })
                    }
                    onMakeDefault={() =>
                      void perform(async () => {
                        await setDefaultProfile(
                          editing.id,
                          'Could not save your changes.'
                        )
                        toast({ title: 'Default profile updated' })
                      })
                    }
                  />
                )}
                <SaveAndClose
                  busy={busy}
                  canSave={!!name.trim() && !unchanged}
                  onSave={() => void save()}
                  onClose={() => setEditorOpen(false)}
                />
              </div>
              {editing && (
                <ProfileToolDownloads
                  profileId={editing.id}
                  profileName={editing.name}
                  disabled={busy}
                />
              )}
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  )
}

type Control = (typeof controls)[number]
type Starter = (typeof starters)[number]
type SetOptions = Dispatch<SetStateAction<UploadProfileOptions>>

function visibilityLabel(visibility: UploadProfileOptions['visibility']) {
  if (visibility === 'PRIVATE') return 'Private'
  if (visibility === 'PUBLIC') return 'Public'
  return 'Inherited visibility'
}

function ProfilesHeader({
  embedded,
  busy,
  newProfileTrigger,
  onImport,
  onNew,
}: {
  embedded: boolean
  busy: boolean
  newProfileTrigger: RefObject<HTMLButtonElement | null>
  onImport: () => void
  onNew: () => void
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        {!embedded && (
          <p className="mb-2 text-sm font-medium text-primary">Your workflow</p>
        )}
        {embedded ? (
          <h3 className="font-semibold">Reusable upload profiles</h3>
        ) : (
          <h1 className="text-3xl font-bold tracking-tight">Upload profiles</h1>
        )}
        <p className="mt-1.5 max-w-2xl text-pretty text-sm text-muted-foreground">
          Save how you share. Use the same settings from your browser,
          screenshot tools and API.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={onImport}>
          <Upload />
          Import recipe
        </Button>
        <Button ref={newProfileTrigger} onClick={onNew}>
          <Plus />
          New profile
        </Button>
      </div>
    </div>
  )
}

function ProfileList({
  CardHeading,
  data,
  editingId,
  busy,
  onChoose,
  onClearDefault,
}: {
  CardHeading: 'h2' | 'h4'
  data: ProfilesData | null
  editingId: string | undefined
  busy: boolean
  onChoose: (profile: UploadProfileView) => void
  onClearDefault: () => void
}) {
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-3 space-y-0">
        <CardHeading className="font-semibold leading-none tracking-tight">
          Your profiles
        </CardHeading>
        <span className="text-xs text-muted-foreground">
          {data?.profiles.length ?? 0} saved
        </span>
      </CardHeader>
      <CardContent className="space-y-3">
        {data?.profiles.map((profile) => (
          <button
            type="button"
            key={profile.id}
            onClick={() => onChoose(profile)}
            aria-current={editingId === profile.id ? 'true' : undefined}
            className={cn(
              listItemClassName,
              editingId === profile.id
                ? 'border-primary bg-primary/5'
                : 'bg-muted/30 hover:bg-muted/60'
            )}
          >
            <span className="flex items-center gap-2 break-words text-sm font-medium">
              {profile.name}
              {data.defaultProfileId === profile.id && (
                <Star
                  className="h-3.5 w-3.5 shrink-0 fill-primary text-primary"
                  aria-label="Default profile"
                />
              )}
            </span>
            <MetaLine
              className="mt-1 text-xs text-muted-foreground"
              items={[
                {
                  key: 'visibility',
                  text: visibilityLabel(profile.options.visibility),
                },
                {
                  key: 'choices',
                  text: `${Object.keys(profile.options).length} saved choices`,
                },
              ]}
            />
          </button>
        ))}
        {data?.profiles.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Start with a recipe, or create a profile with your own defaults.
          </p>
        )}
        {data?.defaultProfileId && (
          <Button
            size="sm"
            variant="ghost"
            className="w-full"
            disabled={busy}
            onClick={onClearDefault}
          >
            Use account settings as default
          </Button>
        )}
      </CardContent>
    </Card>
  )
}

function RecipeList({
  CardHeading,
  onPick,
}: {
  CardHeading: 'h2' | 'h4'
  onPick: (starter: Starter) => void
}) {
  return (
    <Card>
      <CardHeader>
        <CardHeading className="font-semibold leading-none tracking-tight">
          Start with a recipe
        </CardHeading>
      </CardHeader>
      <CardContent className="space-y-3">
        {starters.map((starter) => (
          <button
            type="button"
            key={starter.name}
            className={cn(listItemClassName, 'bg-muted/30 hover:bg-muted/60')}
            onClick={() => onPick(starter)}
          >
            <span className="block text-sm font-medium">{starter.name}</span>
            <span className="mt-1 block text-balance text-xs text-muted-foreground">
              {starter.description}
            </span>
          </button>
        ))}
      </CardContent>
    </Card>
  )
}

function ControlSelect({
  control,
  options,
  onOptionsChange,
}: {
  control: Control
  options: UploadProfileOptions
  onOptionsChange: SetOptions
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={`profile-${control.key}`}>{control.label}</Label>
      <Select
        value={
          options[control.key] === undefined
            ? 'inherit'
            : String(options[control.key])
        }
        onValueChange={(value) =>
          onOptionsChange((current) => {
            const next = { ...current }
            if (value === 'inherit') delete next[control.key]
            else
              Object.assign(next, {
                [control.key]:
                  control.key === 'randomizeFileUrls'
                    ? value === 'true'
                    : value,
              })
            return next
          })
        }
      >
        <SelectTrigger id={`profile-${control.key}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="inherit">Inherit</SelectItem>
          {control.choices.map(([value, label]) => (
            <SelectItem value={value} key={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function TagPicker({
  tags,
  tagsLoading,
  tagsError,
  onReloadTags,
  tagSearch,
  onTagSearchChange,
  options,
  onOptionsChange,
}: {
  tags: Tag[]
  tagsLoading: boolean
  tagsError: boolean
  onReloadTags: () => void
  tagSearch: string
  onTagSearchChange: (search: string) => void
  options: UploadProfileOptions
  onOptionsChange: SetOptions
}) {
  const selectedIds = new Set(options.tagIds)
  const chosenCount = options.tagIds?.length ?? 0
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" id="profile-tags" className={tagTriggerClassName}>
          <span className="truncate">
            {chosenCount
              ? tags
                  .filter((tag) => selectedIds.has(tag.id))
                  .map((tag) => tag.name)
                  .join(', ') || `${chosenCount} selected`
              : 'No tags'}
          </span>
          <ChevronDown
            className="h-4 w-4 shrink-0 opacity-50"
            aria-hidden="true"
          />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-2">
        <Input
          aria-label="Find a tag"
          placeholder="Find a tag…"
          value={tagSearch}
          onChange={(event) => onTagSearchChange(event.target.value)}
          className="mb-2"
        />
        <div
          ref={scrollFadeRef}
          className="scroll-fade max-h-52 overflow-y-auto"
        >
          <TagOptions
            tags={tags}
            tagsLoading={tagsLoading}
            tagsError={tagsError}
            onReloadTags={onReloadTags}
            tagSearch={tagSearch}
            selectedIds={selectedIds}
            atLimit={chosenCount >= PROFILE_TAG_LIMIT}
            onOptionsChange={onOptionsChange}
          />
        </div>
        {chosenCount > 0 && (
          <Button
            size="sm"
            variant="ghost"
            className="mt-2 w-full border-t"
            onClick={() =>
              onOptionsChange((current) => ({
                ...current,
                tagIds: [],
              }))
            }
          >
            Clear tags
          </Button>
        )}
      </PopoverContent>
    </Popover>
  )
}

function TagOptions({
  tags,
  tagsLoading,
  tagsError,
  onReloadTags,
  tagSearch,
  selectedIds,
  atLimit,
  onOptionsChange,
}: {
  tags: Tag[]
  tagsLoading: boolean
  tagsError: boolean
  onReloadTags: () => void
  tagSearch: string
  selectedIds: ReadonlySet<string>
  atLimit: boolean
  onOptionsChange: SetOptions
}) {
  if (tagsLoading)
    return (
      <p className="p-2 text-sm text-muted-foreground" role="status">
        Loading tags…
      </p>
    )
  if (tagsError)
    return (
      <div className="p-2 text-sm">
        <p role="alert">Couldn’t load tags.</p>
        <Button size="sm" variant="ghost" onClick={onReloadTags}>
          Try again
        </Button>
      </div>
    )
  if (tags.length === 0)
    return (
      <p className="p-2 text-sm text-muted-foreground">
        Create a tag in your vault, then choose it here.
      </p>
    )
  const search = tagSearch.toLowerCase()
  const matches = tags.filter((tag) => tag.name.toLowerCase().includes(search))
  if (matches.length === 0)
    return <p className="p-2 text-sm text-muted-foreground">No tags found.</p>
  return matches.map((tag) => {
    const selected = selectedIds.has(tag.id)
    return (
      <label
        key={tag.id}
        className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted/60"
      >
        <input
          type="checkbox"
          checked={selected}
          disabled={!selected && atLimit}
          onChange={() =>
            onOptionsChange((current) => ({
              ...current,
              tagIds: selected
                ? current.tagIds?.filter((id) => id !== tag.id)
                : [...(current.tagIds ?? []), tag.id],
            }))
          }
        />
        <span className="min-w-0 break-words">{tag.name}</span>
      </label>
    )
  })
}

function EditingActions({
  editing,
  isDefault,
  busy,
  onDelete,
  onMakeDefault,
}: {
  editing: UploadProfileView
  isDefault: boolean
  busy: boolean
  onDelete: () => void
  onMakeDefault: () => void
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        variant="outline"
        size="icon"
        className="text-destructive hover:bg-danger/10 hover:text-destructive"
        aria-label="Delete profile"
        disabled={busy}
        onClick={onDelete}
      >
        <Trash2 />
      </Button>
      <Button variant="outline" className="flex-auto sm:flex-none" asChild>
        <a href={`/api/upload-profiles/${editing.id}/export`}>
          <Download />
          Export
        </a>
      </Button>
      <Button
        variant="outline"
        className="flex-auto sm:flex-none"
        disabled={busy || isDefault}
        onClick={onMakeDefault}
      >
        <Star />
        {isDefault ? 'Default profile' : 'Make default'}
      </Button>
    </div>
  )
}

function ProfileFields({
  name,
  onNameChange,
  options,
  onOptionsChange,
  tags,
  tagsLoading,
  tagsError,
  onReloadTags,
  tagSearch,
  onTagSearchChange,
}: {
  name: string
  onNameChange: (name: string) => void
  options: UploadProfileOptions
  onOptionsChange: SetOptions
  tags: Tag[]
  tagsLoading: boolean
  tagsError: boolean
  onReloadTags: () => void
  tagSearch: string
  onTagSearchChange: (search: string) => void
}) {
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="profile-name">Profile name</Label>
        <Input
          id="profile-name"
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
          placeholder="My screenshots"
          maxLength={PROFILE_NAME_MAX_LENGTH}
        />
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        {controls.map((control) => (
          <ControlSelect
            key={control.key}
            control={control}
            options={options}
            onOptionsChange={onOptionsChange}
          />
        ))}
        <div className="space-y-2">
          <Label htmlFor="profile-tags">Tags</Label>
          <TagPicker
            tags={tags}
            tagsLoading={tagsLoading}
            tagsError={tagsError}
            onReloadTags={onReloadTags}
            tagSearch={tagSearch}
            onTagSearchChange={onTagSearchChange}
            options={options}
            onOptionsChange={onOptionsChange}
          />
          <p className="text-pretty text-xs text-muted-foreground">
            Add these tags to every file uploaded with this profile.
          </p>
        </div>
      </div>
      <p className="text-pretty text-xs text-muted-foreground">
        Passwords are set on individual uploads. Recipes contain preferences
        only and never include account credentials. Tags in a recipe belong to
        this account.
      </p>
    </>
  )
}

function ProfilesStatus({
  failure,
  loading,
}: {
  failure: string
  loading: boolean
}) {
  return (
    <>
      {failure && (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      )}
      {loading && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading upload profiles…
        </p>
      )}
    </>
  )
}

function SaveAndClose({
  busy,
  canSave,
  onSave,
  onClose,
}: {
  busy: boolean
  canSave: boolean
  onSave: () => void
  onClose: () => void
}) {
  return (
    <>
      <Button
        className="w-full sm:w-auto"
        onClick={onSave}
        disabled={busy || !canSave}
      >
        {busy ? 'Saving…' : 'Save profile'}
      </Button>
      <Button variant="ghost" disabled={busy} onClick={onClose}>
        Close
      </Button>
    </>
  )
}
