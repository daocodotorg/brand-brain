import AgentBrief from './AgentBrief'
import { QuickDialog } from './QuickDialog'
import type { PageProps } from './shared'

export default function AskDialog({ p, close }: { p: PageProps; close: () => void }) {
  return (
    <QuickDialog
      className="ask-dialog bb"
      label="Ask an agent"
      brand={p.brand.name}
      closeLabel="Close agent brief"
      close={close}
    >
      {p.actor.role === 'viewer' ? (
        <p className="muted" tabIndex={-1}>
          Only owners and editors can send tasks.
        </p>
      ) : (
        <AgentBrief p={p} close={close} />
      )}
    </QuickDialog>
  )
}
