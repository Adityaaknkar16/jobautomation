/**
 * Floating Shadow DOM Score Overlay injected strictly on supported public ATS boards.
 * Renders all text via `textContent` (never innerHTML) to prevent DOM XSS from job page content.
 * Never clicks submit buttons or triggers automated actions.
 */
(function () {
  if (window.__jobpilotOverlayInjected) return;
  window.__jobpilotOverlayInjected = true;

  function inferPlatform() {
    const h = window.location.hostname.toLowerCase();
    if (h.includes('greenhouse.io')) return 'Greenhouse';
    if (h.includes('lever.co')) return 'Lever';
    if (h.includes('ashbyhq.com')) return 'Ashby';
    if (h.includes('workable.com')) return 'Workable';
    if (h.includes('myworkdayjobs.com')) return 'Workday';
    if (h.includes('smartrecruiters.com')) return 'SmartRecruiters';
    return 'ATS Board';
  }

  function extractJobData() {
    const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
    let ldJob = null;
    for (const sc of scripts) {
      try {
        const parsed = JSON.parse(sc.textContent || '{}');
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed['@graph'])
            ? parsed['@graph']
            : [parsed];
        for (const item of list) {
          const types = Array.isArray(item?.['@type']) ? item['@type'] : [item?.['@type']];
          if (types.some((t) => String(t).toLowerCase() === 'jobposting')) {
            const org = item.hiringOrganization;
            const company = typeof org === 'string' ? org : org?.name || '';
            const loc = Array.isArray(item.jobLocation) ? item.jobLocation[0] : item.jobLocation;
            const addr = loc?.address;
            const locStr =
              typeof addr === 'string'
                ? addr
                : [addr?.addressLocality, addr?.addressRegion, addr?.addressCountry]
                    .filter(Boolean)
                    .join(', ');
            ldJob = {
              title: String(item.title || '').trim(),
              company: String(company || '').trim(),
              location: String(locStr || '').trim(),
              postedDate: item.datePosted || '',
              jdText: String(item.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
            };
            break;
          }
        }
        if (ldJob) break;
      } catch {
        // ignore invalid JSON-LD
      }
    }

    const pick = (sels) => {
      for (const s of sels) {
        const el = document.querySelector(s);
        if (el?.textContent?.trim()) return el.textContent.trim();
      }
      return '';
    };

    const title =
      ldJob?.title ||
      pick(['h1.app-title', '.posting-headline h2', 'h1[data-automation-id="jobPostingHeader"]', 'h1']) ||
      document.title;
    const company =
      ldJob?.company ||
      pick(['.company-name', '[data-automation-id="companyName"]']) ||
      document.querySelector('meta[property="og:site_name"]')?.getAttribute('content') ||
      window.location.pathname.split('/').filter(Boolean)[0] ||
      'Company';
    const location =
      ldJob?.location ||
      pick(['.location', '.posting-categories .location', '[data-automation-id="locations"]']);
    const jdText =
      ldJob?.jdText ||
      pick(['#content', '.posting-page .content', '[data-automation-id="jobPostingDescription"]', 'main']) ||
      document.body?.innerText?.slice(0, 20000) ||
      '';

    return {
      url: window.location.href,
      source: inferPlatform(),
      title: String(title || '').slice(0, 200),
      company: String(company || '').slice(0, 160),
      location: String(location || '').slice(0, 160),
      postedDate: ldJob?.postedDate || '',
      jdText: String(jdText || '').slice(0, 80000),
    };
  }

  function renderOverlay(analysis, jobData) {
    const existingHost = document.getElementById('jobpilot-overlay-host');
    if (existingHost) existingHost.remove();

    const host = document.createElement('div');
    host.id = 'jobpilot-overlay-host';
    host.style.cssText = 'position:fixed;bottom:18px;right:18px;z-index:2147483647;font-family:system-ui,-apple-system,sans-serif;';
    const shadow = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = `
      .jp-card { width: 320px; background: #0f172a; color: #f8fafc; border: 1px solid #334155; border-radius: 14px; box-shadow: 0 12px 32px rgba(0,0,0,0.35); padding: 14px; font-size: 12px; line-height: 1.45; }
      .jp-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
      .jp-brand { font-weight: 700; font-size: 13px; color: #f8fafc; }
      .jp-badges { display: flex; gap: 6px; align-items: center; }
      .jp-pill { padding: 3px 8px; border-radius: 999px; font-weight: 700; font-size: 11px; }
      .jp-yes { background: rgba(16,185,129,0.2); color: #6ee7b7; border: 1px solid rgba(16,185,129,0.4); }
      .jp-maybe { background: rgba(245,158,11,0.2); color: #fcd34d; border: 1px solid rgba(245,158,11,0.4); }
      .jp-no { background: rgba(244,63,94,0.2); color: #fda4af; border: 1px solid rgba(244,63,94,0.4); }
      .jp-score { background: #1e293b; color: #93c5fd; border: 1px solid #334155; }
      .jp-dup { background: rgba(245,158,11,0.16); color: #fde68a; border: 1px solid rgba(245,158,11,0.4); border-radius: 8px; padding: 6px 8px; margin-bottom: 8px; font-size: 11px; }
      .jp-list { margin: 6px 0; padding-left: 16px; color: #cbd5e1; }
      .jp-flags { margin-top: 8px; padding: 8px; border-radius: 8px; background: rgba(245,158,11,0.1); border: 1px solid rgba(245,158,11,0.3); color: #fde68a; }
      .jp-actions { display: flex; gap: 6px; margin-top: 10px; flex-wrap: wrap; }
      button { cursor: pointer; border-radius: 8px; padding: 7px 10px; font-size: 11px; font-weight: 600; border: 1px solid #334155; background: #1e293b; color: #f8fafc; }
      button:hover { background: #334155; }
      .jp-primary { background: #4f46e5; border-color: #6366f1; color: #fff; flex: 1; }
      .jp-primary:hover { background: #4338ca; }
      .jp-close { background: transparent; border: none; color: #94a3b8; font-size: 14px; padding: 2px 6px; }
      .jp-msg { margin-top: 8px; font-size: 11px; color: #86efac; }
    `;

    const card = document.createElement('div');
    card.className = 'jp-card';

    const head = document.createElement('div');
    head.className = 'jp-head';

    const brand = document.createElement('span');
    brand.className = 'jp-brand';
    brand.textContent = 'JobPilot Score';

    const badges = document.createElement('div');
    badges.className = 'jp-badges';

    const scorePill = document.createElement('span');
    scorePill.className = 'jp-pill jp-score';
    scorePill.textContent = `${analysis.matchScore ?? 0}% match`;

    const verdictPill = document.createElement('span');
    const vClass =
      analysis.verdict === 'Yes'
        ? 'jp-yes'
        : analysis.verdict === 'No'
          ? 'jp-no'
          : 'jp-maybe';
    verdictPill.className = `jp-pill ${vClass}`;
    verdictPill.textContent = `Apply: ${analysis.verdict || 'Maybe'}`;

    const closeBtn = document.createElement('button');
    closeBtn.className = 'jp-close';
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.title = 'Hide overlay on this page';
    closeBtn.addEventListener('click', () => host.remove());

    badges.append(scorePill, verdictPill, closeBtn);
    head.append(brand, badges);
    card.append(head);

    if (analysis.duplicateDetected) {
      const dupBox = document.createElement('div');
      dupBox.className = 'jp-dup';
      dupBox.textContent = 'Already tracked: a matching posting is in your JobPilot Tracker.';
      card.append(dupBox);
    }

    if (Array.isArray(analysis.verdictReasons) && analysis.verdictReasons.length > 0) {
      const ul = document.createElement('ul');
      ul.className = 'jp-list';
      for (const reason of analysis.verdictReasons.slice(0, 3)) {
        const li = document.createElement('li');
        li.textContent = reason;
        ul.append(li);
      }
      card.append(ul);
    }

    if (Array.isArray(analysis.qualityFlags) && analysis.qualityFlags.length > 0) {
      const fBox = document.createElement('div');
      fBox.className = 'jp-flags';
      const titleEl = document.createElement('div');
      titleEl.style.fontWeight = '700';
      titleEl.textContent = `Quality Flags (${analysis.qualityFlags.length})`;
      fBox.append(titleEl);
      for (const flag of analysis.qualityFlags.slice(0, 3)) {
        const line = document.createElement('div');
        line.textContent = `• ${flag.label}: ${flag.reason}`;
        fBox.append(line);
      }
      card.append(fBox);
    }

    const actions = document.createElement('div');
    actions.className = 'jp-actions';

    const saveBtn = document.createElement('button');
    saveBtn.className = 'jp-primary';
    saveBtn.type = 'button';
    saveBtn.textContent = analysis.duplicateDetected ? 'Save Again' : 'Save to Tracker';

    const msgEl = document.createElement('div');
    msgEl.className = 'jp-msg';

    saveBtn.addEventListener('click', () => {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
      chrome.runtime.sendMessage(
        {
          type: 'SAVE_JOB',
          job: {
            ...jobData,
            link: jobData.url,
            overrideDuplicate: Boolean(analysis.duplicateDetected),
          },
        },
        (resp) => {
          if (resp?.ok) {
            saveBtn.textContent = 'Saved ✓';
            msgEl.textContent = 'Saved to your encrypted JobPilot Tracker.';
          } else {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Retry Save';
            msgEl.style.color = '#fda4af';
            msgEl.textContent = resp?.error || 'Could not save job.';
          }
        }
      );
    });

    const panelBtn = document.createElement('button');
    panelBtn.type = 'button';
    panelBtn.textContent = 'Autofill & Q&A';
    panelBtn.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' });
    });

    actions.append(saveBtn, panelBtn);
    card.append(actions, msgEl);

    shadow.append(style, card);
    document.body.append(host);
  }

  // Trigger non-intrusive analysis when an ATS posting page loads
  const job = extractJobData();
  if (job.jdText.length >= 60) {
    chrome.runtime.sendMessage({ type: 'ANALYZE_JOB', isAutoOverlay: true, job }, (resp) => {
      if (resp?.ok && resp.data) {
        renderOverlay(resp.data, job);
      }
    });
  }
})();
