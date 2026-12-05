import { ApiError } from '../utils/apiError.js';

/**
 * Validate request body, query, and/or params against Zod schemas.
 * Parsed values replace req.body / req.query / req.params.
 */
export function validate(schemas) {
  return (req, _res, next) => {
    const issues = [];

    for (const target of ['params', 'query', 'body']) {
      const schema = schemas[target];
      if (!schema) continue;
      const result = schema.safeParse(req[target]);
      if (!result.success) {
        for (const issue of result.error.issues) {
          issues.push({
            location: target,
            path: issue.path.join('.'),
            message: issue.message,
          });
        }
      } else {
        req[target] = result.data;
      }
    }

    if (issues.length > 0) {
      return next(ApiError.badRequest('Validation failed', issues, 'VALIDATION_ERROR'));
    }
    return next();
  };
}
