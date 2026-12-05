import { extractJobFromJsonLdStrings, sanitizeExtractedJob } from './shared/atsExtractors.js';
import { mapFormFieldsToProfile } from './shared/formMapper.js';
import {
  pageExtractRawJobData,
  pageFillFormFields,
  pageScanFormFields,
} from './shared/tabActions.js';

const connSubtitle = document.getElementById('connSubtitle');
const alertBox = document.getElementById('alertBox');
const openPanelBtn = document.getElementById('openPanelBtn');
const optionsBtn = document.getElementById('optionsBtn');

const analyzeBtn = document.getElementById('analyzeBtn');
const jobTitleEl = document.getElementById('jobTitleEl');
const jobMetaEl = document.getElementById('jobMetaEl');
const analysisSummary = document.getElementById('analysisSummary');
const scoreBadge = document.getElementById('scoreBadge');
const verdictBadge = document.getElementById('verdictBadge');
const reasonsList = document.getElementById('reasonsList');
const flagsBox = document.getElementById('flagsBox');
const dupWarnBox = document.getElementById('dupWarnBox');
const saveJobBtn = document.getElementById('saveJobBtn');
const overrideSaveBtn = document.getElementById('overrideSaveBtn');

const scanFillBtn = document.getElementById('scanFillBtn');
const autofillStatus = document.getElementById('autofillStatus');
const resumeSelect = document.getElementById('resumeSelect');
const downloadResumeBtn = document.getElementById('downloadResumeBtn');

let currentTab = null;
let extractedJob = null;
let cachedBundle = null;

function setAlert(kind, text) {
  if (!text) {
    alertBox.className = 'alert hidden';
    alertBox.textContent = '';
    return;
  }
  const cls = kind === 'ok' ? 'alert-ok' : kind === 'warn' ? 'alert-warn' : 'alert-err';
  alertBox.className = `alert ${cls}`;
  alertBox.textContent = text;
}

function clearEl(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

async function extractTabJob(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: pageExtractRawJobData,
  });
  const raw = results?.[0]?.result || {};
  const ld = extractJobFromJsonLdStrings(raw.jsonLdStrings || []);
  return sanitizeExtractedJob({
    url: raw.url,
    company: ld?.company || raw.company || 'Company',
    title: ld?.title || raw.title || 'Job Posting',
    location: ld?.location || raw.location || '',
    salaryRangeText: ld?.salaryRangeText || '',
    postedDate: ld?.postedDate || '',
    jdText: ld?.jdText || raw.jdText || '',
  });
}

function renderAnalysis(data) {
  analysisSummary.classList.remove('hidden');
  scoreBadge.textContent = `${data.matchScore ?? 0}% match`;
  verdictBadge.className = `pill ${
    data.verdict === 'Yes' ? 'pill-yes' : data.verdict === 'No' ? 'pill-no' : 'pill-maybe'
  }`;
  verdictBadge.textContent = `Apply: ${data.verdict || 'Maybe'}`;

  clearEl(reasonsList);
  for (const r of (data.verdictReasons || []).slice(0, 3)) {
    const li = document.createElement('li');
    li.textContent = r;
    reasonsList.appendChild(li);
  }

  clearEl(flagsBox);
  if (Array.isArray(data.qualityFlags) && data.qualityFlags.length > 0) {
    flagsBox.classList.remove('hidden');
    for (const f of data.qualityFlags) {
      const div = document.createElement('div');
      div.textContent = `Flag — ${f.label}: ${f.reason}`;
      flagsBox.appendChild(div);
    }
  } else {
    flagsBox.classList.add('hidden');
  }

  if (data.duplicateDetected) {
    dupWarnBox.classList.remove('hidden');
    dupWarnBox.textContent = 'Already in Tracker: matching job found.';
    overrideSaveBtn.classList.remove('hidden');
  } else {
    dupWarnBox.classList.add('hidden');
    overrideSaveBtn.classList.add('hidden');
  }
}

async function runAnalyze() {
  if (!extractedJob) return;
  analyzeBtn.disabled = true;
  analyzeBtn.textContent = 'Scoring...';
  try {
    const res = await chrome.runtime.sendMessage({ type: 'ANALYZE_JOB', job: extractedJob });
    if (!res?.ok) throw new Error(res?.error || 'Could not score posting');
    renderAnalysis(res.data);
  } catch (err) {
    setAlert('err', err.message);
  } finally {
    analyzeBtn.disabled = false;
    analyzeBtn.textContent = 'Score & Check';
  }
}

async function runSaveJob(overrideDuplicate = false) {
  if (!extractedJob) return;
  setAlert('', '');
  saveJobBtn.disabled = true;
  overrideSaveBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'SAVE_JOB',
      job: {
        ...extractedJob,
        link: extractedJob.url,
        overrideDuplicate,
      },
    });
    if (!res?.ok) {
      if (res?.code === 'DUPLICATE_JOB') {
        dupWarnBox.classList.remove('hidden');
        dupWarnBox.textContent =
          'Duplicate detected in your Tracker. Click "Save Anyway" to add another copy.';
        overrideSaveBtn.classList.remove('hidden');
        return;
      }
      throw new Error(res?.error || 'Could not save job.');
    }
    dupWarnBox.classList.add('hidden');
    overrideSaveBtn.classList.add('hidden');
    setAlert('ok', 'Job saved to your encrypted Tracker with an initial snapshot.');
  } catch (err) {
    setAlert('err', err.message);
  } finally {
    saveJobBtn.disabled = false;
    overrideSaveBtn.disabled = false;
  }
}

