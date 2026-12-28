import type { Transporter } from 'nodemailer'
import type SMTPTransport from 'nodemailer/lib/smtp-transport'

import type { EmailConfig } from './schema'
import type { RenderedEmail } from './templates'

const SMTP_TIMEOUT_MS = 15_000
const CONNECTION_CODES = new Set([
  'ECONNECTION',
  'ESOCKET',
  'ECONNREFUSED',
  'EDNS',
])

const mailFailure = (error: unknown) =>
  (error ?? {}) as { code?: string; responseCode?: number }

const inRange = (code: number | undefined, min: number, max: number) =>
  typeof code === 'number' && code >= min && code <= max

interface OutgoingEmail extends RenderedEmail {
  recipient: string
  messageId?: string
}

/** Only this error type may carry an already-sanitized message across API layers. */
export class MailDeliveryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MailDeliveryError'
  }
}

/** Provider responses may echo credentials or message contents; expose categories only. */
export function describeMailError(error: unknown): string {
  if (error instanceof MailDeliveryError) return error.message
  const { code, responseCode } = mailFailure(error)
  if (code === 'EAUTH')
    return 'SMTP authentication failed. Check the username and password.'
  if (code === 'ETIMEDOUT') return 'The SMTP server timed out.'
  if (code && CONNECTION_CODES.has(code))
    return 'Could not connect securely to the SMTP server. Check the host, port, and connection security.'
  if (code === 'ETLS' || code?.includes('CERT'))
    return 'The SMTP TLS handshake failed. Check connection security and the trusted certificate.'
  if (inRange(responseCode, 500, 599))
    return `The SMTP server rejected the message (${responseCode}). Check sender and recipient settings.`
  if (inRange(responseCode, 400, 499))
    return `The SMTP server temporarily refused the message (${responseCode}).`
  return 'Email delivery failed. Check the SMTP settings and encryption key.'
}

export function isPermanentMailError(error: unknown): boolean {
  const { code, responseCode } = mailFailure(error)
  return code === 'EAUTH' || inRange(responseCode, 500, 599)
}

async function withSmtpTransport<T>(
  { smtp }: EmailConfig,
  run: (transport: Transporter<SMTPTransport.SentMessageInfo>) => Promise<T>
): Promise<T> {
  const { default: nodemailer } = await import('nodemailer')
  const options: SMTPTransport.Options = {
    host: smtp.host,
    port: smtp.port,
    secure: smtp.security === 'tls',
    requireTLS: smtp.security === 'starttls',
    ignoreTLS: smtp.security === 'none',
    auth: smtp.authentication
      ? { user: smtp.username, pass: smtp.password }
      : undefined,
    tls: {
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
      ...(smtp.ca ? { ca: smtp.ca } : {}),
    },
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: SMTP_TIMEOUT_MS,
    dnsTimeout: SMTP_TIMEOUT_MS,
    disableFileAccess: true,
    disableUrlAccess: true,
  }
  const transport = nodemailer.createTransport(options)
  try {
    return await run(transport)
  } finally {
    transport.close()
  }
}

export async function verifySmtp(config: EmailConfig): Promise<void> {
  await withSmtpTransport(config, (transport) => transport.verify())
}

export async function sendMail(
  config: EmailConfig,
  message: OutgoingEmail
): Promise<void> {
  if (!config.enabled) throw new Error('Email delivery is disabled.')
  await withSmtpTransport(config, async (transport) => {
    const result = await transport.sendMail({
      from: {
        name: config.fromName || config.branding.instanceName || 'Flare',
        address: config.fromAddress,
      },
      to: { name: '', address: message.recipient },
      replyTo: config.replyTo
        ? { name: '', address: config.replyTo }
        : undefined,
      subject: message.subject,
      text: message.text,
      html: message.html,
      messageId: message.messageId,
      disableFileAccess: true,
      disableUrlAccess: true,
    })
    if (!result.accepted.length) {
      throw Object.assign(new Error('SMTP recipient rejected.'), {
        responseCode: 550,
      })
    }
  })
}
