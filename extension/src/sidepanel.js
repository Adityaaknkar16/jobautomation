import { extractJobFromJsonLdStrings, sanitizeExtractedJob } from './shared/atsExtractors.js';
import { mapFormFieldsToProfile } from './shared/formMapper.js';
import {
  pageExtractRawJobData,
  pageFillFormFields,
  pageScanFormFields,
} from './shared/tabActions.js';

const panelConn = document.getElementById('panelConn');
const panelAlert = document.getElementById('panelAlert');
const refreshTabBtn = document.getElementById('refreshTabBtn');
const panelOptionsBtn = document.getElementById('panelOptionsBtn');
const tabButtons = Array.from(document.querySelectorAll('.tab-btn'));

const spJobTitle = document.getElementById('spJobTitle');
const spJobMeta = document.getElementById('spJobMeta');
const spAnalyzeBtn = document.getElementById('spAnalyzeBtn');
const spSaveBtn = document.getElementById('spSaveBtn');
const spOverrideBtn = document.getElementById('spOverrideBtn');
const spAnalysisCard = document.getElementById('spAnalysisCard');
const spMatchPill = document.getElementById('spMatchPill');
const spVerdictPill = document.getElementById('spVerdictPill');
const spReasons = document.getElementById('spReasons');
const spMissingBox = document.getElementById('spMissingBox');
const spFlagsBox = document.getElementById('spFlagsBox');

const spResumeSelect = document.getElementById('spResumeSelect');
const spDownloadResumeBtn = document.getElementById('spDownloadResumeBtn');
const spScanFieldsBtn = document.getElementById('spScanFieldsBtn');
const spFieldsContainer = document.getElementById('spFieldsContainer');
const spFillSelectedBtn = document.getElementById('spFillSelectedBtn');

const spTextareaSelect = document.getElementById('spTextareaSelect');
const spScanQuestionsBtn = document.getElementById('spScanQuestionsBtn');
const spQuestionInput = document.getElementById('spQuestionInput');
const spSearchQaBtn = document.getElementById('spSearchQaBtn');
const spAiDraftBtn = document.getElementById('spAiDraftBtn');
const spConflictBox = document.getElementById('spConflictBox');
const spSavedMatches = document.getElementById('spSavedMatches');
const spAnswerDraft = document.getElementById('spAnswerDraft');
const spInsertAnswerBtn = document.getElementById('spInsertAnswerBtn');
const spSaveHistoryBtn = document.getElementById('spSaveHistoryBtn');

let currentTab = null;
let extractedJob = null;
let bundle = null;
let detectedFields = [];
let fieldRowsState = [];

function showAlert(kind, text) {
  if (!text) {
    panelAlert.className = 'alert hidden';
    panelAlert.textContent = '';
    return;
  }
  const cls = kind === 'ok' ? 'alert-ok' : kind === 'warn' ? 'alert-warn' : 'alert-err';
  panelAlert.className = `alert ${cls}`;
  panelAlert.textContent = text;
}

function clearEl(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

tabButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.tab;
    tabButtons.forEach((b) => b.classList.toggle('active', b === btn));
    ['score', 'autofill', 'qa'].forEach((id) => {
      document.getElementById(`tab-${id}`).classList.toggle('hidden', id !== target);
    });
  });
});

panelOptionsBtn.addEventListener('click', () => chrome.runtime.openOptionsPage());

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

async function scanActiveTabJobAndFields() {
  currentTab = await getActiveTab();
  if (!currentTab?.id || !/^https?:\/\//i.test(currentTab.url || '')) {
    spJobTitle.textContent = 'Open a public http/https job page';
    spJobMeta.textContent = 'Chrome disables scripting on browser internal pages.';
    return;
  }

  try {
    const [jobRes, fieldsRes] = await Promise.all([
      chrome.scripting.executeScript({ target: { tabId: currentTab.id }, func: pageExtractRawJobData }),
      chrome.scripting.executeScript({ target: { tabId: currentTab.id }, func: pageScanFormFields }),
    ]);

    const rawJob = jobRes?.[0]?.result || {};
    const ld = extractJobFromJsonLdStrings(rawJob.jsonLdStrings || []);
    extractedJob = sanitizeExtractedJob({
      url: rawJob.url,
      company: ld?.company || rawJob.company || 'Company',
      title: ld?.title || rawJob.title || 'Job Posting',
      location: ld?.location || rawJob.location || '',
      salaryRangeText: ld?.salaryRangeText || '',
      postedDate: ld?.postedDate || '',
      jdText: ld?.jdText || rawJob.jdText || '',
    });

    spJobTitle.textContent = extractedJob.title;
    spJobMeta.textContent = `${extractedJob.company}${extractedJob.location ? ` • ${extractedJob.location}` : ''} (${extractedJob.source})`;

    detectedFields = fieldsRes?.[0]?.result || [];
    renderAutofillRows();
    renderTextareaTargets();
  } catch (err) {
    showAlert('err', `Could not read tab content: ${err.message}`);
  }
}

