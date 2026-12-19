import { createHmac, sign } from 'node:crypto'

export function signStripeWebhook(raw: string, signingSecret: string, timestampSec = Math.floor(Date.now() / 1000)) {
  const sig = createHmac('sha256', signingSecret).update(`${timestampSec}.${raw}`).digest('hex')
  return {
    'Content-Type': 'application/json',
    'Stripe-Signature': `t=${timestampSec},v1=${sig}`,
  }
}

export function signDodoWebhook(
  raw: string,
  signingSecret: string,
  eventId: string,
  timestampSec = Math.floor(Date.now() / 1000),
) {
  const keyBytes = Buffer.from(signingSecret.replace(/^whsec_/, ''), 'base64')
  const sig = createHmac('sha256', keyBytes).update(`${eventId}.${timestampSec}.${raw}`).digest('base64')
  return {
    'Content-Type': 'application/json',
    'webhook-id': eventId,
    'webhook-timestamp': String(timestampSec),
    'webhook-signature': `v1,${sig}`,
  }
}

export function signWaffoWebhook(raw: string, privateKeyPem: string, timestampMs = Date.now()) {
  const sig = sign('RSA-SHA256', Buffer.from(`${timestampMs}.${raw}`), privateKeyPem).toString('base64')
  return {
    'Content-Type': 'application/json',
    'X-Waffo-Signature': `t=${timestampMs},v1=${sig}`,
  }
}
