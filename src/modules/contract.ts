// A contract describes data. Only the application may register handlers.
// Neither a descriptor nor a proposal grants access to a brand.
export type ModuleContract = {
  contract: 'brain.contract/1'
  id: string
  accepts: readonly string[]
  emits: readonly string[]
}
export type ModuleProposal<Payload> = {
  contract: 'brain.module/1'
  module: string
  brandId: string
  installationId: string
  requestId: string
  operation: string
  payload: Payload
}
