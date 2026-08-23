import { createHmac } from 'crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { verifyHandshakeToken, verifyMetaWebhookSignature } from '@/lib/whatsapp/webhook-signature'

/**
 * The webhook signature check is the only thing standing between Meta's servers
 * and anyone who learns the callback URL. A hole here means fabricated customer
 * messages appearing in the owner's inbox, which he then acts on.
 */

const SECRET = 'test-app-secret-value'

function sign(body: string, secret = SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
}

afterEach(() => {
  delete process.env.META_APP_SECRET
})

describe('verifyMetaWebhookSignature', () => {
  it('accepts a correctly signed body', () => {
    process.env.META_APP_SECRET = SECRET
    const body = '{"object":"whatsapp_business_account","entry":[]}'
    expect(verifyMetaWebhookSignature(body, sign(body))).toBe(true)
  })

  /**
   * The critical case. An earlier version of this code in the upstream project
   * logged a warning and returned true when the secret was absent, which meant
   * one forgotten environment variable left a fully spoofable public endpoint.
   */
  it('fails closed when META_APP_SECRET is not configured', () => {
    const body = '{"entry":[]}'
    expect(verifyMetaWebhookSignature(body, sign(body))).toBe(false)
  })

  it('rejects a body that was altered after signing', () => {
    process.env.META_APP_SECRET = SECRET
    const signature = sign('{"amount":100}')
    expect(verifyMetaWebhookSignature('{"amount":999}', signature)).toBe(false)
  })

  it('rejects a signature made with a different secret', () => {
    process.env.META_APP_SECRET = SECRET
    const body = '{"entry":[]}'
    expect(verifyMetaWebhookSignature(body, sign(body, 'attacker-secret'))).toBe(false)
  })

  it('rejects a missing or malformed signature header', () => {
    process.env.META_APP_SECRET = SECRET
    const body = '{"entry":[]}'
    expect(verifyMetaWebhookSignature(body, null)).toBe(false)
    expect(verifyMetaWebhookSignature(body, '')).toBe(false)
    // Correct digest, but without the algorithm prefix Meta always sends.
    expect(verifyMetaWebhookSignature(body, sign(body).replace('sha256=', ''))).toBe(false)
    expect(verifyMetaWebhookSignature(body, 'sha1=abc123')).toBe(false)
  })

  it('is sensitive to whitespace, which is why the raw body must be hashed', () => {
    process.env.META_APP_SECRET = SECRET
    const raw = '{"a":1,"b":2}'
    const signature = sign(raw)
    expect(verifyMetaWebhookSignature(raw, signature)).toBe(true)
    // What JSON.parse + JSON.stringify would produce for the same object. This
    // is the mistake the route avoids by reading request.text() first.
    expect(verifyMetaWebhookSignature('{"a": 1, "b": 2}', signature)).toBe(false)
  })
})

describe('verifyHandshakeToken', () => {
  it('accepts an exact match', () => {
    expect(verifyHandshakeToken('shared-token', 'shared-token')).toBe(true)
  })

  it('rejects a mismatch, a prefix, and anything absent', () => {
    expect(verifyHandshakeToken('shared-token', 'other-token')).toBe(false)
    // A prefix must fail — otherwise the handshake leaks the token one character
    // at a time to anyone willing to guess.
    expect(verifyHandshakeToken('shared', 'shared-token')).toBe(false)
    expect(verifyHandshakeToken('shared-token-extra', 'shared-token')).toBe(false)
    expect(verifyHandshakeToken(null, 'shared-token')).toBe(false)
    expect(verifyHandshakeToken('shared-token', null)).toBe(false)
    expect(verifyHandshakeToken(null, null)).toBe(false)
  })
})
