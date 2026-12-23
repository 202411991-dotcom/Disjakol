import { AppError } from '../lib/errors.js';

export function requireLocalAdmin() {
  return async (req, _res, next) => {
    try {
      const address = req.ip?.replace(/^::ffff:/, '');
      if (process.env.NODE_ENV !== 'development' || !['127.0.0.1', '::1'].includes(address)) {
        throw new AppError(404, 'NOT_FOUND', 'The requested resource was not found.');
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
