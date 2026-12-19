import { Parser, Store } from 'n3'
import type { Config, WebhookRegistration } from './types/index.js'

export interface ParsedWebhook {
  topic: string
  handler: string
  actor?: string
  gitDir?: string
  indexUrl?: string
  maxDepth?: number
  gitPack?: boolean
}

export function loadConfig(): Config {
  const baseUrl = process.env.BASE_URL

  if (!baseUrl) {
    throw new Error('BASE_URL is required')
  }

  const webId = process.env.WEBID || `${baseUrl}/webid`
  const issuer = process.env.ISSUER || baseUrl
  const whitelistedIssuersStr = process.env.WHITELISTED_ISSUERS
  const webhookConfigUrl = process.env.WEBHOOK_CONFIG_URL
  const handlerBaseUrl = process.env.HANDLER_BASE_URL

  if (!webhookConfigUrl) {
    throw new Error('WEBHOOK_CONFIG_URL is required')
  }
  if (!handlerBaseUrl) {
    throw new Error('HANDLER_BASE_URL is required')
  }

  const webhookEndpoint = process.env.WEBHOOK_ENDPOINT || '/webhook'
  const port = parseInt(process.env.PORT || '8081', 10)
  const sendToUrl = process.env.SEND_TO_URL || `${baseUrl}${webhookEndpoint}`
  const adminWebId = process.env.ADMIN_WEBID || ''
  const inboxPageSize = process.env.INBOX_PAGE_SIZE
    ? parseInt(process.env.INBOX_PAGE_SIZE, 10)
    : undefined

  const whitelistedIssuers = whitelistedIssuersStr
    ? whitelistedIssuersStr.split(',').map((s) => s.trim())
    : []

  return {
    webId,
    issuer,
    baseUrl,
    webhookEndpoint,
    port,
    sendToUrl,
    whitelistedIssuers,
    webhookConfigUrl,
    handlerBaseUrl,
    adminWebId,
    inboxPageSize,
  }
}

export async function parseWebhooksFromRDF(
  rdfContent: string,
  handlerBaseUrl: string,
  baseIri?: string
): Promise<ParsedWebhook[]> {
  if (!rdfContent.trim()) {
    return []
  }

  const parser = baseIri === undefined ? new Parser() : new Parser({ baseIRI: baseIri })
  const store = new Store()
  
  return new Promise((resolve, reject) => {
    parser.parse(rdfContent, (error, quad, prefixes) => {
      if (error) {
        reject(new Error(`RDF parse error: ${error.message}`))
        return
      }
      if (quad) {
        store.addQuad(quad)
      } else {
        const webhooks: ParsedWebhook[] = []
        const webhookQuads = store.getQuads(null, null, null, null)
        const typePredicate = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'
        const webHookType = `${handlerBaseUrl}WebHook`
        const topicPredicate = `${handlerBaseUrl}topic`
        const handlerPredicate = `${handlerBaseUrl}handler`
        const actorPredicate = `${handlerBaseUrl}actor`
        const gitDirPredicate = `${handlerBaseUrl}gitDir`
        const indexUrlPredicate = `${handlerBaseUrl}indexUrl`
        const maxDepthPredicate = `${handlerBaseUrl}maxDepth`
        const gitPackPredicate = `${handlerBaseUrl}gitPack`
        
        for (const quad of webhookQuads) {
          if (
            quad.predicate.value === typePredicate &&
            quad.object.value === webHookType
          ) {
            const webhookUri = quad.subject.value
            const topicQuads = store.getQuads(webhookUri, topicPredicate, null, null)
            const handlerQuads = store.getQuads(webhookUri, handlerPredicate, null, null)
            const actorQuads = store.getQuads(webhookUri, actorPredicate, null, null)
            const gitDirQuads = store.getQuads(webhookUri, gitDirPredicate, null, null)
            const indexUrlQuads = store.getQuads(webhookUri, indexUrlPredicate, null, null)
            const maxDepthQuads = store.getQuads(webhookUri, maxDepthPredicate, null, null)
            const gitPackQuads = store.getQuads(webhookUri, gitPackPredicate, null, null)

            if (topicQuads.length > 0 && handlerQuads.length > 0) {
              const topic = topicQuads[0].object.value
              const handlerUri = handlerQuads[0].object.value
              const hashIndex = handlerUri.lastIndexOf('#')
              const handlerName = hashIndex !== -1 ? handlerUri.slice(hashIndex + 1) : handlerUri
              const actor = actorQuads.length > 0 ? actorQuads[0].object.value : undefined
              const gitDir = gitDirQuads.length > 0 ? gitDirQuads[0].object.value : undefined
              const indexUrl = indexUrlQuads.length > 0 ? indexUrlQuads[0].object.value : undefined
              const maxDepth = maxDepthQuads.length > 0 ? Number(maxDepthQuads[0].object.value) : undefined
              let gitPack: boolean | undefined
              if (gitPackQuads.length > 0) {
                const gitPackValue = gitPackQuads[0].object.value
                if (gitPackValue === 'true') {
                  gitPack = true
                } else if (gitPackValue === 'false') {
                  gitPack = false
                } else {
                  reject(new Error('CommitHandler :gitPack must be a boolean (true or false)'))
                  return
                }
              }

              webhooks.push({ topic, handler: handlerName, actor, gitDir, indexUrl, maxDepth, gitPack })
            }
          }
        }
        resolve(webhooks)
      }
    })
  })
}

