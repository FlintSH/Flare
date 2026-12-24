import pino, { Logger as PinoLogger } from 'pino'

type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace'

const defaultLevel: LogLevel =
  (process.env.LOG_LEVEL as LogLevel) ||
  (process.env.NODE_ENV === 'development' ? 'debug' : 'info')

const formatters = {
  level: (label: string) => ({ level: label.toUpperCase() }),
  bindings: (bindings: pino.Bindings) => {
    return {
      pid: bindings.pid,
      host: bindings.hostname,
      node: process.version,
    }
  },
}

const baseLogger = pino({
  level: defaultLevel,
  formatters,
  timestamp: pino.stdTimeFunctions.isoTime,
  serializers: {
    error: pino.stdSerializers.err,
    err: pino.stdSerializers.err,
  },
  redact: {
    paths: [
      'password',
      'token',
      'authorization',
      'cookie',
      'sessionId',
      'apiKey',
      'secret',
      '*.password',
      '*.token',
      '*.authorization',
      '*.sessionId',
      '*.apiKey',
      '*.secret',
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
    if (error instanceof Error) {
      this.logger.error({ error, ...context }, message)
    } else if (error) {
      this.logger.error(
        { error: { message: String(error) }, ...context },
        message
      )
    } else {
      this.logger.error(context ?? {}, message)
    }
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
