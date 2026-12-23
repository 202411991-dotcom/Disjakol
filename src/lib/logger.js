import pino from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: {
    paths: ['req.headers.authorization', 'req.headers.cookie', 'req.url', 'request.url', '*.apiKey', '*.key', '*.token'],
    censor: '[REDACTED]'
  },
  serializers: {
    err(error) { return { name: error?.name, code: error?.code, message: 'Request failed' }; }
  }
});
