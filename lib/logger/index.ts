import pino, { Logger as PinoLogger } from 'pino'

type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace'

const defaultLevel: LogLevel =
  (process.env.LOG_LEVEL as LogLevel) ||
  (process.env.NODE_ENV === 'development' ? 'debug' : 'info')

const REDACTED_FIELDS = [
  'password',
  'token',
  'authorization',
  'sessionId',
  'apiKey',
  'secret',
]

const baseLogger = pino({
  level: defaultLevel,
  formatters: {
    level: (label: string) => ({ level: label.toUpperCase() }),
    bindings: ({ pid, hostname: host }: pino.Bindings) => ({
      pid,
      host,
      node: process.version,
    }),
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  serializers: {
    error: pino.stdSerializers.err,
    err: pino.stdSerializers.err,
  },
  redact: {
    paths: [
      ...REDACTED_FIELDS,
      'cookie',
      ...REDACTED_FIELDS.map((field) => `*.${field}`),
      'headers.authorization',
      'headers.cookie',
      'headers["x-auth-token"]',
    ],
    censor: '[REDACTED]',
  },
})

export class Logger {
  private logger: PinoLogger

  constructor(name: string) {
    this.logger = baseLogger.child({ name })
  }

  error(message: string, error?: unknown, context?: Record<string, unknown>) {
    const data = error
      ? {
          error: error instanceof Error ? error : { message: String(error) },
          ...context,
        }
      : (context ?? {})
    this.logger.error(data, message)
  }

  warn(message: string, context?: Record<string, unknown>) {
    this.logger.warn(context ?? {}, message)
  }

  info(message: string, context?: Record<string, unknown>) {
    this.logger.info(context ?? {}, message)
  }

  debug(message: string, context?: Record<string, unknown>) {
    this.logger.debug(context ?? {}, message)
  }
}

export const createLogger = (name: string) => new Logger(name)

export const loggers = {
  api: createLogger('api'),
  db: createLogger('db'),
  storage: createLogger('storage'),
  ocr: createLogger('ocr'),
  files: createLogger('files'),
  users: createLogger('users'),
  config: createLogger('config'),
  startup: createLogger('startup'),
  middleware: createLogger('middleware'),
  visualSearch: createLogger('visual-search'),
}
