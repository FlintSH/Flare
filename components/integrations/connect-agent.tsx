'use client'

import { type ReactNode, useId, useState } from 'react'

import { ChevronDown, ExternalLink, Info } from 'lucide-react'

import {
  formDialogBodyClassName,
  formDialogFooterClassName,
} from '@/components/shared/form-styles'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

import {
  AGENT_CLIENTS,
  type AgentClient,
  type AgentClientId,
  type AgentLink,
  type AgentSetup,
  type AgentSnippet,
  agentClient,
  outOfReach,
} from '@/lib/mcp/clients'
import { cn } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { ChipRadio } from './chip-radio'
import { CopyButton } from './copy-button'
import { type DialogState, useCloseGuard } from './secret-dialog'

/** Copying the endpoint grants no access. Clients can also be set up by hand. */
export function ConnectAgent({
  url,
  dialog,
  unsaved,
  lead,
}: {
  /** The MCP endpoint clients connect to. */
  url: string
  dialog: DialogState
  /** The dialog's other forms hold something that closing would lose. */
  unsaved: boolean
  /** What the dialog shows above the steps: its choice of what to connect. */
  lead?: ReactNode
}) {
  const id = useId()
  const [manual, setManual] = useState(false)
  const [clientId, setClientId] = useState<AgentClientId>(AGENT_CLIENTS[0].id)
  const client = agentClient(clientId)
  useCloseGuard(dialog, { unsaved })

  if (!manual)
    return <ServerLink url={url} lead={lead} onManual={() => setManual(true)} />

  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>New connection</DialogTitle>
        <DialogDescription className="max-sm:[@media(max-height:640px)]:sr-only">
          Add this server to your client, then sign in from your browser.
        </DialogDescription>
      </DialogHeader>
      <div className="flex min-h-0 flex-1 flex-col">
        <div ref={scrollFadeRef} className={formDialogBodyClassName}>
          <div
            className={
              lead
                ? 'grid grid-cols-[43%_1fr] gap-2 sm:block sm:space-y-5'
                : undefined
            }
          >
            {lead}
            <div className="min-w-0 sm:space-y-2">
              <p
                id={`${id}-client`}
                className="sr-only text-sm font-medium leading-none sm:not-sr-only"
              >
                Client
              </p>
              <ChipRadio
                compact
                labelledBy={`${id}-client`}
                value={clientId}
                onValueChange={(value) => setClientId(value as AgentClientId)}
                options={AGENT_CLIENTS.map((candidate) => ({
                  value: candidate.id,
                  label: candidate.label,
                }))}
              />
            </div>
          </div>
          <ClientSteps key={client.id} client={client} url={url} />
        </div>
        <DialogFooter
          className={cn(formDialogFooterClassName, 'sm:justify-between')}
        >
          <Button
            type="button"
            variant="outline"
            onClick={() => setManual(false)}
          >
            Back
          </Button>
        </DialogFooter>
      </div>
    </>
  )
}

function ClientSteps({ client, url }: { client: AgentClient; url: string }) {
  const blocked = outOfReach(client, url)
  if (blocked)
    return (
      <Alert variant="info" role="status">
        <Info aria-hidden="true" />
        <AlertDescription>{blocked}</AlertDescription>
      </Alert>
    )
  return <SetupSteps setup={client.signIn(url)} />
}

function ServerLink({
  url,
  lead,
  onManual,
}: {
  url: string
  lead?: ReactNode
  onManual: () => void
}) {
  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>New connection</DialogTitle>
      </DialogHeader>
      <div ref={scrollFadeRef} className={formDialogBodyClassName}>
        {lead && <div>{lead}</div>}
        <div className="space-y-2">
          <DialogDescription className="text-pretty text-foreground">
            Ask your agent to add this MCP server. You approve access in Flare.
          </DialogDescription>
          <code className="block select-all rounded-lg border bg-background px-3 py-2.5 text-sm [overflow-wrap:anywhere]">
            {url}
          </code>
        </div>
      </div>
      <DialogFooter className="shrink-0 sm:justify-between">
        <Button type="button" variant="ghost" onClick={onManual}>
          Manual setup
        </Button>
        <CopyButton
          name="MCP server link"
          label="Copy link"
          value={url}
          variant="default"
        />
      </DialogFooter>
    </>
  )
}

/**
 * A step's sentence, with the code it marks in backticks set as code and
 * kept on one line, so a flag is not split at its hyphens.
 */
function Prose({ text }: { text: string }) {
  return text.split('`').map((part, index) =>
    index % 2 ? (
      <code
        key={index}
        className="whitespace-nowrap rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]"
      >
        {part}
      </code>
    ) : (
      part
    )
  )
}

