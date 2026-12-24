'use client'

import {
  type ComponentProps,
  Fragment,
  type ReactNode,
  type Ref,
  forwardRef,
  use,
  useRef,
  useState,
} from 'react'

import { ExpiryAction as ExpiryActionEnum } from '@/types/events'
import {
  ChevronDown,
  Clock,
  FilePenLine,
  Folder,
  Globe,
  KeyRound,
  Lock,
  MoreHorizontal,
  PanelTop,
  SlidersHorizontal,
  Tag,
} from 'lucide-react'

import { filePasswordFieldProps } from '@/components/file/file-password-field'
import { FilePasswordHint } from '@/components/file/file-password-hint'
import { FolderPicker } from '@/components/folders/folder-picker'
import { ExpiryModal } from '@/components/shared/expiry-modal'
import { TagPicker } from '@/components/tags/tag-picker'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'

import {
  type Expiry,
  type ExpiryAction,
  RELATIVE_EXPIRATIONS,
  type RelativeExpiration,
  type Visibility,
  expiryLabel,
  permittedAction,
} from '@/lib/uploads/choices'
import type { UploadProfileOptions } from '@/lib/uploads/schema'
import { cn } from '@/lib/utils'

import { ChipWordingContext } from './chip-wording'

/**
 * The chips that say how uploads behave, one per option. The Upload and
 * Paste bar shows them for one upload over the saved settings; the settings
 * editor shows them for saved settings over what those inherit. Each takes
 * the value in effect and whether it was set here.
 */

/**
 * One chip: an icon, the value in effect and a chevron. A value set here,
 * rather than saved or inherited, takes the library's active-filter look and
 * a dot, and says so to screen readers. Where there is nothing to go back to
 * (`wording.reset` is null), no chip is marked.
 */
const Chip = forwardRef<
  HTMLButtonElement,
  ComponentProps<typeof Button> & {
    icon: typeof Globe
    name: string
    value: string
    picked?: boolean
    invalid?: boolean
    /** Nothing is set (no profile, unfiled, no tags): the chip names itself. */
    empty?: boolean
    /** What an empty chip shows, when not its name. */
    label?: string
    /** Room for a value made of two. */
    wide?: boolean
  }
>(function Chip(
  {
    icon: Icon,
    name,
    value,
    picked,
    invalid,
    empty,
    label,
    wide,
    className,
    ...props
  },
  ref
) {
  const wording = use(ChipWordingContext)
  const marked = !!picked && wording.reset !== null
  return (
    <Button
      ref={ref}
      type="button"
      variant="outline"
      aria-label={`${name}: ${value}${marked ? `, ${wording.changed}` : ''}`}
      className={cn(
        'relative h-8 min-w-0 max-w-full gap-1.5 rounded-lg bg-background/70 px-2 text-[13px] font-normal data-[state=open]:bg-accent sm:h-9 sm:gap-2 sm:px-3 sm:text-sm',
        empty &&
          !marked &&
          'border-dashed bg-transparent text-muted-foreground hover:text-foreground',
        marked && 'border-primary bg-primary/10',
        invalid && 'border-danger bg-danger/10 text-destructive',
        className
      )}
      {...props}
    >
      <Icon
        className="h-3.5 w-3.5 text-muted-foreground sm:h-4 sm:w-4"
        aria-hidden="true"
      />
      <span
        className={cn(
          'min-w-0 truncate',
          wide ? 'max-w-[15rem]' : 'max-w-[10rem]'
        )}
      >
        {empty && !marked ? (label ?? name) : value}
      </span>
      <ChevronDown
        className="h-3.5 w-3.5 text-muted-foreground"
        aria-hidden="true"
      />
      {marked && (
        <span
          aria-hidden="true"
          className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full border-2 border-background bg-primary"
        />
      )}
    </Button>
  )
})

