/**
 * Configurable approximate AI token pricing table (USD per 1,000,000 tokens).
 * Prices may be out of date; users can review these estimates and set strict monthly caps.
 */
export const AI_PRICING_UPDATED_AT = '2026-12-08';
export const AI_PRICING_DISCLAIMER =
  'Cost estimates use a static configurable price table (prices may be out of date). Check your provider billing dashboard for exact charges.';

export const AI_MODEL_PRICING_PER_1M = {
  // Google Gemini
  'gemini-3.5-flash-lite': { inputUsdPer1M: 0.3, outputUsdPer1M: 2.5 },
  'gemini-2.5-flash': { inputUsdPer1M: 0.15, outputUsdPer1M: 0.6 },
  'gemini-2.5-pro': { inputUsdPer1M: 1.25, outputUsdPer1M: 10.0 },
  'gemini-2.0-flash': { inputUsdPer1M: 0.1, outputUsdPer1M: 0.4 },
  // OpenRouter common models
  'google/gemma-4-26b-a4b-it:free': { inputUsdPer1M: 0, outputUsdPer1M: 0 },
  'google/gemma-4-26b-a4b-it': { inputUsdPer1M: 0.05, outputUsdPer1M: 0.18 },
  'openai/gpt-4o-mini': { inputUsdPer1M: 0.15, outputUsdPer1M: 0.6 },
  'openai/gpt-4o': { inputUsdPer1M: 2.5, outputUsdPer1M: 10.0 },
  'anthropic/claude-3.5-sonnet': { inputUsdPer1M: 3.0, outputUsdPer1M: 15.0 },
  'meta-llama/llama-3.3-70b-instruct': { inputUsdPer1M: 0.12, outputUsdPer1M: 0.3 },
  // Fallback when unknown model string is supplied
  default: { inputUsdPer1M: 0.5, outputUsdPer1M: 1.5 },
};

export function resolveModelPricing(modelName = '') {
  const key = String(modelName || '').trim().toLowerCase();
  if (AI_MODEL_PRICING_PER_1M[key]) {
    return AI_MODEL_PRICING_PER_1M[key];
  }
  const partial = Object.entries(AI_MODEL_PRICING_PER_1M).find(
    ([k]) => k !== 'default' && key.includes(k)
  );
  return partial ? partial[1] : AI_MODEL_PRICING_PER_1M.default;
}
