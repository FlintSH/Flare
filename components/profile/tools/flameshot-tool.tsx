'use client'

import { useState } from 'react'

import { zodResolver } from '@hookform/resolvers/zod'
import { useForm, useWatch } from 'react-hook-form'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Form, FormField } from '@/components/ui/form'

import {
  type UploaderOptions,
  uploaderClients,
} from '@/lib/uploads/uploader-clients'

import { OptionLogo, SwitchOption } from './switch-option'
import { DependencyNotice, ToolRow, type UploaderToolProps } from './tool-parts'
import { useUploaderDownload } from './use-uploader-download'

const flameshot = uploaderClients.flameshot

export function FlameshotTool({
  profileId,
  compact,
  disabled,
}: UploaderToolProps) {
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const form = useForm<UploaderOptions<'flameshot'>>({
    resolver: zodResolver(flameshot.options),
    defaultValues: flameshot.defaults,
  })
  const values = {
    ...flameshot.defaults,
    ...useWatch({ control: form.control }),
  }
  const { download, isLoading } = useUploaderDownload('flameshot', {
    ready: {
      title: 'Flameshot script ready',
      description:
        'Run the downloaded script with Bash to capture and upload. Setup instructions are included in the script.',
    },
    failed: {
      title: 'Couldn’t download the Flameshot script',
      description: 'Please try again.',
    },
  })

  const dialog = (
    <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size={compact ? 'sm' : 'default'}
          disabled={disabled}
        >
          {compact ? flameshot.label : 'Download script'}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[425px]">
        <DialogHeader>
          <DialogTitle>Flameshot upload script</DialogTitle>
          <DialogDescription>
            The script includes your upload token. Keep it private.
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form
            onSubmit={form.handleSubmit(async (values) => {
              if (await download(values, profileId)) setIsDialogOpen(false)
            })}
            className="space-y-6"
          >
            <DependencyNotice commands={flameshot.dependencies(values)} />

            <div className="space-y-4">
              <h4 className="text-sm font-medium">Environment settings</h4>

              <div className="rounded-lg border glass-inset divide-y">
                <FormField
                  control={form.control}
                  name="useWayland"
                  render={({ field }) => (
                    <SwitchOption
                      icon={<OptionLogo src="/wayland.svg" alt="Wayland" />}
                      label="Wayland clipboard support"
                      checked={field.value}
                      onCheckedChange={field.onChange}
                    />
                  )}
                />

                <FormField
                  control={form.control}
                  name="useCompositor"
                  render={({ field }) => (
                    <SwitchOption
                      icon={<OptionLogo src="/hyprland.svg" alt="Hyprland" />}
                      label="Hyprland compatibility"
                      checked={field.value}
                      onCheckedChange={field.onChange}
                    />
                  )}
                />
              </div>
            </div>

            <DialogFooter>
              <div className="flex w-full justify-between">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => form.reset()}
                >
                  Reset options
                </Button>
                <Button type="submit" disabled={isLoading}>
                  {isLoading ? 'Downloading…' : 'Download script'}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
  if (compact) return dialog

  return (
    <ToolRow
      title="Flameshot"
      description="Linux. Run the downloaded script with Bash."
      action={dialog}
    />
  )
}
