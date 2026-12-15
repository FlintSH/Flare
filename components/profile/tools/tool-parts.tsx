import { Terminal } from 'lucide-react'

/** The commands the generated script checks for. */
export function DependencyNotice({ commands }: { commands: string[] }) {
  return (
    <div className="flex items-start gap-3 rounded-xl border border-info/30 bg-info/5 p-3">
      <Terminal
        className="mt-0.5 h-4 w-4 flex-shrink-0 text-info"
        aria-hidden="true"
      />
      <div className="space-y-1">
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
    </div>
  )
}