function renderAutofillRows() {
  clearEl(spFieldsContainer);
  fieldRowsState = mapFormFieldsToProfile({
    fields: detectedFields,
    profile: bundle?.profile || {},
    savedAnswers: bundle?.savedAnswers || [],
  });

  if (fieldRowsState.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'subtitle';
    empty.style.marginBottom = '10px';
    empty.textContent = `Scanned ${detectedFields.length} input(s) — no profile/Q&A matches found on this tab yet.`;
    spFieldsContainer.appendChild(empty);
    return;
  }

  fieldRowsState.forEach((row) => {
    const wrap = document.createElement('div');
    wrap.className = 'field-item';

    const top = document.createElement('label');
    top.className = 'row';
    top.style.cursor = 'pointer';
    top.style.marginBottom = '6px';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = row.selected;
    cb.addEventListener('change', () => {
      row.selected = cb.checked;
    });

    const lbl = document.createElement('span');
    lbl.style.fontWeight = '600';
    lbl.style.fontSize = '12px';
    lbl.style.flex = '1';
    lbl.textContent = `${row.fieldLabel} (${row.matchedProfileField})`;

    const conf = document.createElement('span');
    conf.className = 'subtitle';
    conf.textContent = `${row.confidence}%`;

    top.append(cb, lbl, conf);

    const valInput = document.createElement('input');
    valInput.className = 'input';
    valInput.type = 'text';
    valInput.value = row.suggestedValue;
    valInput.addEventListener('input', () => {
      row.suggestedValue = valInput.value;
    });

    wrap.append(top, valInput);
    spFieldsContainer.appendChild(wrap);
  });
}

function renderTextareaTargets() {
  clearEl(spTextareaSelect);
  const textareas = detectedFields.filter(
    (f) => f.tagName === 'textarea' || (f.tagName === 'input' && f.type === 'text')
  );

  if (textareas.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No open text fields detected (you can still paste question below)';
    spTextareaSelect.appendChild(opt);
    return;
  }

  const blankOpt = document.createElement('option');
  blankOpt.value = '';
  blankOpt.textContent = '-- Pick a detected page question field --';
  spTextareaSelect.appendChild(blankOpt);

  for (const f of textareas) {
    const opt = document.createElement('option');
    opt.value = f.fieldKey;
    const textLabel = f.labelText || f.ariaLabel || f.placeholder || f.name || f.id || f.fieldKey;
    opt.textContent = `[${f.tagName}] ${textLabel.slice(0, 70)}`;
    spTextareaSelect.appendChild(opt);
  }
}

spTextareaSelect.addEventListener('change', () => {
  const chosen = detectedFields.find((f) => f.fieldKey === spTextareaSelect.value);
  if (chosen) {
    spQuestionInput.value = chosen.labelText || chosen.ariaLabel || chosen.placeholder || '';
  }
});

async function analyzeJob() {
  if (!extractedJob) return;
  spAnalyzeBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'ANALYZE_JOB', job: extractedJob });
    if (!res?.ok) throw new Error(res?.error || 'Analysis failed');
    const data = res.data;
    spAnalysisCard.classList.remove('hidden');

    spMatchPill.textContent = `${data.matchScore ?? 0}% match`;
    spVerdictPill.className = `pill ${
      data.verdict === 'Yes' ? 'pill-yes' : data.verdict === 'No' ? 'pill-no' : 'pill-maybe'
    }`;
    spVerdictPill.textContent = `Apply: ${data.verdict || 'Maybe'}`;

    clearEl(spReasons);
    for (const r of data.verdictReasons || []) {
      const li = document.createElement('li');
      li.textContent = r;
      spReasons.appendChild(li);
    }

    spMissingBox.textContent =
      data.missingKeywords?.length > 0
        ? `Missing JD keywords: ${data.missingKeywords.slice(0, 8).join(', ')}`
        : 'All top JD keywords covered.';

    clearEl(spFlagsBox);
    if (data.qualityFlags?.length > 0) {
      spFlagsBox.classList.remove('hidden');
      for (const f of data.qualityFlags) {
        const div = document.createElement('div');
        div.textContent = `${f.label}: ${f.reason}`;
        spFlagsBox.appendChild(div);
      }
    } else {
      spFlagsBox.classList.add('hidden');
    }

    spOverrideBtn.classList.toggle('hidden', !data.duplicateDetected);
  } catch (err) {
    showAlert('err', err.message);
  } finally {
    spAnalyzeBtn.disabled = false;
  }
}

