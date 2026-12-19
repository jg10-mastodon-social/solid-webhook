export interface InboxModifiedWebhook {
  handler: 'InboxModified'
  topic: string
  callback: WebhookHandler
  actor?: string
}

export interface CommitHandlerWebhook {
  handler: 'CommitHandler'
  topic: string
  callback: WebhookHandler
  gitDir: string
  gitPack?: boolean
  actor?: string
}

export interface UpdateWebhooksWebhook {
  handler: 'UpdateWebhooks'
  topic: string
  callback: WebhookHandler
  actor?: string
}

export interface ItemListIndexerWebhook {
  handler: 'ItemListIndexer'
  topic: string
  callback: WebhookHandler
  indexUrl: string
  actor?: string
}

export interface WikiIndexerWebhook {
  handler: 'WikiIndexer'
  topic: string
  callback: WebhookHandler
  indexUrl: string
  maxDepth: number
  actor?: string
}

export interface RouteInboxWebhook {
  handler: 'RouteInbox'
  topic: string
  callback: WebhookHandler
  actor?: string
}

export type WebhookRegistration =
  | InboxModifiedWebhook
  | CommitHandlerWebhook
  | UpdateWebhooksWebhook
  | ItemListIndexerWebhook
  | WikiIndexerWebhook
  | RouteInboxWebhook

export interface SubscriptionInfo {
  id: string
  receiveFrom: string
  topic: string
}

export interface TrackedSubscription {
  id: string
  receiveFrom: string
  topic: string
  status: 'active' | 'failed' | 'renewing'
  error?: string
  createdAt?: Date
  endAt?: Date
}

export interface WebhookEvent {
  type: 'Add' | 'Remove' | 'Update'
  object: string
  topic: string
  raw: unknown
}

export type SolidFetch = (
  url: string | URL | Request,
  init?: RequestInit
) => Promise<Response>

export interface HandlerContext {
  registrations?: WebhookRegistration[]
  subscriptions?: TrackedSubscription[]
  repoStatus?: RepoSetupStatus[]
  sendToUrl?: string
  handlerBaseUrl?: string
  handlers?: Record<string, WebhookHandler>
  whitelistedIssuers?: string[]
  inboxPageSize?: number
  gitPack?: boolean
}

export interface RepoSetupStatus {
  topic: string
  gitDir: string
  status: 'ready' | 'created' | 'error'
  error?: string
  at: string
}

export type WebhookHandler = (
  event: WebhookEvent,
  fetch: SolidFetch,
  context?: HandlerContext
) => void | Promise<void>

export interface Config {
  webId: string
  issuer: string
  baseUrl: string
  webhookEndpoint: string
  port: number
  sendToUrl: string
  whitelistedIssuers?: string[]
  webhookConfigUrl: string
  handlerBaseUrl: string
  adminWebId: string
  skolemizeBase?: string
  inboxPageSize?: number
}

export interface InboxCollection {
  id: string
  type: string
  first?: string
  last?: string
  totalItems?: number
}

export interface InboxPage {
  id: string
  type: string
  partOf: string
  next?: string
  prev?: string
  items?: string[]
  orderedItems?: unknown[]
}

export interface ActivityStreamsObject {
  type: string | string[]
  id?: string
  actor?: string | string[]
  object?: unknown
  [key: string]: unknown
}

export interface PageInfo {
  itemCount: number
  isFull: boolean
}

declare module 'koa' {
  interface DefaultState {
    webId?: string
    clientId?: string
  }
  interface DefaultContext {
    registrations?: WebhookRegistration[]
    subscriptions?: TrackedSubscription[]
    repoStatus?: RepoSetupStatus[]
    sendToUrl?: string
    handlerBaseUrl?: string
    whitelistedIssuers?: string[]
    inboxPageSize?: number
    gitPack?: boolean
  }
}