optionsBtn.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

openPanelBtn.addEventListener('click', async () => {
  if (currentTab?.id && chrome.sidePanel?.open) {
    await chrome.sidePanel.open({ tabId: currentTab.id });
    window.close();
  }
});

analyzeBtn.addEventListener('click', runAnalyze);
saveJobBtn.addEventListener('click', () => runSaveJob(false));
overrideSaveBtn.addEventListener('click', () => runSaveJob(true));

scanFillBtn.addEventListener('click', async () => {
  if (!currentTab?.id) return;
  setAlert('', '');
  scanFillBtn.disabled = true;
  try {
    if (!cachedBundle) {
      const bRes = await chrome.runtime.sendMessage({ type: 'GET_AUTOFILL_BUNDLE' });
      if (!bRes?.ok) throw new Error(bRes?.error || 'Failed to fetch autofill bundle');
      cachedBundle = bRes.data;
    }

    const scanRes = await chrome.scripting.executeScript({
      target: { tabId: currentTab.id },
      func: pageScanFormFields,
    });
    const fields = scanRes?.[0]?.result || [];
    const mapped = mapFormFieldsToProfile({
      fields,
      profile: cachedBundle.profile || {},
      savedAnswers: cachedBundle.savedAnswers || [],
    });

    const toFill = mapped
      .filter((m) => m.selected && m.suggestedValue)
      .map((m) => ({ fieldKey: m.fieldKey, value: m.suggestedValue }));

    if (toFill.length === 0) {
      autofillStatus.textContent = `Scanned ${fields.length} visible field(s); no unfilled profile matches needed.`;
      return;
    }

    const fillRes = await chrome.scripting.executeScript({
      target: { tabId: currentTab.id },
      func: pageFillFormFields,
      args: [toFill],
    });
    const filledCount = fillRes?.[0]?.result?.filledCount || 0;
    autofillStatus.textContent = `Filled ${filledCount} field(s) out of ${mapped.length} matched. Review before submitting.`;
    setAlert('ok', `Autofilled ${filledCount} field(s).`);
  } catch (err) {
    setAlert('err', err.message);
  } finally {
    scanFillBtn.disabled = false;
  }
});

downloadResumeBtn.addEventListener('click', async () => {
  const resumeId = resumeSelect.value;
  if (!resumeId) return;
  downloadResumeBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'DOWNLOAD_RESUME_BYTES', resumeId });
    if (!res?.ok) throw new Error(res?.error || 'Resume download failed');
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
    setAlert('ok', `Downloaded ${a.download}`);
  } catch (err) {
    setAlert('err', err.message);
  } finally {
    downloadResumeBtn.disabled = false;
  }
});

async function init() {
  currentTab = await getActiveTab();
  const statusRes = await chrome.runtime.sendMessage({ type: 'CHECK_STATUS' });
  if (!statusRes?.ok) {
    connSubtitle.textContent = 'Not connected — open Options';
    setAlert('warn', statusRes?.error || 'Connect your extension token in Options.');
  } else {
    connSubtitle.textContent = `Connected: ${statusRes.data.user?.name || 'User'}`;
    const bRes = await chrome.runtime.sendMessage({ type: 'GET_AUTOFILL_BUNDLE' });
    if (bRes?.ok && bRes.data) {
      cachedBundle = bRes.data;
      clearEl(resumeSelect);
      for (const r of bRes.data.resumes || []) {
        const opt = document.createElement('option');
        opt.value = r._id;
        opt.textContent = `${r.title}${r.isMaster ? ' (Master)' : r.isBaseVersion ? ' (Base)' : ''}`;
        resumeSelect.appendChild(opt);
      }
      if ((bRes.data.resumes || []).length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'No resumes saved yet';
        resumeSelect.appendChild(opt);
      }
    }
  }

  if (currentTab?.id && /^https?:\/\//i.test(currentTab.url || '')) {
    try {
      extractedJob = await extractTabJob(currentTab.id);
      jobTitleEl.textContent = extractedJob.title;
      jobMetaEl.textContent = `${extractedJob.company}${extractedJob.location ? ` • ${extractedJob.location}` : ''} (${extractedJob.source})`;
      if (statusRes?.ok && extractedJob.jdText.length >= 60) {
        await runAnalyze();
      }
    } catch {
      jobTitleEl.textContent = currentTab.title || 'Active Tab';
      jobMetaEl.textContent = 'Click Score & Check or open Side Panel on a job posting.';
    }
  } else {
    jobTitleEl.textContent = 'Open a http/https job page';
    jobMetaEl.textContent = 'Chrome restricts scripting on chrome:// internal pages.';
  }
}

init();
