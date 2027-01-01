import pino, { type Logger } from 'pino';

export function createLogger(level: string = 'info'): Logger {
  return pino({
    level,
    base: { service: 'yearguard-github-app' },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers["x-hub-signature-256"]',
        '*.privateKey',
        '*.token',
      ],
      censor: '[REDACTED]',
    },
  });
}
