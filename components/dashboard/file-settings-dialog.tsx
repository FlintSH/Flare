'use client'

import { useState } from 'react'

import { Eye, EyeOff } from 'lucide-react'

import {
  type FileSettingsForm,
  type VisibilityChoice,
  fileSettingsChanges,
  fileSettingsForm,
} from '@/components/dashboard/user-list-utils'
import { filePasswordFieldProps } from '@/components/file/file-password-field'
import { FilePasswordHint } from '@/components/file/file-password-hint'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

import type { AccountFile, FileSettings } from '@/lib/files/manage'
import { filePasswordHint } from '@/lib/files/password-policy'

interface FileSettingsDialogProps {
  file: AccountFile | null
  isOpen: boolean
  onClose: () => void
  onSave: (changes: FileSettings) => Promise<void>
}

export function FileSettingsDialog({
  file,
  isOpen,
  onClose,
  onSave,
}: FileSettingsDialogProps) {
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>File settings</DialogTitle>
          <DialogDescription className="break-words">
            Update visibility and password protection for{' '}
            <span className="font-medium text-foreground">{file?.name}</span>.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted only while the dialog is open, so each opening starts
            from the file. */}
        {file && (
          <FileSettingsFields
            key={file.id}
            file={file}
            onClose={onClose}
            onSave={onSave}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function FileSettingsFields({
  file,
  onClose,
  onSave,
}: Omit<FileSettingsDialogProps, 'file' | 'isOpen'> & { file: AccountFile }) {
  const [form, setForm] = useState(() => fileSettingsForm(file))
  const [isSubmitting, setIsSubmitting] = useState(false)
  const { visibility, password, removePassword } = form
  const isProtected = file.visibility === 'PROTECTED'
  const changes = fileSettingsChanges(file, form)
  const canSave =
    Object.keys(changes).length > 0 && !(password && filePasswordHint(password))
  const edit = (change: Partial<FileSettingsForm>) =>
    setForm({ ...form, ...change })

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!canSave) return
    setIsSubmitting(true)
    try {
      await onSave(changes)
      onClose()
    } catch (error) {
      console.error('Error saving file settings:', error)
    }
    setIsSubmitting(false)
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div className="grid gap-4">
        <div className="space-y-2">
          <Label htmlFor="visibility">Visibility</Label>
          <Select
            value={visibility}
            onValueChange={(value: VisibilityChoice) =>
              edit({ visibility: value })
            }
          >
            <SelectTrigger id="visibility">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {isProtected && (
                <SelectItem value="KEEP">Keep current visibility</SelectItem>
              )}
              <SelectItem value="PUBLIC">
                <div className="flex items-center gap-2">
                  <Eye className="h-4 w-4" />
                  Public
                </div>
              </SelectItem>
              <SelectItem value="PRIVATE">
                <div className="flex items-center gap-2">
                  <EyeOff className="h-4 w-4" />
                  Private
                </div>
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="password-protection">
            {isProtected ? 'New password' : 'Password protection'}
          </Label>
          <Input
            id="password-protection"
            type="password"
            autoComplete="new-password"
            value={password}
            disabled={removePassword}
            onChange={(e) => edit({ password: e.target.value })}
            placeholder={
              removePassword
                ? 'The password is removed when you save'
                : isProtected
                  ? 'Leave empty to keep the current password'
                  : 'Leave empty for no password'
            }
            {...filePasswordFieldProps('password-protection-hint', password)}
          />
          <FilePasswordHint id="password-protection-hint" password={password} />
          {isProtected && (
            <div className="flex items-center justify-between gap-4 pt-1">
              <Label htmlFor="remove-password">Remove password</Label>
              <Switch
                id="remove-password"
                checked={removePassword}
                onCheckedChange={(checked) =>
                  edit({ removePassword: checked, password: '' })
                }
              />
            </div>
          )}
        </div>
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={isSubmitting}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={isSubmitting || !canSave}>
          {isSubmitting ? 'Saving…' : 'Save changes'}
        </Button>
      </DialogFooter>
    </form>
  )
}