async function saveJob(overrideDuplicate = false) {
  if (!extractedJob) return;
  showAlert('', '');
  spSaveBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'SAVE_JOB',
      job: { ...extractedJob, link: extractedJob.url, overrideDuplicate },
    });
    if (!res?.ok) {
      if (res?.code === 'DUPLICATE_JOB') {
        spOverrideBtn.classList.remove('hidden');
        showAlert('warn', 'Duplicate posting detected in your Tracker. Click Save Again to override.');
        return;
      }
      throw new Error(res?.error || 'Save failed');
    }
    spOverrideBtn.classList.add('hidden');
    showAlert('ok', 'Saved to Tracker with an encrypted posting snapshot.');
  } catch (err) {
    showAlert('err', err.message);
  } finally {
    spSaveBtn.disabled = false;
  }
}

spAnalyzeBtn.addEventListener('click', analyzeJob);
spSaveBtn.addEventListener('click', () => saveJob(false));
spOverrideBtn.addEventListener('click', () => saveJob(true));

spScanFieldsBtn.addEventListener('click', scanActiveTabJobAndFields);
spScanQuestionsBtn.addEventListener('click', scanActiveTabJobAndFields);

spFillSelectedBtn.addEventListener('click', async () => {
  if (!currentTab?.id) return;
  const assignments = fieldRowsState
    .filter((r) => r.selected && r.suggestedValue)
    .map((r) => ({ fieldKey: r.fieldKey, value: r.suggestedValue }));
  if (assignments.length === 0) {
    showAlert('warn', 'Select at least one field to fill.');
    return;
  }
  const fillRes = await chrome.scripting.executeScript({
    target: { tabId: currentTab.id },
    func: pageFillFormFields,
    args: [assignments],
  });
  const count = fillRes?.[0]?.result?.filledCount || 0;
  showAlert('ok', `Filled ${count} field(s). Please inspect the form before submitting.`);
});

spDownloadResumeBtn.addEventListener('click', async () => {
  const resumeId = spResumeSelect.value;
  if (!resumeId) return;
  spDownloadResumeBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'DOWNLOAD_RESUME_BYTES', resumeId });
    if (!res?.ok) throw new Error(res?.error || 'Download failed');
    const blob = new Blob([new Uint8Array(res.bytes)], {
      type: res.contentType || 'application/pdf',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.filename || 'resume.pdf';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showAlert('ok', `Downloaded ${a.download}`);
  } catch (err) {
    showAlert('err', err.message);
  } finally {
    spDownloadResumeBtn.disabled = false;
  }
});

