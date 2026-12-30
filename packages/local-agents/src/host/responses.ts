import type { ErrorResponse } from '@fishball-desktop/contract'

// Transcripts can hold secrets, so no answer may be cached.
const HEADERS = { 'cache-control': 'no-store' }

/** The client sent a cursor or token we did not make, or one for content that has since been rewritten. */
export class BadRequestError extends Error {
  constructor() {
    super('bad request')
    this.name = 'BadRequestError'
  }
}

export const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: HEADERS })

export const failure = (status: number, code: ErrorResponse['code']): Response => json({ code } satisfies ErrorResponse, status)
