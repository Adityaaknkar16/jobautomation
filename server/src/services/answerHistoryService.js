const CONCEPT_RULES = [
  { key: 'notice_period', label: 'Notice Period', pattern: /notice\s*period|how\s*soon|joining\s*time|availability|start\s*date/i },
  { key: 'expected_ctc', label: 'Expected CTC / Salary', pattern: /expected\s*(?:ctc|salary|compensation)|desired\s*salary/i },
  { key: 'current_ctc', label: 'Current CTC / Salary', pattern: /current\s*(?:ctc|salary|compensation)/i },
  { key: 'work_authorization', label: 'Work Authorization', pattern: /work\s*auth|sponsorship|visa|legally\s*authorized/i },
  { key: 'relocation', label: 'Willingness to Relocate', pattern: /relocat/i },
  { key: 'experience_years', label: 'Total Years of Experience', pattern: /years?\s*of\s*experience|total\s*experience/i },
];

export function inferConceptKey(questionText = '') {
  const q = String(questionText || '').trim();
  for (const rule of CONCEPT_RULES) {
    if (rule.pattern.test(q)) {
      return rule.key;
    }
  }
  return 'general';
}

export function getConceptLabel(conceptKey) {
  const found = CONCEPT_RULES.find((r) => r.key === conceptKey);
  return found ? found.label : conceptKey;
}

export function normalizeAnswerForComparison(answer = '') {
  return String(answer || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Detect conflicting answers across Saved Q&As and Answer History for core repeating concepts
 * (e.g. two different notice periods or salary expectations).
 */
export function detectAnswerConflicts({ savedAnswers = [], history = [] }) {
  const buckets = new Map();

  const addItem = (conceptKey, rawValue, meta) => {
    if (!conceptKey || conceptKey === 'general') return;
    const normalized = normalizeAnswerForComparison(rawValue);
    if (!normalized) return;

    if (!buckets.has(conceptKey)) {
      buckets.set(conceptKey, new Map());
    }
    const variants = buckets.get(conceptKey);
    if (!variants.has(normalized)) {
      variants.set(normalized, {
        normalized,
        value: rawValue,
        occurrences: [],
      });
    }
    variants.get(normalized).occurrences.push(meta);
  };

  for (const sa of savedAnswers) {
    const key = inferConceptKey(`${sa.keyword} ${(sa.aliases || []).join(' ')}`);
    addItem(key, sa.answer, {
      source: 'saved_qa',
      label: sa.keyword,
      date: sa.updatedAt || sa.createdAt,
    });
  }

  for (const h of history) {
    const key = h.conceptKey && h.conceptKey !== 'general' ? h.conceptKey : inferConceptKey(h.question);
    addItem(key, h.answer, {
      source: h.source || 'manual',
      company: h.company || '',
      question: h.question,
      date: h.answeredAt,
    });
  }

  const conflicts = [];
  for (const [conceptKey, variantMap] of buckets.entries()) {
    if (variantMap.size > 1) {
      conflicts.push({
        conceptKey,
        label: getConceptLabel(conceptKey),
        values: Array.from(variantMap.values()),
      });
    }
  }

  return conflicts;
}