/** Ends each menu whose value was set here: back to the one underneath. */
function ResetItem({
  saved,
  onSelect,
}: {
  saved: string
  onSelect: () => void
}) {
  const wording = use(ChipWordingContext)
  if (wording.reset === null) return null
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={onSelect}>
        <span className="min-w-0">
          {wording.reset}
          <span className="block truncate text-xs text-muted-foreground">
            {saved}
          </span>
        </span>
      </DropdownMenuItem>
    </>
  )
}

/** The same row under a picker, which is not a menu. */
function ResetButton({
  saved,
  onClick,
}: {
  saved: string
  onClick: () => void
}) {
  const wording = use(ChipWordingContext)
  if (wording.reset === null) return null
  return (
    <div className="mt-1 border-t border-border/60 pt-1">
      <button
        type="button"
        onClick={onClick}
        className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
      >
        {wording.reset}
        <span className="block truncate text-xs text-muted-foreground">
          {saved}
        </span>
      </button>
    </div>
  )
}

const VISIBILITY_LABELS: Record<Visibility, string> = {
  PUBLIC: 'Public',
  PRIVATE: 'Private',
}

/** In place of the Access chip for a role that can't share files. */
export function PrivateOnly() {
  return (
    <span
      className="inline-flex h-9 items-center gap-2 px-1 text-sm text-muted-foreground"
      title="Your role can’t share files, so uploads are private."
    >
      <Lock className="h-4 w-4" aria-hidden="true" />
      Private
      <span className="sr-only">
        . Your role can’t share files, so uploads are private.
      </span>
    </span>
  )
}

/** One profile to choose in the Profile chip, with what it comes to. */
export type ProfileRow = {
  value: string
  name: string
  summary: readonly string[]
}

