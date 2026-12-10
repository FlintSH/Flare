'use client'

import { Copy, Eye, EyeOff } from 'lucide-react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { useToast } from '@/hooks/use-toast'
import { useUploadToken } from '@/hooks/use-upload-token'

/**
 * The account-wide upload token: show, copy and replace. Tools set up before
 * each had a connection of its own still upload with it.
 */
export function UploadToken() {
  const {
    uploadToken,
    isLoadingToken,
    showToken,
    setShowToken,
    handleLoadToken,
    handleRefreshToken,
  } = useUploadToken()
  const { toast } = useToast()

  const copyToken = async () => {
    if (!uploadToken) return
    try {
      await navigator.clipboard.writeText(uploadToken)
      toast({ title: 'Upload token copied' })
    } catch {
      toast({
        title: 'Couldn’t copy token',
        description: 'Show the token and copy it manually.',
        variant: 'destructive',
      })
    }
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="upload-token">Account upload token</Label>
        <p className="text-pretty text-sm text-muted-foreground">
          Configs and scripts that are not in the list above upload with this
          token.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative min-w-0 flex-1">
            <Input
              id="upload-token"
              value={uploadToken || ''}
              readOnly
              type={showToken ? 'text' : 'password'}
              className="pr-12"
              placeholder={isLoadingToken ? 'Loading token…' : undefined}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="absolute right-2 top-1/2 -translate-y-1/2 h-6 px-2"
              onClick={() => setShowToken(!showToken)}
              aria-label={showToken ? 'Hide upload token' : 'Show upload token'}
              aria-pressed={showToken}
              disabled={isLoadingToken || !uploadToken}
            >
              {showToken ? (
                <EyeOff className="h-4 w-4" />
              ) : (
                <Eye className="h-4 w-4" />
              )}
            </Button>
          </div>
          <Button
            variant="outline"
            onClick={copyToken}
            disabled={isLoadingToken || !uploadToken}
          >
            <Copy />
            Copy token
          </Button>
        </div>
        {!isLoadingToken && !uploadToken && (
          <div className="flex flex-wrap items-center gap-3">
            <p role="alert" className="text-sm text-destructive">
              Could not load your upload token.
            </p>
            <Button variant="outline" size="sm" onClick={handleLoadToken}>
              Retry
            </Button>
          </div>
        )}
      </div>
      <div className="border-t pt-4">
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              variant="outline"
              className="shrink-0"
              disabled={isLoadingToken || !uploadToken}
            >
              Replace token
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Replace your upload token?</AlertDialogTitle>
              <AlertDialogDescription>
                Tools set up with the current token stop uploading until you
                connect them again or paste in the new token. The connections in
                the list keep working.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={handleRefreshToken}>
                Replace token
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </div>
  )
}