export function createWebhookRegistrations(
  parsedWebhooks: ParsedWebhook[],
  handlers: Record<string, (event: import('./types/index.js').WebhookEvent) => void | Promise<void>>
): import('./types/index.js').WebhookRegistration[] {
  return parsedWebhooks.map((pw) => {
    if (pw.handler === 'InboxModified') {
      return {
        handler: 'InboxModified' as const,
        topic: pw.topic,
        callback: handlers[pw.handler] || (() => { throw new Error(`Unknown handler: ${pw.handler}`) }),
        actor: pw.actor,
      }
    }
    if (pw.handler === 'UpdateWebhooks') {
      return {
        handler: 'UpdateWebhooks' as const,
        topic: pw.topic,
        callback: handlers[pw.handler] || (() => { throw new Error(`Unknown handler: ${pw.handler}`) }),
        actor: pw.actor,
      }
    }
    if (pw.handler === 'ItemListIndexer') {
      if (!pw.indexUrl) {
        throw new Error("ItemListIndexer webhook is missing required :indexUrl")
      }
      return {
        handler: 'ItemListIndexer' as const,
        topic: pw.topic,
        callback: handlers[pw.handler] || (() => { throw new Error(`Unknown handler: ${pw.handler}`) }),
        indexUrl: pw.indexUrl,
        actor: pw.actor,
      }
    }
    if (pw.handler === 'CommitHandler') {
      if (!pw.gitDir) {
        throw new Error("CommitHandler webhook is missing required :gitDir")
      }
      return {
        handler: 'CommitHandler' as const,
        topic: pw.topic,
        callback: handlers[pw.handler] || (() => { throw new Error(`Unknown handler: ${pw.handler}`) }),
        gitDir: pw.gitDir,
        gitPack: pw.gitPack ?? false,
        actor: pw.actor,
      }
    }
    if (pw.handler === 'WikiIndexer') {
      if (!pw.indexUrl) {
        throw new Error("WikiIndexer webhook is missing required :indexUrl")
      }
      const maxDepth = pw.maxDepth ?? 1
      if (!Number.isInteger(maxDepth) || maxDepth < 0) {
        throw new Error('WikiIndexer :maxDepth must be a non-negative integer')
      }
      return {
        handler: 'WikiIndexer' as const,
        topic: pw.topic,
        callback: handlers[pw.handler] || (() => { throw new Error(`Unknown handler: ${pw.handler}`) }),
        indexUrl: pw.indexUrl,
        maxDepth,
        actor: pw.actor,
      }
    }
    if (pw.handler === 'RouteInbox') {
      return {
        handler: 'RouteInbox' as const,
        topic: pw.topic,
        callback: handlers[pw.handler] || (() => { throw new Error(`Unknown handler: ${pw.handler}`) }),
        actor: pw.actor,
      }
    }
    throw new Error(`Unknown handler: ${pw.handler}`)
  })
}