async function runSuggestAnswer(useAi) {
  const question = spQuestionInput.value.trim();
  if (!question) {
    showAlert('warn', 'Enter or select a screening question first.');
    return;
  }
  showAlert('', '');
  spSearchQaBtn.disabled = true;
  spAiDraftBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'SUGGEST_ANSWER',
      payload: {
        question,
        company: extractedJob?.company || '',
        jobTitle: extractedJob?.title || '',
        jdText: extractedJob?.jdText || '',
        useAi,
      },
    });
    if (!res?.ok) throw new Error(res?.error || 'Answer lookup failed');
    const data = res.data;

    clearEl(spConflictBox);
    if (data.conflictWarning) {
      spConflictBox.classList.remove('hidden');
      const title = document.createElement('div');
      title.style.fontWeight = '700';
      title.textContent = `Conflict Alert (${data.conflictWarning.label}): You gave different answers elsewhere!`;
      spConflictBox.appendChild(title);
      for (const v of data.conflictWarning.values || []) {
        const line = document.createElement('div');
        line.textContent = `• "${v.value}"`;
        spConflictBox.appendChild(line);
      }
    } else {
      spConflictBox.classList.add('hidden');
    }

    clearEl(spSavedMatches);
    if (data.savedMatches?.length > 0) {
      const hdr = document.createElement('div');
      hdr.className = 'subtitle';
      hdr.style.marginBottom = '4px';
      hdr.textContent = 'Matching Saved Q&A Snippets (click to use):';
      spSavedMatches.appendChild(hdr);
      for (const sm of data.savedMatches) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn';
        btn.style.cssText = 'display:block;width:100%;text-align:left;margin-bottom:4px;font-weight:500;';
        btn.textContent = `[${sm.keyword}] ${sm.answer.slice(0, 120)}${sm.answer.length > 120 ? '...' : ''}`;
        btn.addEventListener('click', () => {
          spAnswerDraft.value = sm.answer;
        });
        spSavedMatches.appendChild(btn);
      }
    }

    if (useAi && data.aiSuggestion) {
      spAnswerDraft.value = data.aiSuggestion;
      showAlert(
        'ok',
        `Drafted using ${data.provider}/${data.model}${data.privacyModeApplied ? ' (Privacy Mode PII scrubbed)' : ''}.`
      );
    } else if (!useAi && data.savedMatches?.length > 0 && !spAnswerDraft.value.trim()) {
      spAnswerDraft.value = data.savedMatches[0].answer;
    }
  } catch (err) {
    showAlert('err', err.message);
  } finally {
    spSearchQaBtn.disabled = false;
    spAiDraftBtn.disabled = false;
  }
}

spSearchQaBtn.addEventListener('click', () => runSuggestAnswer(false));
spAiDraftBtn.addEventListener('click', () => runSuggestAnswer(true));

spInsertAnswerBtn.addEventListener('click', async () => {
  const fieldKey = spTextareaSelect.value;
  const val = spAnswerDraft.value;
  if (!currentTab?.id || !fieldKey) {
    showAlert('warn', 'Pick a Target Form Question Field above first (or copy-paste manually).');
    return;
  }
  const res = await chrome.scripting.executeScript({
    target: { tabId: currentTab.id },
    func: pageFillFormFields,
    args: [[{ fieldKey, value: val }]],
  });
  const count = res?.[0]?.result?.filledCount || 0;
  if (count > 0) {
    showAlert('ok', 'Inserted answer into selected page field.');
  } else {
    showAlert('err', 'Target field could not be updated.');
  }
});

spSaveHistoryBtn.addEventListener('click', async () => {
  const question = spQuestionInput.value.trim();
  const answer = spAnswerDraft.value.trim();
  if (!question || !answer) {
    showAlert('warn', 'Both question and answer text are required to log history.');
    return;
  }
  spSaveHistoryBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'RECORD_ANSWER_HISTORY',
      payload: {
        question,
        answer,
        company: extractedJob?.company || '',
      },
    });
    if (!res?.ok) throw new Error(res?.error || 'Could not log answer');
    const cCount = res.data?.conflicts?.length || 0;
    showAlert(
      cCount > 0 ? 'warn' : 'ok',
      cCount > 0
        ? `Answer logged. Note: ${cCount} concept conflict(s) exist in your Q&A history.`
        : 'Answer logged to encrypted Answer History.'
    );
  } catch (err) {
    showAlert('err', err.message);
  } finally {
    spSaveHistoryBtn.disabled = false;
  }
});

refreshTabBtn.addEventListener('click', scanActiveTabJobAndFields);

async function init() {
  const statusRes = await chrome.runtime.sendMessage({ type: 'CHECK_STATUS' });
  if (!statusRes?.ok) {
    panelConn.textContent = 'Not connected — open Options';
    showAlert('warn', statusRes?.error || 'Set your extension token in Options.');
  } else {
    panelConn.textContent = `Connected: ${statusRes.data.user?.name || 'User'}`;
    const bRes = await chrome.runtime.sendMessage({ type: 'GET_AUTOFILL_BUNDLE' });
    if (bRes?.ok && bRes.data) {
      bundle = bRes.data;
      clearEl(spResumeSelect);
      for (const r of bundle.resumes || []) {
        const opt = document.createElement('option');
        opt.value = r._id;
        opt.textContent = `${r.title}${r.isMaster ? ' (Master)' : r.isBaseVersion ? ' (Base)' : ''}`;
        spResumeSelect.appendChild(opt);
      }
    }
  }

  await scanActiveTabJobAndFields();
  if (statusRes?.ok && extractedJob && extractedJob.jdText.length >= 60) {
    await analyzeJob();
  }
}

init();
