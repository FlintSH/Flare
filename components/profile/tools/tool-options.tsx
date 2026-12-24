import { type ReactNode, useId } from 'react'

import { Camera, Monitor, Terminal, Video } from 'lucide-react'

import Image from '@/components/shared/image'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Switch } from '@/components/ui/switch'

import {
  SPECTACLE_CAPTURE_MODES,
  SPECTACLE_RECORDING_MODES,
  type UploaderClientId,
  uploaderClientCatalog,
} from '@/lib/uploads/uploader-clients/catalog'

import type { ToolSwitches } from './tool-switches'

/** One on/off option in a tool's settings list. */
function SwitchRow({
  icon,
  label,
  checked,
  onCheckedChange,
  disabled,
}: {
  icon: ReactNode
  label: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
}) {
  const id = useId()
  return (
    <div className="flex items-center justify-between gap-3 p-3">
      <div className="flex min-w-0 items-center gap-3">
        {icon}
        <Label htmlFor={id} className="text-sm">
          {label}
        </Label>
      </div>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
      />
    </div>
  )
}

/** A desktop's logo beside its option, drawn at 20px. */
function OptionLogo({ src }: { src: string }) {
  return (
    <div className="relative h-5 w-5 shrink-0">
      {/* The label beside it names the desktop. */}
      <Image src={src} alt="" fill sizes="20px" className="object-contain" />
    </div>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  return (
    <div role="group" aria-labelledby={id} className="space-y-2">
      <p id={id} className="text-sm font-semibold">
        {title}
      </p>
      {children}
    </div>
  )
}

/** The commands the generated script checks for. */
function DependencyNotice({ commands }: { commands: string[] }) {
  return (
    <div className="flex items-start gap-3 rounded-xl border border-info/30 bg-info/5 p-3">
      <Terminal className="mt-0.5 h-4 w-4 flex-shrink-0 text-info" />
      <div className="text-sm text-muted-foreground">
        <p className="font-medium text-foreground">Required commands</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {commands.map((command) => (
            <span
              key={command}
              className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-foreground"
            >
              {command}
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

type OptionsProps<Id extends keyof ToolSwitches> = {
  value: ToolSwitches[Id]
  onChange: (value: ToolSwitches[Id]) => void
  disabled?: boolean
}

function FlameshotOptions({
  value,
  onChange,
  disabled,
}: OptionsProps<'flameshot'>) {
  return (
    <>
      <DependencyNotice
        commands={uploaderClientCatalog.flameshot.dependencies(value)}
      />
      <Group title="Environment settings">
        <div className="divide-y rounded-lg border bg-card">
          <SwitchRow
            icon={<OptionLogo src="/wayland.svg" />}
            label="Wayland clipboard support"
            checked={value.useWayland}
            onCheckedChange={(useWayland) => onChange({ ...value, useWayland })}
            disabled={disabled}
          />
          <SwitchRow
            icon={<OptionLogo src="/hyprland.svg" />}
            label="Hyprland compatibility"
            checked={value.useCompositor}
            onCheckedChange={(useCompositor) =>
              onChange({ ...value, useCompositor })
            }
            disabled={disabled}
          />
        </div>
      </Group>
    </>
  )
}

/** One choice in a radio group drawn as a bordered row. */
function RadioRow({
  value,
  children,
  className,
}: {
  value: string
  children: ReactNode
  className?: string
}) {
  const id = useId()
  return (
    <div className="flex items-center gap-2 rounded-lg border p-3">
      <RadioGroupItem value={value} id={id} />
      <label htmlFor={id} className={className ?? 'cursor-pointer text-sm'}>
        {children}
      </label>
    </div>
  )
}

function SpectacleOptions({
  value,
  onChange,
  disabled,
}: OptionsProps<'spectacle'>) {
  const recording = value.scriptType === 'recording'
  return (
    <>
      <DependencyNotice
        commands={uploaderClientCatalog.spectacle.dependencies(value)}
      />
      <Group title="Script type">
        <RadioGroup
          value={value.scriptType}
          onValueChange={(scriptType) =>
            onChange({
              ...value,
              scriptType: scriptType as typeof value.scriptType,
            })
          }
          disabled={disabled}
          className="grid grid-cols-1 gap-2 sm:grid-cols-2"
        >
          <RadioRow
            value="screenshot"
            className="flex cursor-pointer items-center gap-2 text-sm font-medium"
          >
            <Camera className="h-4 w-4" />
            Screenshot
          </RadioRow>
          <RadioRow
            value="recording"
            className="flex cursor-pointer items-center gap-2 text-sm font-medium"
          >
            <Video className="h-4 w-4" />
            Screen recording
          </RadioRow>
        </RadioGroup>
      </Group>
      {recording ? (
        <Group title="Recording mode">
          <RadioGroup
            value={value.recordingMode}
            onValueChange={(recordingMode) =>
              onChange({
                ...value,
                recordingMode: recordingMode as typeof value.recordingMode,
              })
            }
            disabled={disabled}
            className="grid grid-cols-1 gap-2"
          >
            {Object.entries(SPECTACLE_RECORDING_MODES).map(
              ([mode, { label }]) => (
                <RadioRow key={mode} value={mode}>
                  {label}
                </RadioRow>
              )
            )}
          </RadioGroup>
        </Group>
      ) : (
        <Group title="Capture mode">
          <RadioGroup
            value={value.captureMode}
            onValueChange={(captureMode) =>
              onChange({
                ...value,
                captureMode: captureMode as typeof value.captureMode,
              })
            }
            disabled={disabled}
            className="grid grid-cols-2 gap-2"
          >
            {Object.entries(SPECTACLE_CAPTURE_MODES).map(
              ([mode, { label }]) => (
                <RadioRow key={mode} value={mode}>
                  {label}
                </RadioRow>
              )
            )}
          </RadioGroup>
        </Group>
      )}
      <Group title="Environment settings">
        <div className="divide-y rounded-lg border bg-card">
          <SwitchRow
            icon={<OptionLogo src="/wayland.svg" />}
            label="Wayland clipboard support"
            checked={value.useWayland}
            onCheckedChange={(useWayland) => onChange({ ...value, useWayland })}
            disabled={disabled}
          />
          <SwitchRow
            icon={<Monitor className="h-5 w-5 shrink-0" />}
            label="Include mouse pointer"
            checked={value.includePointer}
            onCheckedChange={(includePointer) =>
              onChange({ ...value, includePointer })
            }
            disabled={disabled}
          />
        </div>
      </Group>
    </>
  )
}

const stepLink = 'text-primary underline underline-offset-4'

/** What to do in iTake before and after the download. `name` is the connection's. */
function ITakeSteps({ name }: { name: string }) {
  return (
    <ol className="list-decimal space-y-3 pl-5 text-pretty text-sm leading-relaxed marker:font-semibold marker:text-muted-foreground">
      <li>
        <a
          href="https://github.com/SerStars/iTake/releases/latest"
          target="_blank"
          rel="noopener noreferrer"
          className={`font-medium ${stepLink}`}
        >
          Install iTake
        </a>{' '}
        and open it. Allow screen recording when prompted.{' '}
        <a
          href="https://github.com/SerStars/iTake#installing"
          target="_blank"
          rel="noopener noreferrer"
          className={stepLink}
        >
          Installation help
        </a>
      </li>
      <li>
        Replacing a config? Remove its uploader in iTake first. Then open the
        downloaded <strong>.itup</strong> file and confirm{' '}
        <strong>Import</strong>.
      </li>
      <li>
        In <strong>Preferences → Uploader</strong>, select{' '}
        <strong className="break-words">Flare — {name || 'iTake'}</strong>, and
        enable <strong>Upload Automatically</strong>.
      </li>
      <li>
        Keep <strong>Auto Copy Link</strong> on to copy each share link. Allow
        Keychain access if asked on the first upload.
      </li>
    </ol>
  )
}

/**
 * A tool's own part of its form: the switches it has, or the steps it needs.
 * Nothing for a tool with neither. `name` is the connection's name, which
 * iTake lists the uploader under.
 */
export function ToolOptions({
  tool,
  name,
  switches,
  onSwitchesChange,
  disabled,
}: {
  tool: UploaderClientId
  name: string
  switches: ToolSwitches
  onSwitchesChange: (switches: ToolSwitches) => void
  disabled?: boolean
}) {
  if (tool === 'flameshot')
    return (
      <FlameshotOptions
        value={switches.flameshot}
        onChange={(flameshot) => onSwitchesChange({ ...switches, flameshot })}
        disabled={disabled}
      />
    )
  if (tool === 'spectacle')
    return (
      <SpectacleOptions
        value={switches.spectacle}
        onChange={(spectacle) => onSwitchesChange({ ...switches, spectacle })}
        disabled={disabled}
      />
    )
  if (tool === 'itake') return <ITakeSteps name={name} />
  return null
}
