import { Fragment, type ReactNode, useId } from 'react'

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

import { type ToolSwitches, hasSwitches } from './tool-switches'

/** One on/off option in a tool's settings list. */
function SwitchRow({
  icon,
  label,
  ...control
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
      <Switch id={id} {...control} />
    </div>
  )
}

/** A desktop's logo beside its option, drawn at 20px. */
function OptionLogo({ src }: { src: string }) {
  return (
    <div className="relative h-5 w-5 shrink-0">
      {/* The label beside it names the desktop. */}
      <Image src={src} alt="" fill className="object-contain" />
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

function SpectacleModes({
  value,
  onChange,
  disabled,
}: {
  value: ToolSwitches['spectacle']
  onChange: (value: ToolSwitches['spectacle']) => void
  disabled?: boolean
}) {
  const recording = value.scriptType === 'recording'
  const modes = recording ? SPECTACLE_RECORDING_MODES : SPECTACLE_CAPTURE_MODES
  return (
    <>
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
      <Group title={recording ? 'Recording mode' : 'Capture mode'}>
        <RadioGroup
          value={recording ? value.recordingMode : value.captureMode}
          onValueChange={(mode) =>
            onChange(
              recording
                ? {
                    ...value,
                    recordingMode: mode as typeof value.recordingMode,
                  }
                : { ...value, captureMode: mode as typeof value.captureMode }
            )
          }
          disabled={disabled}
          className={
            recording ? 'grid grid-cols-1 gap-2' : 'grid grid-cols-2 gap-2'
          }
        >
          {Object.entries(modes).map(([mode, { label }]) => (
            <RadioRow key={mode} value={mode}>
              {label}
            </RadioRow>
          ))}
        </RadioGroup>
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
  if (tool === 'itake') return <ITakeSteps name={name} />
  if (!hasSwitches(tool)) return null

  const { flameshot, spectacle } = switches
  const commands =
    tool === 'flameshot'
      ? uploaderClientCatalog.flameshot.dependencies(flameshot)
      : uploaderClientCatalog.spectacle.dependencies(spectacle)

  function switchProps<
    Id extends keyof ToolSwitches,
    Field extends keyof ToolSwitches[Id],
  >(id: Id, field: Field) {
    return {
      checked: switches[id][field],
      onCheckedChange: (checked: ToolSwitches[Id][Field]) =>
        onSwitchesChange({
          ...switches,
          [id]: { ...switches[id], [field]: checked },
        }),
      disabled,
    }
  }

  // Switching tools remounts the controls. The parent keeps each tool's draft.
  return (
    <Fragment key={tool}>
      <DependencyNotice commands={commands} />
      {tool === 'spectacle' && (
        <SpectacleModes
          value={spectacle}
          onChange={(spectacle) => onSwitchesChange({ ...switches, spectacle })}
          disabled={disabled}
        />
      )}
      <Group title="Environment settings">
        <div className="divide-y rounded-lg border bg-card">
          <SwitchRow
            icon={<OptionLogo src="/wayland.svg" />}
            label="Wayland clipboard support"
            {...switchProps(tool, 'useWayland')}
          />
          {tool === 'flameshot' ? (
            <SwitchRow
              icon={<OptionLogo src="/hyprland.svg" />}
              label="Hyprland compatibility"
              {...switchProps('flameshot', 'useCompositor')}
            />
          ) : (
            <SwitchRow
              icon={<Monitor className="h-5 w-5 shrink-0" />}
              label="Include mouse pointer"
              {...switchProps('spectacle', 'includePointer')}
            />
          )}
        </div>
      </Group>
    </Fragment>
  )
}
