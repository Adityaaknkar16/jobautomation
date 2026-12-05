import { ApiError } from '../utils/apiError.js';

/**
 * Recursively reject/strip MongoDB query operator keys (`$...`) and dotted paths
 * from untrusted request payloads to block NoSQL injection.
 */
export function containsDangerousOperators(value) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some(containsDangerousOperators);
  }
  for (const [key, nested] of Object.entries(value)) {
    if (key.startsWith('$') || key.includes('.')) {
      return true;
    }
    if (containsDangerousOperators(nested)) {
      return true;
    }
  }
  return false;
}

export function sanitizeNoSqlMiddleware(req, _res, next) {
  if (
    containsDangerousOperators(req.body) ||
    containsDangerousOperators(req.query) ||
    containsDangerousOperators(req.params)
  ) {
    return next(
      ApiError.badRequest(
        'Request contains disallowed operator characters ($ or .).',
        undefined,
        'UNSAFE_INPUT'
      )
    );
  }
  return next();
}
