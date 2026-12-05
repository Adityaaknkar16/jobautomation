import { ExtensionToken } from '../models/ExtensionToken.js';
import { User } from '../models/User.js';
import { ApiError } from '../utils/apiError.js';
import { asyncHandler } from '../utils/apiResponse.js';
import { decryptDataKey, hashOpaqueToken } from '../utils/encryption.js';

/**
 * Authenticate Chrome extension requests via scoped Bearer token (`Authorization: Bearer <token>`).
 * Rejects expired, revoked, panic-locked, or under-scoped tokens.
 */
export function requireExtensionAuth(...requiredScopes) {
  return asyncHandler(async (req, _res, next) => {
    const authHeader = req.get('authorization') || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match || !match[1]) {
      throw ApiError.unauthorized('Extension Bearer token is required.', 'EXT_TOKEN_MISSING');
    }

    const rawToken = match[1].trim();
    const tokenHash = hashOpaqueToken(rawToken);
    const tokenDoc = await ExtensionToken.findOne({ tokenHash }).lean();

    if (!tokenDoc || tokenDoc.revokedAt) {
      throw ApiError.unauthorized('Extension token is invalid or revoked.', 'EXT_TOKEN_INVALID');
    }
    if (!tokenDoc.expiresAt || new Date(tokenDoc.expiresAt) <= new Date()) {
      throw ApiError.unauthorized('Extension token has expired.', 'EXT_TOKEN_EXPIRED');
    }

    const tokenScopes = Array.isArray(tokenDoc.scopes) ? tokenDoc.scopes : [];
    const missingScope = requiredScopes.find((scope) => !tokenScopes.includes(scope));
    if (missingScope) {
      throw ApiError.forbidden(
        `Extension token lacks required scope: ${missingScope}`,
        'INSUFFICIENT_SCOPE'
      );
    }

    const user = await User.findById(tokenDoc.userId).select('+dataKeyCiphertext').lean();
    if (!user || user.panicLocked) {
      throw ApiError.unauthorized('Account is locked or unavailable.', 'ACCOUNT_LOCKED');
    }

    const dek = decryptDataKey(user.dataKeyCiphertext);

    req.userDek = dek;
    req.user = {
      id: String(user._id),
      name: user.name,
      privacyMode: Boolean(user.privacyMode),
      dataKeyVersion: user.dataKeyVersion,
    };
    req.extensionToken = {
      id: String(tokenDoc._id),
      name: tokenDoc.name,
      scopes: tokenScopes,
    };

    try {
      const updateOp = ExtensionToken.updateOne?.(
        { _id: tokenDoc._id },
        { $set: { lastUsedAt: new Date() } }
      );
      if (updateOp && typeof updateOp.catch === 'function') {
        updateOp.catch(() => {});
      }
    } catch {
      // Non-critical telemetry failure should never break authenticated extension requests
    }

    next();
  });
}
