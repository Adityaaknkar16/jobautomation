import { env } from '../config/env.js';
import { ApiKeySecret } from '../models/ApiKeySecret.js';
import { ApiError } from '../utils/apiError.js';
import { decryptField } from '../utils/encryption.js';
import { scrubPIIForAI } from '../utils/privacy.js';
import { safeFetch } from '../utils/ssrf.js';
import {
  assertWithinAiBudget,
  estimateTokenCount,
  recordAiUsage,
} from './spendingMeter.js';

export const DEFAULT_MODELS = {
  openrouter: process.env.OPENROUTER_DEFAULT_MODEL || 'google/gemma-4-26b-a4b-it',
  gemini: process.env.GEMINI_DEFAULT_MODEL || 'gemini-2.5-flash',
};

/**
 * Resolve the user's decrypted API key (stored encrypted in DB first, then optional .env fallback).
 */
export async function resolveUserAiCredentials({ userId, userDek, preferredProvider = '' }) {
  const keys = await ApiKeySecret.find({ userId, revokedAt: null }).lean();

  let chosen = null;
  if (preferredProvider) {
    chosen = keys.find((k) => k.provider === preferredProvider) || null;
  } else {
    chosen = keys.find((k) => k.isPreferred) || keys[0] || null;
  }

  if (chosen) {
    return {
      provider: chosen.provider,
      apiKey: decryptField(chosen.apiKeyEncrypted, userDek),
      model: chosen.defaultModel || DEFAULT_MODELS[chosen.provider],
      source: 'user_vault',
    };
  }

  // Optional .env fallback if requested or no saved key exists
  const tryEnvOrder = preferredProvider
    ? [preferredProvider]
    : ['gemini', 'openrouter'];

  for (const prov of tryEnvOrder) {
    if (prov === 'gemini' && env.geminiApiKey) {
      return {
        provider: 'gemini',
        apiKey: env.geminiApiKey,
        model: DEFAULT_MODELS.gemini,
        source: 'env_fallback',
      };
    }
    if (prov === 'openrouter' && env.openrouterApiKey) {
      return {
        provider: 'openrouter',
        apiKey: env.openrouterApiKey,
        model: DEFAULT_MODELS.openrouter,
        source: 'env_fallback',
      };
    }
  }

  throw ApiError.badRequest(
    'No AI API key configured. Add your OpenRouter or Google Gemini API key in Settings.',
    undefined,
    'AI_KEY_MISSING'
  );
}

/**
 * Call OpenRouter or Google Gemini with budget enforcement, Privacy Mode PII scrubbing,
 * SSRF protection, and token spend recording.
 */
export async function callAiCompletion({
  userId,
  userDek,
  privacyMode = true,
  profile = {},
  feature,
  systemPrompt,
  userPrompt,
  provider: requestedProvider = '',
  model: requestedModel = '',
  expectJson = false,
  temperature = 0.3,
  fetchImpl = safeFetch,
}) {
  await assertWithinAiBudget({ userId, feature });

  const creds = await resolveUserAiCredentials({
    userId,
    userDek,
    preferredProvider: requestedProvider,
  });

  const provider = creds.provider;
  const model = requestedModel || creds.model || DEFAULT_MODELS[provider];

  const finalSystem = privacyMode ? scrubPIIForAI(systemPrompt, profile) : systemPrompt;
  const finalUser = privacyMode ? scrubPIIForAI(userPrompt, profile) : userPrompt;

  let rawText = '';
  let inputTokens = 0;
  let outputTokens = 0;

  if (provider === 'openrouter') {
    const body = {
      model,
      temperature,
      messages: [
        { role: 'system', content: finalSystem },
        { role: 'user', content: finalUser },
      ],
      ...(expectJson ? { response_format: { type: 'json_object' } } : {}),
    };

    let res = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      allowedHosts: ['openrouter.ai'],
      timeoutMs: 45000,
      maxBytes: 2 * 1024 * 1024,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${creds.apiKey}`,
        'HTTP-Referer': env.clientOrigin,
        'X-Title': 'JobPilot',
      },
      body: JSON.stringify(body),
    });

    let json = JSON.parse(res.text || '{}');
    if (
      !res.ok &&
      res.status === 400 &&
      expectJson &&
      body.response_format &&
      /response_format|json_object/i.test(json?.error?.message || '')
    ) {
      const retryBody = { ...body };
      delete retryBody.response_format;
      res = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        allowedHosts: ['openrouter.ai'],
        timeoutMs: 45000,
        maxBytes: 2 * 1024 * 1024,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${creds.apiKey}`,
          'HTTP-Referer': env.clientOrigin,
          'X-Title': 'JobPilot',
        },
        body: JSON.stringify(retryBody),
      });
      json = JSON.parse(res.text || '{}');
    }

    if (!res.ok) {
      throw ApiError.badRequest(
        json?.error?.message || `OpenRouter request failed (${res.status}).`,
        undefined,
        'AI_PROVIDER_ERROR'
      );
    }

    rawText = json?.choices?.[0]?.message?.content || '';
    inputTokens = json?.usage?.prompt_tokens ?? estimateTokenCount(`${finalSystem}\n${finalUser}`);
    outputTokens = json?.usage?.completion_tokens ?? estimateTokenCount(rawText);
  } else {
    const safeModel = encodeURIComponent(model);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${safeModel}:generateContent`;
    const body = {
      systemInstruction: {
        parts: [{ text: finalSystem }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: finalUser }],
        },
      ],
      generationConfig: {
        temperature,
        ...(expectJson ? { responseMimeType: 'application/json' } : {}),
      },
    };

    const res = await fetchImpl(url, {
      method: 'POST',
      allowedHosts: ['generativelanguage.googleapis.com'],
      timeoutMs: 45000,
      maxBytes: 2 * 1024 * 1024,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': creds.apiKey,
      },
      body: JSON.stringify(body),
    });

    const json = JSON.parse(res.text || '{}');
    if (!res.ok) {
      throw ApiError.badRequest(
        json?.error?.message || `Gemini request failed (${res.status}).`,
        undefined,
        'AI_PROVIDER_ERROR'
      );
    }

    rawText =
      json?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || '')
        .join('') || '';
    inputTokens =
      json?.usageMetadata?.promptTokenCount ?? estimateTokenCount(`${finalSystem}\n${finalUser}`);
    outputTokens =
      json?.usageMetadata?.candidatesTokenCount ?? estimateTokenCount(rawText);
  }

  const usageLog = await recordAiUsage({
    userId,
    feature,
    provider,
    model,
    inputTokens,
    outputTokens,
  });

  let parsedJson = null;
  if (expectJson) {
    parsedJson = parseJsonLenient(rawText);
  }

  return {
    provider,
    model,
    text: rawText,
    json: parsedJson,
    usage: usageLog,
    privacyModeApplied: Boolean(privacyMode),
  };
}

export function parseJsonLenient(rawText = '') {
  const trimmed = String(rawText || '').trim();
  const unwrapped = trimmed
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(unwrapped);
  } catch {
    const start = unwrapped.indexOf('{');
    const end = unwrapped.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(unwrapped.slice(start, end + 1));
    }
    throw new Error('AI response did not contain valid JSON.');
  }
}