/** A command's words and the spaces between, each with where it starts. */
function words(code: string) {
  let at = 0
  return code.split(/(\s+)/).map((part, index) => {
    const word = { part, at, space: index % 2 === 1 }
    at += part.length
    return word
  })
}

/** One thing to copy: a command, a file's contents, or a single value. */
export function Snippet({
  snippet,
  name,
  titled = false,
}: {
  snippet: AgentSnippet
  /** What the copy button copies, for its accessible name. */
  name: string
  /** Show where it goes; a step's own sentence already says. */
  titled?: boolean
}) {
  const file = snippet.language === 'json'
  return (
    <div className="space-y-1.5">
      {titled && (
        <div className="space-y-0.5 text-xs">
          <p className="font-medium">{snippet.title}</p>
          {snippet.note && (
            <p className="text-pretty text-muted-foreground">
              <Prose text={snippet.note} />
            </p>
          )}
        </div>
      )}
      <div className="flex items-start gap-1 rounded-lg border bg-background p-1.5 pl-3">
        {/* Long lines wrap rather than scroll, so a token is never cut off
            at the edge. The auto margin centres one line beside the copy
            button, which is taller on touch screens. */}
        <pre
          className={cn(
            'my-auto min-w-0 flex-1 whitespace-pre-wrap py-1.5 font-mono text-xs leading-relaxed',
            // A file keeps each value on its key's line and breaks at the
            // edge, so its indentation never ends up on a line of its own.
            file && 'break-all'
          )}
        >
          {/* In a command each word moves to the next line whole, so a flag
              is never split at one of its hyphens; only a word longer than a
              line, such as the token, breaks inside. */}
          {file
            ? snippet.code
            : words(snippet.code).map(({ part, at, space }) =>
                space ? (
                  part
                ) : (
                  <span
                    key={at}
                    className="inline-block max-w-full [overflow-wrap:anywhere]"
                  >
                    {part}
                  </span>
                )
              )}
        </pre>
        <CopyButton
          value={snippet.code}
          name={name}
          variant="ghost"
          className="h-8 w-8 shrink-0"
        />
      </div>
    </div>
  )
}

/** A one-click install, or its link to open on the computer the client runs on. */
function InstallLink({ link }: { link: AgentLink }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button asChild>
        <a href={link.href} rel="noreferrer">
          <ExternalLink aria-hidden="true" />
          {link.label}
        </a>
      </Button>
      <CopyButton value={link.href} name="install link" label="Copy link" />
    </div>
  )
}

/** A client's steps, then the other ways to do the same. */
function SetupSteps({ setup }: { setup: AgentSetup }) {
  const { steps, snippets, links } = setup
  // What no step uses is another way to do the same.
  const others = snippets.filter(
    (candidate) => !steps.some((step) => step.snippet === candidate.id)
  )
  return (
    <>
      <ol className="space-y-4">
        {steps.map((step, index) => {
          const snippet = snippets.find(({ id }) => id === step.snippet)
          const link = links.find(({ id }) => id === step.link)
          return (
            <li key={step.text} className="flex gap-3">
              <span
                aria-hidden="true"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border bg-muted/30 text-xs font-medium text-muted-foreground"
              >
                {index + 1}
              </span>
              <div
                className={cn(
                  'min-w-0 flex-1 space-y-2',
                  snippet && 'max-sm:[&>div]:-ml-9'
                )}
              >
                <p className="text-pretty text-sm leading-6">
                  <Prose text={step.text} />
                </p>
                {snippet && (
                  <Snippet
                    snippet={snippet}
                    name={
                      snippet.language !== 'shell'
                        ? snippet.title
                        : `the command for step ${index + 1}`
                    }
                  />
                )}
                {link && <InstallLink link={link} />}
              </div>
            </li>
          )
        })}
      </ol>
      {others.length > 0 && (
        <Collapsible className="rounded-xl border bg-muted/30">
          <CollapsibleTrigger className="group flex w-full items-center justify-between gap-3 rounded-xl p-4 text-left text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
            Other ways to set it up
            <ChevronDown
              className="h-4 w-4 shrink-0 transition-transform group-data-[state=open]:rotate-180"
              aria-hidden="true"
            />
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-4 px-4 pb-4">
            {others.map((other) => (
              <Snippet
                key={other.id}
                snippet={other}
                name={other.title}
                titled
              />
            ))}
          </CollapsibleContent>
        </Collapsible>
      )}
    </>
  )
}