/** Which saved profile uploads start from. `children` end its menu. */
export function ProfileChip({
  chipRef,
  rows,
  value,
  onValueChange,
  chipValue,
  empty,
  label,
  disabled,
  onCloseAutoFocus,
  children,
}: {
  chipRef?: Ref<HTMLButtonElement>
  rows: readonly ProfileRow[]
  value: string
  onValueChange: (value: string) => void
  /** What the chip says is in effect. */
  chipValue: string
  /** No profile of its own is chosen: the chip shows `label`. */
  empty: boolean
  label: string
  disabled?: boolean
  onCloseAutoFocus?: (event: Event) => void
  children?: ReactNode
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <Chip
          ref={chipRef}
          icon={SlidersHorizontal}
          name="Upload profile"
          value={chipValue}
          empty={empty}
          label={label}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-80 max-w-[calc(100vw-2rem)]"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DropdownMenuLabel>Upload profile</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={onValueChange}>
          {rows.map((row) => (
            <DropdownMenuRadioItem
              key={row.value}
              value={row.value}
              className="items-start"
            >
              <span className="min-w-0">
                <span className="block truncate font-medium">{row.name}</span>
                {/* Phones list the names alone, so the menu stays short. */}
                <span className="mt-0.5 block text-xs leading-snug text-muted-foreground max-sm:hidden">
                  {row.summary.map((part, index) => (
                    <Fragment key={part}>
                      {index > 0 && ' · '}
                      <span className="break-words">{part}</span>
                    </Fragment>
                  ))}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The password a public link asks for, on the chip for one upload. */
export type AccessPassword = {
  value: string
  problem: string | null
  onChange: (password: string) => void
  /** Changes when the page asks for the password field to open, focused. */
  openRequest: number
}

/**
 * Who can open the upload, in one place: public or private, and for one
 * upload the password recipients of a public link need.
 */
export function AccessChip({
  id,
  visibility,
  savedVisibility,
  picked,
  disabled,
  onVisibility,
  password,
}: {
  /** Names the fields inside; the password field takes it as its id. */
  id: string
  visibility: Visibility
  savedVisibility: Visibility
  picked: boolean
  disabled?: boolean
  onVisibility: (visibility: Visibility | undefined) => void
  /** Left out where a password can't be saved. */
  password?: AccessPassword
}) {
  const wording = use(ChipWordingContext)
  // Open from its chip, or at the password when the page asks.
  const [open, setOpen] = useState<false | 'chip' | 'password'>(false)
  // The page can open this at the password, for a paste that holds a secret.
  const openRequest = password?.openRequest ?? 0
  const [seenRequest, setSeenRequest] = useState(0)
  if (openRequest !== seenRequest) {
    setSeenRequest(openRequest)
    if (openRequest) setOpen('password')
  }
  const secret = password?.value ?? ''
  const problem = password?.problem ?? null
  const protectedLink = visibility === 'PUBLIC' && !!secret
  // One choice, so choosing closes the chip, as a menu's row does.
  const choose = (next: Visibility | undefined) => {
    onVisibility(next)
    setOpen(false)
  }
  return (
    <Popover
      open={!!open}
      onOpenChange={(next) =>
        setOpen((current) => (next ? current || 'chip' : false))
      }
    >
      <PopoverTrigger asChild disabled={disabled}>
        <Chip
          icon={
            visibility === 'PRIVATE' ? Lock : protectedLink ? KeyRound : Globe
          }
          name="Access"
          value={accessValue(visibility, secret, problem)}
          picked={picked || protectedLink}
          invalid={protectedLink && !!problem}
        />
      </PopoverTrigger>
      <PopoverContent
        inDialog
        align="start"
        className="w-80 max-w-[calc(100vw-2rem)] space-y-4"
        onOpenAutoFocus={(event) => {
          const field = document.getElementById(id)
          if (open !== 'password' || !field) return
          event.preventDefault()
          field.focus()
        }}
      >
        <VisibilityOptions
          id={id}
          visibility={visibility}
          onVisibility={choose}
        />
        {password && visibility === 'PUBLIC' && (
          <PasswordField id={id} password={password} />
        )}
        {picked && wording.reset !== null && (
          <button
            type="button"
            onClick={() => choose(undefined)}
            className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            {wording.reset} ({VISIBILITY_LABELS[savedVisibility]})
          </button>
        )}
      </PopoverContent>
    </Popover>
  )
}

/** What the access chip says is in effect. */
function accessValue(
  visibility: Visibility,
  password: string,
  problem: string | null
) {
  if (visibility === 'PRIVATE') return 'Private'
  if (problem && password) return 'Check password'
  return password ? 'Public · password' : 'Public'
}

function VisibilityOptions({
  id,
  visibility,
  onVisibility,
}: {
  id: string
  visibility: Visibility
  onVisibility: (visibility: Visibility) => void
}) {
  return (
    <RadioGroup
      aria-label="Access"
      value={visibility}
      onValueChange={(next) => onVisibility(next as Visibility)}
      className="gap-1"
    >
      {(
        [
          ['PUBLIC', 'Public', 'Anyone with the link'],
          [
            'PRIVATE',
            'Private',
            'You and accounts with permission to read all files',
          ],
        ] as const
      ).map(([option, label, detail]) => (
        <Label
          key={option}
          htmlFor={`${id}-${option}`}
          className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 font-normal hover:bg-accent [@media(pointer:coarse)]:min-h-11"
        >
          <RadioGroupItem id={`${id}-${option}`} value={option} />
          <span>
            <span className="block text-sm font-medium">{label}</span>
            <span className="block text-xs text-muted-foreground">
              {detail}
            </span>
          </span>
        </Label>
      ))}
    </RadioGroup>
  )
}

/** The password a public link asks for, if any. */
function PasswordField({
  id,
  password,
}: {
  id: string
  password: AccessPassword
}) {
  const hintId = `${id}-hint`
  return (
    <div className="space-y-2 border-t border-border/60 pt-4">
      <Label htmlFor={id}>
        Password{' '}
        <span className="font-normal text-muted-foreground">(optional)</span>
      </Label>
      <Input
        id={id}
        type="password"
        autoComplete="new-password"
        value={password.value}
        onChange={(event) => password.onChange(event.target.value)}
        {...filePasswordFieldProps(hintId, password.value)}
      />
      <FilePasswordHint id={hintId} password={password.value} />
      {!password.problem && (
        <p className="text-xs text-muted-foreground">
          Visitors need the password to open the link.
        </p>
      )}
    </div>
  )
}

/** When uploads expire, and what happens to them then. */
export function ExpiryChip({
  expiry,
  action,
  picked,
  saved,
  disabled,
  canAct,
  onChange,
  onReset,
  fixedDate = false,
  footer,
}: {
  expiry: Expiry
  action: ExpiryAction
  picked: boolean
  /** The expiry underneath, which resetting goes back to. */
  saved: string
  disabled?: boolean
  canAct: (action: ExpiryAction) => boolean
  onChange: (expiry: Expiry, action: ExpiryAction) => void
  onReset: () => void
  /** Offers a date and time, which only one upload can have. */
  fixedDate?: boolean
  /** Ends the menu. */
  footer?: ReactNode
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [custom, setCustom] = useState(false)
  // A role that can neither delete nor make private can only pick Never.
  const schedulable = permittedAction(action, canAct) !== null
  const value =
    expiry.kind === 'never'
      ? 'never'
      : expiry.kind === 'after'
        ? expiry.after
        : 'custom'
  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <Chip
            ref={trigger}
            icon={Clock}
            name="Expires"
            value={expiryLabel(expiry, action)}
            picked={picked}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuLabel>Expires</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={value}
            onValueChange={(next) => {
              if (next === 'custom') return
              if (next === 'never') return onChange({ kind: 'never' }, action)
              // Keep an action the role may use, so the upload can't fail
              // on it after every byte is sent.
              const allowed = permittedAction(action, canAct)
              if (allowed)
                onChange(
                  { kind: 'after', after: next as RelativeExpiration },
                  allowed
                )
            }}
          >
            <DropdownMenuRadioItem value="never">Never</DropdownMenuRadioItem>
            {RELATIVE_EXPIRATIONS.map((option) => (
              <DropdownMenuRadioItem
                key={option.value}
                value={option.value}
                disabled={!schedulable}
              >
                After {option.label}
              </DropdownMenuRadioItem>
            ))}
            {fixedDate && (
              <DropdownMenuRadioItem
                value="custom"
                disabled={!schedulable}
                onSelect={() => setCustom(true)}
              >
                {expiry.kind === 'at'
                  ? expiryLabel(expiry, action)
                  : 'Pick a date…'}
              </DropdownMenuRadioItem>
            )}
          </DropdownMenuRadioGroup>
          {expiry.kind !== 'never' && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Then</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={action}
                onValueChange={(next) => onChange(expiry, next as ExpiryAction)}
              >
                <DropdownMenuRadioItem
                  value="DELETE"
                  disabled={!canAct('DELETE')}
                >
                  Delete it
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem
                  value="SET_PRIVATE"
                  disabled={!canAct('SET_PRIVATE')}
                >
                  Make it private
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </>
          )}
          {picked && <ResetItem saved={saved} onSelect={onReset} />}
          {footer}
        </DropdownMenuContent>
      </DropdownMenu>
      {fixedDate && (
        <ExpiryModal
          isOpen={custom}
          onOpenChange={(open) => {
            setCustom(open)
            // The menu item that opened the dialog is gone; return to the chip.
            if (!open) requestAnimationFrame(() => trigger.current?.focus())
          }}
          onConfirm={async (date, chosen) => {
            if (!date) return onChange({ kind: 'never' }, action)
            // The dialog only opens when some action is allowed.
            const allowed = permittedAction(
              (chosen as ExpiryAction | undefined) ?? action,
              canAct
            )
            if (allowed) onChange({ kind: 'at', at: date }, allowed)
          }}
          initialDate={expiry.kind === 'at' ? expiry.at : null}
          initialAction={action as ExpiryActionEnum}
        />
      )}
    </>
  )
}

/** The folder uploads go in. New folder is in its list. */
export function FolderChip({
  folderId,
  value,
  picked,
  invalid,
  nest,
  disabled,
  saved,
  onChange,
  onReset,
  onSaving,
}: {
  /** The folder in effect, or null for none. */
  folderId: string | null
  /** What the chip says: the folder's name, or why there is none. */
  value: string
  picked: boolean
  /** The folder chosen is gone. */
  invalid?: boolean
  /** New folders go inside the chosen folder. */
  nest?: boolean
  disabled?: boolean
  /** The folder underneath, which resetting goes back to. */
  saved: string
  onChange: (folderId: string | null) => void
  /** Left out where the list itself holds the way back. */
  onReset?: () => void
  /** A new folder is being made, to be chosen when it is there. */
  onSaving?: (saving: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const saving = useRef(false)
  return (
    // Closing the list would drop the folder being made.
    <Popover
      open={open}
      onOpenChange={(next) => !saving.current && setOpen(next)}
    >
      <PopoverTrigger asChild disabled={disabled}>
        <Chip
          icon={Folder}
          name="Folder"
          value={value}
          picked={picked && !invalid}
          invalid={invalid}
          empty={!folderId && !invalid}
        />
      </PopoverTrigger>
      <PopoverContent
        inDialog
        align="start"
        className="w-72 max-w-[calc(100vw-2rem)] p-2"
      >
        <FolderPicker
          value={invalid ? undefined : folderId}
          nest={nest}
          onChange={(id) => {
            onChange(id)
            setOpen(false)
          }}
          onCreating={(state) => {
            saving.current = state === 'saving'
            onSaving?.(state === 'saving')
          }}
        />
        {picked && onReset && (
          <ResetButton
            saved={saved}
            onClick={() => {
              onReset()
              saving.current = false
              setOpen(false)
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  )
}

/** The tags uploads get. A new name is created and ticked in its list. */
export function TagsChip({
  tagIds,
  names,
  picked,
  disabled,
  saved,
  limit,
  onChange,
  onReset,
}: {
  tagIds: readonly string[]
  /** The name of a tag, when its list has loaded. */
  names: (id: string) => string | undefined
  picked: boolean
  disabled?: boolean
  /** The tags underneath, which resetting goes back to. */
  saved: readonly string[]
  limit?: number
  onChange: (tagIds: string[]) => void
  onReset: () => void
}) {
  const count = tagIds.length
  return (
    <Popover>
      <PopoverTrigger asChild disabled={disabled}>
        <Chip
          icon={Tag}
          name="Tags"
          value={
            count === 0
              ? 'No tags'
              : count === 1
                ? (names(tagIds[0]) ?? '1 tag')
                : `${count} tags`
          }
          picked={picked}
          empty={count === 0}
        />
      </PopoverTrigger>
      <PopoverContent
        inDialog
        align="start"
        className="w-72 max-w-[calc(100vw-2rem)] p-2"
      >
        <TagPicker value={tagIds} onChange={onChange} limit={limit} />
        {picked && (
          <ResetButton
            saved={
              saved.map(names).filter(Boolean).join(', ') ||
              (saved.length ? `${saved.length} tags` : 'No tags')
            }
            onClick={onReset}
          />
        )}
      </PopoverContent>
    </Popover>
  )
}

type ShareStyle = NonNullable<UploadProfileOptions['shareStyle']>

const PAGE_LABELS: Record<ShareStyle, string> = {
  minimal: 'Minimal',
  framed: 'Framed',
  delivery: 'Delivery',
}
const namingLabel = (random: boolean) =>
  random ? 'Random names' : 'Original names'
const pageLabel = (style: ShareStyle) => `${PAGE_LABELS[style]} page`

/** What the chip is called and drawn with, by what it offers. */
const MORE_FACES = {
  naming: { icon: FilePenLine, name: 'File naming' },
  page: { icon: PanelTop, name: 'Share page' },
  both: { icon: MoreHorizontal, name: 'More' },
} as const

const NAMING_CHOICES = [
  ['original', namingLabel(false)],
  ['random', namingLabel(true)],
] as const
const PAGE_CHOICES = (Object.keys(PAGE_LABELS) as ShareStyle[]).map(
  (style) => [style, PAGE_LABELS[style]] as const
)

/** One setting in the More menu. Choosing leaves the menu open for the other. */
function MoreChoices<Value extends string>({
  label,
  value,
  choices,
  onValueChange,
}: {
  label: string
  value: Value
  choices: readonly (readonly [Value, string])[]
  onValueChange: (value: Value) => void
}) {
  return (
    <>
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={value}
        onValueChange={(next) => onValueChange(next as Value)}
      >
        {choices.map(([choice, text]) => (
          <DropdownMenuRadioItem
            key={choice}
            value={choice}
            onSelect={(event) => event.preventDefault()}
          >
            {text}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  )
}

const joined = (...parts: (string | false)[]) =>
  parts.filter(Boolean).join(', ')

type MoreSet = { naming: boolean; page: boolean }
type MoreSaved = { randomNames: boolean; shareStyle: ShareStyle }

/** What the More chip offers and says, by which of its two settings apply. */
function moreView({
  only,
  randomNames,
  shareStyle,
  set,
  saved,
}: {
  only: 'naming' | 'page' | undefined
  randomNames: boolean
  shareStyle: ShareStyle
  set: MoreSet
  saved: MoreSaved
}) {
  const offers = { naming: only !== 'page', page: only !== 'naming' }
  const naming = offers.naming && namingLabel(randomNames)
  const page = offers.page && pageLabel(shareStyle)
  const picked = (offers.naming && set.naming) || (offers.page && set.page)
  return {
    face: MORE_FACES[only ?? 'both'],
    offers,
    picked,
    // The chip shows what was set here; its name tells all of it.
    value: picked
      ? joined(set.naming && naming, set.page && page)
      : joined(naming, page),
    empty: !picked && !only,
    /** Both as they are underneath. */
    saved: joined(
      offers.naming && namingLabel(saved.randomNames),
      offers.page && pageLabel(saved.shareStyle)
    ),
  }
}

/**
 * The settings changed least: how files are named and which share page they
 * get. Only saved settings choose them, so the upload bar has no such chip.
 */
export function MoreChip({
  randomNames,
  shareStyle,
  set,
  saved,
  disabled,
  onRandomNames,
  onShareStyle,
  onReset,
  only,
}: {
  randomNames: boolean
  shareStyle: ShareStyle
  /** Which of the two were set here. */
  set: MoreSet
  /** Both as they are underneath, which resetting goes back to. */
  saved: MoreSaved
  disabled?: boolean
  onRandomNames: (random: boolean) => void
  onShareStyle: (style: ShareStyle) => void
  onReset: () => void
  /**
   * The one setting offered, where the other can't be saved: the chip then
   * takes that setting's name and always shows its value.
   */
  only?: 'naming' | 'page'
}) {
  const view = moreView({ only, randomNames, shareStyle, set, saved })
  const { offers } = view
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <Chip
          icon={view.face.icon}
          name={view.face.name}
          value={view.value}
          picked={view.picked}
          empty={view.empty}
          wide
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        {offers.naming && (
          <MoreChoices
            label="File naming"
            value={randomNames ? 'random' : 'original'}
            choices={NAMING_CHOICES}
            onValueChange={(next) => onRandomNames(next === 'random')}
          />
        )}
        {offers.naming && offers.page && <DropdownMenuSeparator />}
        {offers.page && (
          <MoreChoices
            label="Share page"
            value={shareStyle}
            choices={PAGE_CHOICES}
            onValueChange={onShareStyle}
          />
        )}
        {view.picked && <ResetItem saved={view.saved} onSelect={onReset} />}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** What a public file in a shared folder also does, under the chips. */
export function SharedFolderNote({ name }: { name: string }) {
  return (
    <p className="break-words text-xs text-muted-foreground">
      The shared folder “{name}” lists public files.
    </p>
  )
}
