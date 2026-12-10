import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  CheckSquare,
  ClipboardPaste,
  ExternalLink,
  GraduationCap,
  Info,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Trash2,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import { api } from '../lib/api.js';
import { RoleProfilePanel } from '../components/discovery/RoleProfilePanel.jsx';
import { DiscoveryStatusPanel } from '../components/discovery/DiscoveryStatusPanel.jsx';
import { SavedSearchesPanel } from '../components/discovery/SavedSearchesPanel.jsx';
import { SourceRegistryPanel } from '../components/discovery/SourceRegistryPanel.jsx';

const PLATFORM_OPTIONS = [
  {
    value: 'auto',
    label: 'Auto-Detect from URL (ATS / Career Page / RSS / Sitemap)',
    needsSlug: true,
    placeholder: 'https://company.com/careers or boards.greenhouse.io/stripe',
  },
  { value: 'arbeitnow', label: 'Arbeitnow (Public Job Board API)', needsSlug: false, placeholder: '' },
  { value: 'himalayas', label: 'Himalayas (Public Remote API)', needsSlug: false, placeholder: '' },
  { value: 'jobicy', label: 'Jobicy (Public Remote Jobs API)', needsSlug: false, placeholder: '' },
  { value: 'themuse', label: 'The Muse (Public Tech Jobs API)', needsSlug: false, placeholder: '' },
  { value: 'workingnomads', label: 'Working Nomads (Public Remote API)', needsSlug: false, placeholder: '' },
  { value: 'remotive', label: 'Remotive (Public Feed / API)', needsSlug: false, placeholder: '' },
  { value: 'remoteok', label: 'RemoteOK (Public API)', needsSlug: false, placeholder: '' },
  { value: 'weworkremotely', label: 'WeWorkRemotely (RSS)', needsSlug: false, placeholder: '' },
  { value: 'hn_hiring', label: "Hacker News Who's Hiring", needsSlug: false, placeholder: '' },
  { value: 'adzuna', label: 'Adzuna India (Requires ADZUNA_* Env Keys)', needsSlug: false, placeholder: '' },
  { value: 'jooble', label: 'Jooble (Requires JOOBLE_API_KEY)', needsSlug: false, placeholder: '' },
  { value: 'greenhouse', label: 'Greenhouse (Company Board)', needsSlug: true, placeholder: 'e.g. stripe (or full URL)' },
  { value: 'lever', label: 'Lever (Company Board)', needsSlug: true, placeholder: 'e.g. netflix (or full URL)' },
  { value: 'ashby', label: 'Ashby (Company Board)', needsSlug: true, placeholder: 'e.g. linear (or full URL)' },
  { value: 'workable', label: 'Workable (Company Board)', needsSlug: true, placeholder: 'e.g. company-slug (or full URL)' },
  { value: 'smartrecruiters', label: 'SmartRecruiters (Company Board)', needsSlug: true, placeholder: 'e.g. company-slug (or full URL)' },
  { value: 'recruitee', label: 'Recruitee (Company Board)', needsSlug: true, placeholder: 'e.g. company-slug (or full URL)' },
  { value: 'teamtailor', label: 'Teamtailor (Public RSS Feed)', needsSlug: true, placeholder: 'e.g. company-slug (or RSS URL)' },
  { value: 'personio', label: 'Personio (Public XML Feed)', needsSlug: true, placeholder: 'e.g. company-slug (or XML URL)' },
  { value: 'government', label: 'Official Indian Govt Portal (.gov.in / .nic.in)', needsSlug: true, placeholder: 'https://upsc.gov.in/whats-new' },
  { value: 'career_page', label: 'Company Career Page (Schema.org / Sitemap)', needsSlug: true, placeholder: 'https://company.com/careers' },
  { value: 'sitemap', label: 'Sitemap XML Jobs Feed', needsSlug: true, placeholder: 'https://company.com/sitemap.xml' },
  { value: 'rss', label: 'Custom RSS / Atom Feed', needsSlug: true, placeholder: 'https://company.com/jobs.rss' },
];

const STARTER_QUICK_PLATFORMS = [
  'arbeitnow',
  'himalayas',
  'jobicy',
  'themuse',
  'workingnomads',
  'remotive',
  'weworkremotely',
  'hn_hiring',
];

const STARTER_SOURCE_KEYS = [
  ...STARTER_QUICK_PLATFORMS.map((p) => `${p}:`),
  'themuse:internships',
  'themuse:india',
  'greenhouse:postman',
  'greenhouse:browserstack',
  'greenhouse:razorpay',
  'lever:meesho',
  'lever:atlassian',
  'greenhouse:stripe',
  'greenhouse:cloudflare',
  'greenhouse:databricks',
];

const PLATFORM_LABELS = {
  arbeitnow: 'Arbeitnow',
  himalayas: 'Himalayas',
  jobicy: 'Jobicy',
  themuse: 'The Muse',
  workingnomads: 'Working Nomads',
  remotive: 'Remotive',
  remoteok: 'RemoteOK',
  weworkremotely: 'WeWorkRemotely',
  hn_hiring: 'HN Hiring',
  adzuna: 'Adzuna',
  jooble: 'Jooble',
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  ashby: 'Ashby',
  workable: 'Workable',
  smartrecruiters: 'SmartRecruiters',
  recruitee: 'Recruitee',
  teamtailor: 'Teamtailor',
  personio: 'Personio',
  government: 'Official Govt Portal',
  career_page: 'Career Page',
  sitemap: 'Sitemap',
  rss: 'RSS / Atom',
  manual_capture: 'Captured',
  extension: 'Extension',
};

const VERDICT_BADGE_STYLES = {
  Yes: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300',
  Maybe: 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300',
  No: 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300',
  Apply:
    'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300',
  Borderline:
    'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300',
  Skip:
    'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300',
};

function isSafeHttpUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function splitCsv(text) {
  return String(text || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function isFresherFriendlyRole(job) {
  const title = String(job?.title || '');
  const blob = `${title} ${job?.description || ''}`.toLowerCase();
  if (/\b(senior|sr\.?|staff|principal|lead|architect|director|vp|manager|head\s+of)\b/i.test(title)) {
    return false;
  }
  const explicitFresher =
    /\b(fresher|entry[\s-]?level|new\s+grad|graduate|junior|jr\.?|intern(?:ship)?|trainee|associate|sde[\s-]?1|sde[\s-]?i|0\s*[-–to]+\s*[12]\s*(?:years?|yrs?))\b/i.test(
      blob
    );
  if (explicitFresher) return true;
  return !/(?:minimum|at\s+least|min\.?)?\s*([3-9]|1\d)\s*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:experience|exp)?/i.test(
    blob
  );
}

function renderJobTaxonomyBadges(job) {
  const workModeLabels = {
    remote: { label: 'Remote', cls: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' },
    wfo: { label: 'WFO / Onsite', cls: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300' },
    hybrid: { label: 'Hybrid', cls: 'bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300' },
  };
  const regionLabels = {
    india: { label: 'India', cls: 'bg-orange-50 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300' },
    worldwide: { label: 'Worldwide', cls: 'bg-teal-50 text-teal-700 dark:bg-teal-950/40 dark:text-teal-300' },
    other_countries: { label: 'Other Countries', cls: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300' },
  };
  const wm = workModeLabels[job?.workMode];
  const reg = regionLabels[job?.region];

  return (
    <>
      {job?.jobType === 'internship' && (
        <span className="rounded bg-violet-100 px-2 py-0.5 text-[10px] font-semibold text-violet-800 dark:bg-violet-950/50 dark:text-violet-200">
          Internship
        </span>
      )}
      {wm && (
        <span className={`rounded px-2 py-0.5 text-[10px] font-medium ${wm.cls}`}>
          {wm.label}
        </span>
      )}
      {reg && (
        <span className={`rounded px-2 py-0.5 text-[10px] font-medium ${reg.cls}`}>
          {reg.label}
        </span>
      )}
    </>
  );
}

export function DiscoveryPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState('inbox');
  const [inboxFilter, setInboxFilter] = useState('new');
  const [platformFilter, setPlatformFilter] = useState('all');
  const [regionFilter, setRegionFilter] = useState('all');
  const [workModeFilter, setWorkModeFilter] = useState('all');
  const [remoteTypeFilter, setRemoteTypeFilter] = useState('all');
  const [cityFilter, setCityFilter] = useState('');
  const [stateFilter, setStateFilter] = useState('');
  const [hasSalaryOnly, setHasSalaryOnly] = useState(false);
  const [sectorFilter, setSectorFilter] = useState('all');
  const [includeScam, setIncludeScam] = useState(false);
  const [postedWithinFilter, setPostedWithinFilter] = useState('all');
  const [lifecycleFilter, setLifecycleFilter] = useState('open');
  const [jobTypeFilter, setJobTypeFilter] = useState('all');
  const [searchText, setSearchText] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [minScoreFilter, setMinScoreFilter] = useState(0);
  const [scoreFilterInitialized, setScoreFilterInitialized] = useState(false);
  const [sortBy, setSortBy] = useState('priority');
  const [tierFilter, setTierFilter] = useState('all');
  const [includeExcluded, setIncludeExcluded] = useState(false);
  const [page, setPage] = useState(1);
  const [activeRunId, setActiveRunId] = useState(null);
  const [sourceSearchText, setSourceSearchText] = useState('');
  const [expandedJobId, setExpandedJobId] = useState(null);
  const [expandedJobDetails, setExpandedJobDetails] = useState({});
  const [loadingDetailId, setLoadingDetailId] = useState(null);

  const markJobSeen = async (id) => {
    if (!id) return;
    try {
      await api.post(`/discover/inbox/${id}/seen`, {});
      queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
    } catch {
      // Non-fatal UI enhancement
    }
  };

  const handleToggleJobDetail = async (job) => {
    const id = job._id;
    if (expandedJobId === id) {
      setExpandedJobId(null);
      return;
    }
    setExpandedJobId(id);
    if (job.isNewUnseen) {
      markJobSeen(id);
    }
    if (!job.description && !expandedJobDetails[id]) {
      setLoadingDetailId(id);
      try {
        const res = await api.get(`/discover/inbox/${id}`);
        if (res?.userJob) {
          setExpandedJobDetails((prev) => ({ ...prev, [id]: res.userJob }));
          queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
        }
      } catch {
        // Fallback cleanly if detail call is unavailable
      } finally {
        setLoadingDetailId(null);
      }
    }
  };
  const [verdictBreakdownJobId, setVerdictBreakdownJobId] = useState(null);
  const [selectedJobIds, setSelectedJobIds] = useState([]);
  const [sourceTestResults, setSourceTestResults] = useState({});
  const [discoveredCompaniesResult, setDiscoveredCompaniesResult] = useState(null);
  const [capturePreviewResult, setCapturePreviewResult] = useState(null);
  const [msg, setMsg] = useState({ type: '', text: '' });
  const [lastCrawlSummary, setLastCrawlSummary] = useState(null);

  // Instant Live Public Job Search
  const [quickForm, setQuickForm] = useState({
    keywordsText: '',
    locationsText: '',
    platforms: [...STARTER_QUICK_PLATFORMS, 'remoteok'],
    atsPlatform: '',
    companySlug: '',
    region: 'all',
    workMode: 'all',
    jobType: 'all',
    includeGlobalStarterBoards: true,
    matchProfile: true,
  });
  const [liveResults, setLiveResults] = useState(null);

  // Source creation form
  const [sourceForm, setSourceForm] = useState({
    name: '',
    platform: 'auto',
    companyIdentifier: '',
    keywordsText: '',
    locationsText: '',
    schedule: 'daily',
  });

  // Safe job board search link params
  const [searchParams, setSearchParams] = useState({
    role: 'Software Engineer',
    city: 'Remote',
    fresher: false,
  });
  const [fresherOnly, setFresherOnly] = useState(false);

  // Manual quick-add paste form
  const [pasteForm, setPasteForm] = useState({
    company: '',
    title: '',
    link: '',
    source: 'LinkedIn',
    location: '',
    salaryRangeText: '',
    jdText: '',
  });
  const [duplicateMatches, setDuplicateMatches] = useState([]);

  const selectedPlatformMeta =
    PLATFORM_OPTIONS.find((p) => p.value === sourceForm.platform) || PLATFORM_OPTIONS[0];

  const { data: profileData, isFetched: profileFetched } = useQuery({
    queryKey: ['profile'],
    queryFn: () => api.get('/profile'),
  });

  const { data: masterData, isFetched: masterFetched } = useQuery({
    queryKey: ['resumes', 'master'],
    queryFn: () => api.get('/resumes/master'),
  });

  const hasCandidateFileOrProfile = Boolean(
    masterData?.resume?.rawText?.trim() ||
      (profileData?.profile?.skills || []).length > 0 ||
      profileData?.profile?.currentTitle?.trim()
  );

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchText.trim()), 250);
    return () => clearTimeout(t);
  }, [searchText]);

  useEffect(() => {
    if (scoreFilterInitialized) return;
    if (profileFetched && masterFetched) {
      if (hasCandidateFileOrProfile) {
        setMinScoreFilter(20);
      }
      setScoreFilterInitialized(true);
    }
  }, [scoreFilterInitialized, profileFetched, masterFetched, hasCandidateFileOrProfile]);

  useEffect(() => {
    const p = profileData?.profile;
    if (p?.isFresher) {
      setFresherOnly(true);
      setSearchParams((prev) => ({
        role: p.currentTitle?.replace(/\s*\(fresher\)/i, '') || prev.role,
        city: p.city || p.country || prev.city,
        fresher: true,
      }));
    }
  }, [profileData?.profile?.isFresher]);

  useEffect(() => {
    setPage(1);
  }, [
    inboxFilter,
    tierFilter,
    includeExcluded,
    platformFilter,
    regionFilter,
    workModeFilter,
    remoteTypeFilter,
    cityFilter,
    stateFilter,
    hasSalaryOnly,
    sectorFilter,
    includeScam,
    postedWithinFilter,
    lifecycleFilter,
    jobTypeFilter,
    minScoreFilter,
    fresherOnly,
    sortBy,
    debouncedSearch,
  ]);

  const { data: sourcesData, isLoading: loadingSources, error: sourcesError } = useQuery({
    queryKey: ['sources'],
    queryFn: () => api.get('/sources'),
  });

  const {
    data: inboxData,
    isLoading: loadingInbox,
    error: inboxError,
    refetch: refetchInbox,
  } = useQuery({
    queryKey: [
      'jobs',
      'inbox',
      inboxFilter,
      tierFilter,
      includeExcluded,
      platformFilter,
      regionFilter,
      workModeFilter,
      remoteTypeFilter,
      cityFilter,
      stateFilter,
      hasSalaryOnly,
      sectorFilter,
      includeScam,
      postedWithinFilter,
      lifecycleFilter,
      jobTypeFilter,
      minScoreFilter,
      fresherOnly,
      sortBy,
      page,
      debouncedSearch,
    ],
    queryFn: () => {
      const qs = new URLSearchParams({
        view: 'inbox',
        status: inboxFilter,
        sort: sortBy,
        page: String(page),
        limit: '25',
      });
      if (tierFilter !== 'all') qs.set('tier', tierFilter);
      if (includeExcluded) qs.set('includeExcluded', 'true');
      if (platformFilter !== 'all') qs.set('platform', platformFilter);
      if (regionFilter !== 'all') qs.set('region', regionFilter);
      if (workModeFilter !== 'all') qs.set('workMode', workModeFilter);
      if (remoteTypeFilter !== 'all') qs.set('remoteType', remoteTypeFilter);
      if (cityFilter.trim()) qs.set('city', cityFilter.trim());
      if (stateFilter.trim()) qs.set('state', stateFilter.trim());
      if (hasSalaryOnly) qs.set('hasSalary', 'true');
      if (sectorFilter !== 'all') qs.set('sector', sectorFilter);
      if (includeScam) qs.set('includeScam', 'true');
      if (postedWithinFilter !== 'all') qs.set('postedWithin', postedWithinFilter);
      if (lifecycleFilter !== 'open') qs.set('lifecycleStatus', lifecycleFilter);
      if (jobTypeFilter !== 'all') qs.set('jobType', jobTypeFilter);
      if (minScoreFilter > 0) qs.set('minScore', String(minScoreFilter));
      if (fresherOnly) qs.set('fresher', 'true');
      if (debouncedSearch) qs.set('q', debouncedSearch);
      return api.get(`/jobs?${qs.toString()}`);
    },
  });

  const { data: activeRunData } = useQuery({
    queryKey: ['discovery', 'runs', activeRunId],
    queryFn: () => api.get(`/discovery/runs/${activeRunId}`),
    enabled: Boolean(activeRunId),
    refetchInterval: (query) => {
      const st = query.state.data?.run?.status;
      return !st || st === 'running' ? 1500 : false;
    },
  });

  useEffect(() => {
    const run = activeRunData?.run;
    if (!run || !activeRunId) return;
    if (run.processedSources > 0) {
      queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
      queryClient.invalidateQueries({ queryKey: ['sources'] });
    }
    if (run.status && run.status !== 'running') {
      queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
      queryClient.invalidateQueries({ queryKey: ['sources'] });
      queryClient.invalidateQueries({ queryKey: ['discover', 'status'] });
      setLastCrawlSummary(run.sourceResults || []);
      setActiveRunId(null);
      if (run.status === 'failed') {
        setMsg({
          type: 'error',
          text: run.errorMessage || 'Discovery run failed.',
        });
      } else {
        setMsg({
          type: 'success',
          text: `Discovery finished across ${run.processedSources} source(s): fetched ${run.fetchedCount}, matched ${run.matchedCount}, saved +${run.storedNew} new (${run.updatedCount} updated)${
            run.failedCount > 0 ? ` — ${run.failedCount} failed` : ''
          }.`,
        });
      }
    }
  }, [activeRunData, activeRunId, queryClient]);

  const { data: searchLinksData, refetch: refetchSearchLinks } = useQuery({
    queryKey: [
      'sources',
      'search-links',
      searchParams.role,
      searchParams.city,
      searchParams.fresher,
    ],
    queryFn: () =>
      api.get(
        `/sources/search-links?role=${encodeURIComponent(searchParams.role)}&city=${encodeURIComponent(searchParams.city)}&fresher=${searchParams.fresher ? 'true' : 'false'}`
      ),
  });

  const sources = sourcesData?.sources || [];
  const trackedCompaniesCount = sourcesData?.trackedCompaniesCount ?? sources.length;
  const filteredSourcesList = sources.filter((src) => {
    if (!sourceSearchText.trim()) return true;
    const q = sourceSearchText.trim().toLowerCase();
    return `${src.name} ${src.platform} ${src.companyIdentifier || ''}`.toLowerCase().includes(q);
  });
  const rawInboxJobs = inboxData?.jobs || [];
  const tierCounts = inboxData?.tierCounts || { tier1: 0, tier2: 0, tier3: 0, excluded: 0 };
  const scamCount = inboxData?.scamCount ?? 0;
  const standingScamNote = inboxData?.standingScamNote || 'A genuine employer never charges a fee for a job.';
  const lastUpdatedAt = inboxData?.lastUpdatedAt || null;
  const newSinceLastVisitCount = inboxData?.newSinceLastVisitCount ?? 0;
  const totalPages = inboxData?.totalPages ?? 1;
  const platformCounts = inboxData?.platformCounts || {};
  const regionCounts = inboxData?.regionCounts || {};
  const workModeCounts = inboxData?.workModeCounts || {};
  const jobTypeCounts = inboxData?.jobTypeCounts || {};
  const totalInboxCount = inboxData?.totalCount ?? rawInboxJobs.length;
  const searchLinks = searchLinksData?.links || [];
  const sourcesFailed = Boolean(sourcesError) && !sourcesData;
  const inboxFailed = Boolean(inboxError) && !inboxData;

  const configuredSourceKeys = new Set(
    sources.map((s) => `${s.platform}:${s.companyIdentifier || ''}`)
  );
  const missingStarterCount = STARTER_SOURCE_KEYS.filter(
    (k) => !configuredSourceKeys.has(k)
  ).length;

  const filteredInboxJobs = inboxFailed ? [] : rawInboxJobs.filter((job) => {
    if ((job.matchScore ?? 0) < minScoreFilter) return false;
    if (fresherOnly && !isFresherFriendlyRole(job)) return false;
    if (!searchText.trim()) return true;
    const hay = [job.company, job.title, job.location, job.platform, job.description]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    const terms = searchText.trim().toLowerCase().split(/[\s,]+/).filter(Boolean);
    return terms.every((t) => hay.includes(t));
  });

  const runDiscoveryMutation = useMutation({
    mutationFn: (opts) => {
      const payload = Array.isArray(opts)
        ? { sourceIds: opts, includeStarterPresets: false, async: true }
        : { ...(opts || {}), async: true };
      return api.post('/discovery/runs', payload);
    },
    onSuccess: (res) => {
      if (res?.run?._id) {
        setActiveRunId(res.run._id);
        setMsg({
          type: 'success',
          text: `Background discovery started across ${res.run.totalSources || 0} source(s). Jobs will appear in your Inbox as each batch saves...`,
        });
        return;
      }
      queryClient.invalidateQueries({ queryKey: ['sources'] });
      queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Discovery run failed.' }),
  });

  const rescoreInboxMutation = useMutation({
    mutationFn: () => api.post('/discover/rescore', {}),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
      setMsg({
        type: 'success',
        text: `Re-scored ${res?.updatedCount ?? 0} inbox job(s) against your latest Master Resume and Profile skills.`,
      });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Could not re-score inbox.' }),
  });

  const quickSearchMutation = useMutation({
    mutationFn: (payload) => api.post('/discover/quick-search', payload),
    onSuccess: (res) => {
      setLiveResults(res);
      setPage(1);
      queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
      queryClient.invalidateQueries({ queryKey: ['discover', 'status'] });
      const okCount = (res.sourceStatuses || []).filter((s) => s.status === 'ok').length;
      const errStatuses = (res.sourceStatuses || []).filter((s) => s.status === 'error');
      const savedNote = res.persisted
        ? ` — saved +${res.storedNew ?? 0} new / ${res.updatedCount ?? 0} updated to your Inbox database`
        : '';
      setMsg({
        type: res.jobs?.length > 0 || okCount > 0 ? 'success' : 'error',
        text:
          res.jobs?.length > 0
            ? `Found ${res.jobs.length} live matching job(s) across ${okCount} public source(s)${
                res.profileApplied ? ' matched to your resume & profile' : ''
              }${savedNote}.`
            : errStatuses.length > 0 && okCount === 0
              ? `Live search could not reach public feeds (${errStatuses[0].error}).`
              : quickForm.matchProfile && res.hasProfileOrResume
                ? `Searched ${okCount} public feed(s) — 0 matches fit your current keywords & resume filter. Try broader keywords or uncheck "Match my Resume & Profile".`
                : `Searched ${okCount} public feed(s) — 0 matches for your current keywords/location. Try broader keywords.`,
      });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Quick search failed.' }),
  });

  const createSourceMutation = useMutation({
    mutationFn: (payload) => api.post('/sources', payload),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['sources'] });
      setSourceForm({
        name: '',
        platform: 'auto',
        companyIdentifier: '',
        keywordsText: '',
        locationsText: '',
        schedule: 'daily',
      });
      const resolvedPlatform = res?.resolved?.platform || res?.source?.platform;
      setMsg({
        type: 'success',
        text: resolvedPlatform
          ? `Discovery source saved (${PLATFORM_LABELS[resolvedPlatform] || resolvedPlatform}).`
          : 'Discovery source saved.',
      });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Failed to add source.' }),
  });

  const testSourceMutation = useMutation({
    mutationFn: (id) => api.post(`/sources/${id}/test`, {}),
    onSuccess: (res, id) => {
      setSourceTestResults((prev) => ({ ...prev, [id]: res }));
      queryClient.invalidateQueries({ queryKey: ['discover', 'status'] });
    },
    onError: (err, id) => {
      setSourceTestResults((prev) => ({
        ...prev,
        [id]: { ok: false, error: err.message || 'Source test failed.' },
      }));
    },
  });

  const discoverCompaniesMutation = useMutation({
    mutationFn: () => api.post('/sources/discover-companies', {}),
    onSuccess: (res) => {
      setDiscoveredCompaniesResult(res);
      queryClient.invalidateQueries({ queryKey: ['sources'] });
      queryClient.invalidateQueries({ queryKey: ['discover', 'status'] });
      if (!res.configured) {
        setMsg({
          type: 'error',
          text:
            res.message ||
            'No Search API key configured (BRAVE_SEARCH_API_KEY, GOOGLE_SEARCH_API_KEY + GOOGLE_SEARCH_CX, or SERPAPI_KEY).',
        });
      } else {
        setMsg({
          type: 'success',
          text: `Discovered ${res.discoveredCount ?? 0} verified ATS company board(s) via ${res.providerUsed}.`,
        });
      }
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Company discovery failed.' }),
  });

  const seedPresetsMutation = useMutation({
    mutationFn: () => api.post('/sources/presets', {}),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['sources'] });
      setMsg({
        type: 'success',
        text: `Added ${res.added ?? 0} starter public job crawler source(s). Click "Run Discovery Now" to crawl live positions.`,
      });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Could not seed starter feeds.' }),
  });

  const toggleSourceMutation = useMutation({
    mutationFn: ({ id, enabled }) => api.patch(`/sources/${id}`, { enabled }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sources'] });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const deleteSourceMutation = useMutation({
    mutationFn: (id) => api.delete(`/sources/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sources'] });
      queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
      setMsg({ type: 'success', text: 'Discovery source deleted.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const saveInboxJobMutation = useMutation({
    mutationFn: (id) => api.post(`/discover/inbox/${id}/save`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
      setMsg({ type: 'success', text: 'Job saved to your Tracker (with initial snapshot).' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Could not save job.' }),
  });

  const statusInboxMutation = useMutation({
    mutationFn: ({ id, status }) => api.post(`/discover/inbox/${id}/status`, { status }),
    onSuccess: (_res, vars) => {
      queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
      const labels = {
        saved: 'Saved job to Tracker.',
        applied: 'Marked job as Applied.',
        dismissed: 'Dismissed job from Inbox.',
        new: 'Moved job back to New.',
      };
      setMsg({ type: 'success', text: labels[vars.status] || 'Updated job status.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Could not update status.' }),
  });

  const dismissInboxJobMutation = useMutation({
    mutationFn: (id) => api.post(`/discover/inbox/${id}/dismiss`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
      setMsg({ type: 'success', text: 'Job dismissed from inbox.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const unhideScamMutation = useMutation({
    mutationFn: (id) => api.post(`/discover/inbox/${id}/unhide-scam`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
      setMsg({ type: 'success', text: 'Flagged posting kept visible in your view.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const reportScamMutation = useMutation({
    mutationFn: (id) => api.post(`/discover/inbox/${id}/report-scam`, { reason: 'Reported as suspicious/scam by user' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
      setMsg({ type: 'success', text: `Reported and hidden. ${standingScamNote}` });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const bulkInboxMutation = useMutation({
    mutationFn: ({ ids, action }) => api.post('/discover/inbox/bulk', { ids, action }),
    onSuccess: (res) => {
      setSelectedJobIds([]);
      queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
      setMsg({
        type: 'success',
        text:
          res.action === 'save'
            ? `Saved ${res.affectedCount ?? 0} selected job(s) to your Tracker.`
            : `Dismissed ${res.affectedCount ?? 0} selected job(s) from Inbox.`,
      });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Bulk inbox action failed.' }),
  });

  const captureUrlMutation = useMutation({
    mutationFn: (payload) => api.post('/discover/capture', payload),
    onSuccess: (res) => {
      setCapturePreviewResult(res);
      if (res?.job) {
        setPasteForm((prev) => ({
          ...prev,
          company: res.job.company || prev.company,
          title: res.job.title || prev.title,
          location: res.job.location || prev.location,
          salaryRangeText: res.job.salaryRangeText || prev.salaryRangeText,
          jdText: res.job.description || prev.jdText,
          link: res.job.link || prev.link,
        }));
      }
      if (res?.stored) {
        queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
      }
      setMsg({
        type: 'success',
        text: res?.stored
          ? `Extracted & scored "${res.job?.title || 'Job'}" (${res.job?.matchScore ?? 0}% match) and added to Inbox.`
          : `Extracted & scored "${res.job?.title || 'Job'}" (${res.job?.matchScore ?? 0}% match).`,
      });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Could not extract URL/JD.' }),
  });

  const toggleJobSelection = (jobId) => {
    setSelectedJobIds((prev) =>
      prev.includes(jobId) ? prev.filter((id) => id !== jobId) : [...prev, jobId]
    );
  };

  const handleTailorFromInbox = async (job) => {
    try {
      if (job.savedJobId) {
        navigate(`/tailor?jobId=${encodeURIComponent(job.savedJobId)}`);
        return;
      }
      const res = await api.post(`/discover/inbox/${job._id}/save`, {});
      queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
      const targetId = res?.job?._id || res?.discoveredJob?.savedJobId || '';
      navigate(targetId ? `/tailor?jobId=${encodeURIComponent(targetId)}` : '/tailor');
    } catch (err) {
      setMsg({ type: 'error', text: err.message || 'Could not open Tailor for this job.' });
    }
  };

  const quickSaveMutation = useMutation({
    mutationFn: (payload) => api.post('/jobs', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
      setDuplicateMatches([]);
      setPasteForm({
        company: '',
        title: '',
        link: '',
        source: 'LinkedIn',
        location: '',
        salaryRangeText: '',
        jdText: '',
      });
      setMsg({ type: 'success', text: 'Pasted job saved to Tracker!' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Could not save pasted job.' }),
  });

  const handleQuickPasteSubmit = async (e, overrideDuplicate = false) => {
    e?.preventDefault();
    setMsg({ type: '', text: '' });

    try {
      if (!overrideDuplicate) {
        const dup = await api.post('/jobs/check-duplicate', {
          company: pasteForm.company,
          title: pasteForm.title,
          link: pasteForm.link,
          jdText: pasteForm.jdText,
        });
        if (dup?.duplicateDetected && dup.matches?.length > 0) {
          setDuplicateMatches(dup.matches);
          return;
        }
      }
      quickSaveMutation.mutate({ ...pasteForm, status: 'Saved', overrideDuplicate });
    } catch (err) {
      setMsg({ type: 'error', text: err.message || 'Duplicate check failed.' });
    }
  };

  const handleCreateSource = (e) => {
    e.preventDefault();
    setMsg({ type: '', text: '' });
    createSourceMutation.mutate({
      name: sourceForm.name.trim(),
      platform: sourceForm.platform,
      companyIdentifier: sourceForm.companyIdentifier.trim(),
      keywords: splitCsv(sourceForm.keywordsText),
      locations: splitCsv(sourceForm.locationsText),
      schedule: sourceForm.schedule,
      enabled: true,
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-white">
            <Radar className="h-6 w-6 text-brand-600" />
            <span>Job Discovery &amp; Quality Inbox</span>
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Browse open positions across job boards, filter by country or work mode, and save roles
            to your tracker.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => rescoreInboxMutation.mutate()}
            disabled={rescoreInboxMutation.isPending}
            className="btn-secondary"
            title="Recalculate match % and verdicts on existing inbox jobs using your Master Resume and Profile"
          >
            <Sparkles className="h-4 w-4 text-brand-600" />
            <span>{rescoreInboxMutation.isPending ? 'Scoring...' : 'Re-Score Inbox'}</span>
          </button>
          <button
            type="button"
            onClick={() =>
              runDiscoveryMutation.mutate({
                includeStarterPresets: missingStarterCount > 0 && sources.length <= 1,
              })
            }
            disabled={runDiscoveryMutation.isPending || Boolean(activeRunId)}
            className="btn-primary"
          >
            <RefreshCw
              className={`h-4 w-4 ${runDiscoveryMutation.isPending || Boolean(activeRunId) ? 'animate-spin' : ''}`}
            />
            <span>
              {activeRunId
                ? `Discovering (${activeRunData?.run?.processedSources ?? 0}/${activeRunData?.run?.totalSources ?? 0})...`
                : runDiscoveryMutation.isPending
                  ? 'Starting Run...'
                  : 'Run Discovery Now'}
            </span>
          </button>
        </div>
      </div>

      {activeRunId && activeRunData?.run && (
        <div className="rounded-lg border border-brand-200 bg-brand-50/80 px-4 py-3 text-xs text-brand-900 dark:border-brand-900/50 dark:bg-brand-950/30 dark:text-brand-200">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">
              Live Discovery Run in progress: {activeRunData.run.processedSources} /{' '}
              {activeRunData.run.totalSources} sources processed
            </span>
            <span>
              Fetched {activeRunData.run.fetchedCount ?? 0} · Matched{' '}
              {activeRunData.run.matchedCount ?? 0} · Saved +{activeRunData.run.storedNew ?? 0} new
              {activeRunData.run.failedCount > 0 ? ` · ${activeRunData.run.failedCount} failed` : ''}
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-brand-100 dark:bg-brand-900/60">
            <div
              className="h-full bg-brand-600 transition-all duration-300"
              style={{
                width: `${
                  activeRunData.run.totalSources > 0
                    ? Math.min(
                        100,
                        Math.round(
                          (activeRunData.run.processedSources / activeRunData.run.totalSources) * 100
                        )
                      )
                    : 10
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {msg.text && (
        <div
          className={`flex items-start gap-2 rounded-lg border px-4 py-3 text-sm ${
            msg.type === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200'
              : 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200'
          }`}
        >
          {msg.type === 'error' ? (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <div className="space-y-2">
            <span>{msg.text}</span>
            {Array.isArray(lastCrawlSummary) && lastCrawlSummary.length > 0 && (
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {lastCrawlSummary.map((r, idx) => (
                  <span
                    key={`${r.sourceId || idx}`}
                    className={`rounded px-2 py-0.5 font-medium ${
                      r.status === 'success'
                        ? 'bg-white/70 text-emerald-800 dark:bg-slate-900/60 dark:text-emerald-300'
                        : 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200'
                    }`}
                  >
                    {PLATFORM_LABELS[r.platform] || r.name}:{' '}
                    {r.status === 'success'
                      ? `${r.fetched} fetched (+${r.storedNew} new)`
                      : r.error || 'failed'}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Instant Live Public Search Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setMsg({ type: '', text: '' });
          quickSearchMutation.mutate({
            keywords: splitCsv(quickForm.keywordsText),
            locations: splitCsv(quickForm.locationsText),
            platforms: quickForm.platforms,
            atsPlatform: quickForm.atsPlatform,
            companySlug: quickForm.companySlug.trim(),
            region: quickForm.region,
            workMode: quickForm.workMode,
            jobType: quickForm.jobType,
            includeGlobalStarterBoards: quickForm.includeGlobalStarterBoards,
            matchProfile: quickForm.matchProfile,
          });
        }}
        className="card space-y-3 p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <Search className="h-4 w-4 text-brand-600" />
            <span>Quick Live Search (Open Public Job Feeds)</span>
          </h2>
          <div className="flex flex-wrap gap-3 text-xs text-slate-600 dark:text-slate-300">
            {[
              { id: 'arbeitnow', label: 'Arbeitnow' },
              { id: 'himalayas', label: 'Himalayas' },
              { id: 'jobicy', label: 'Jobicy' },
              { id: 'themuse', label: 'The Muse' },
              { id: 'workingnomads', label: 'Working Nomads' },
              { id: 'remotive', label: 'Remotive' },
              { id: 'remoteok', label: 'RemoteOK' },
              { id: 'weworkremotely', label: 'WeWorkRemotely' },
              { id: 'hn_hiring', label: 'HN Hiring' },
              { id: 'adzuna', label: 'Adzuna India' },
              { id: 'jooble', label: 'Jooble' },
            ].map((pf) => {
              const checked = quickForm.platforms.includes(pf.id);
              return (
                <label key={pf.id} className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setQuickForm((p) => ({
                        ...p,
                        platforms: e.target.checked
                          ? [...p.platforms, pf.id]
                          : p.platforms.filter((x) => x !== pf.id),
                      }))
                    }
                    className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                  />
                  <span>{pf.label}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-12">
          <input
            type="text"
            value={quickForm.keywordsText}
            onChange={(e) => setQuickForm((p) => ({ ...p, keywordsText: e.target.value }))}
            placeholder="Keywords (comma-separated, e.g. react, node, python)"
            className="input-field sm:col-span-4"
          />
          <input
            type="text"
            value={quickForm.locationsText}
            onChange={(e) => setQuickForm((p) => ({ ...p, locationsText: e.target.value }))}
            placeholder="Locations (optional, e.g. remote, india)"
            className="input-field sm:col-span-3"
          />
          <select
            value={quickForm.atsPlatform}
            onChange={(e) => setQuickForm((p) => ({ ...p, atsPlatform: e.target.value }))}
            className="input-field sm:col-span-2"
          >
            <option value="">+ Optional ATS</option>
            <option value="greenhouse">Greenhouse</option>
            <option value="lever">Lever</option>
            <option value="ashby">Ashby</option>
            <option value="workable">Workable</option>
            <option value="smartrecruiters">SmartRecruiters</option>
            <option value="recruitee">Recruitee</option>
            <option value="teamtailor">Teamtailor</option>
            <option value="personio">Personio</option>
          </select>
          <input
            type="text"
            value={quickForm.companySlug}
            onChange={(e) => setQuickForm((p) => ({ ...p, companySlug: e.target.value }))}
            placeholder="Company slug (e.g. stripe)"
            disabled={!quickForm.atsPlatform}
            className="input-field sm:col-span-2"
          />
          <button
            type="submit"
            disabled={
              quickSearchMutation.isPending ||
              (!quickForm.includeGlobalStarterBoards &&
                quickForm.platforms.length === 0 &&
                !(quickForm.atsPlatform && quickForm.companySlug.trim()))
            }
            className="btn-primary sm:col-span-1"
          >
            {quickSearchMutation.isPending ? '...' : 'Search'}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <select
            value={quickForm.jobType}
            onChange={(e) => setQuickForm((p) => ({ ...p, jobType: e.target.value }))}
            className="input-field w-auto py-1.5 text-xs"
            aria-label="Filter Quick Search by job type"
          >
            <option value="all">Jobs &amp; Internships</option>
            <option value="internship">Internships Only</option>
            <option value="full_time">Full-Time Jobs Only</option>
          </select>

          <select
            value={quickForm.workMode}
            onChange={(e) => setQuickForm((p) => ({ ...p, workMode: e.target.value }))}
            className="input-field w-auto py-1.5 text-xs"
            aria-label="Filter Quick Search by work mode"
          >
            <option value="all">All Work Modes (Remote + WFO + Hybrid)</option>
            <option value="remote">Remote Only</option>
            <option value="wfo">Work From Office (WFO / Onsite)</option>
            <option value="hybrid">Hybrid</option>
          </select>

          <select
            value={quickForm.region}
            onChange={(e) => setQuickForm((p) => ({ ...p, region: e.target.value }))}
            className="input-field w-auto py-1.5 text-xs"
            aria-label="Filter Quick Search by country or region"
          >
            <option value="all">All Countries &amp; Remote</option>
            <option value="india">India (WFO + India Remote)</option>
            <option value="worldwide">Worldwide Remote</option>
            <option value="other_countries">Other Countries (US / EU / UK / APAC)</option>
          </select>

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={Boolean(quickForm.includeGlobalStarterBoards)}
              onChange={(e) =>
                setQuickForm((p) => ({ ...p, includeGlobalStarterBoards: e.target.checked }))
              }
              className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
            />
            <span>Include India WFO &amp; Global Company Boards + Internships</span>
          </label>

          <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={Boolean(quickForm.matchProfile)}
              onChange={(e) =>
                setQuickForm((p) => ({ ...p, matchProfile: e.target.checked }))
              }
              className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
            />
            <span>Match my Resume &amp; Profile</span>
          </label>
        </div>

        {liveResults && (
          <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap gap-2">
                {(liveResults.sourceStatuses || []).map((st, idx) => (
                  <span
                    key={idx}
                    className={`rounded px-2 py-0.5 font-medium ${
                      st.status === 'ok'
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                    }`}
                  >
                    {st.platform}: {st.status === 'ok' ? `${st.fetchedCount} fetched` : st.error}
                  </span>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setLiveResults(null)}
                className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              >
                Clear live results
              </button>
            </div>

            {liveResults.jobs?.length > 0 && (
              <div className="max-h-96 space-y-2.5 overflow-y-auto pr-1">
                {liveResults.jobs.map((job, idx) => {
                  const safeLink = isSafeHttpUrl(job.link);
                  const verdictStyle =
                    VERDICT_BADGE_STYLES[job.verdict] || VERDICT_BADGE_STYLES.Maybe;
                  return (
                    <div
                      key={`${job.canonicalUrlHash || idx}`}
                      className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {safeLink ? (
                            <a
                              href={job.link}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-semibold text-slate-900 hover:text-brand-600 dark:text-white dark:hover:text-brand-400"
                            >
                              <span>{job.title}</span>
                              <ExternalLink className="h-3 w-3 shrink-0" />
                            </a>
                          ) : (
                            <span className="font-semibold text-slate-900 dark:text-white">
                              {job.title}
                            </span>
                          )}
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            {job.platform}
                          </span>
                          {renderJobTaxonomyBadges(job)}
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                            {job.matchScore ?? 0}% match
                          </span>
                          <span className={`rounded border px-1.5 py-0.5 font-semibold ${verdictStyle}`}>
                            Apply: {job.verdict || 'Maybe'}
                          </span>
                        </div>
                        <p className="text-slate-600 dark:text-slate-400">
                          {job.company}
                          {job.location ? ` • ${job.location}` : ''}
                          {job.salaryRangeText ? ` • ${job.salaryRangeText}` : ''}
                        </p>
                        {job.matchedSkills?.length > 0 && (
                          <p className="text-[11px] text-emerald-700 dark:text-emerald-300">
                            Matched from your file/profile: {job.matchedSkills.join(', ')}
                          </p>
                        )}
                        {job.qualityFlags?.length > 0 && (
                          <p className="text-amber-700 dark:text-amber-300">
                            Flags: {job.qualityFlags.map((f) => f.label).join(', ')}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        {safeLink && (
                          <a
                            href={job.link}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn-secondary px-3 py-1.5 text-xs"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            <span>Open Listing</span>
                          </a>
                        )}

                        <button
                          type="button"
                          disabled={quickSaveMutation.isPending}
                          onClick={() =>
                            quickSaveMutation.mutate({
                              company: job.company,
                              title: job.title,
                              link: job.link,
                              source: job.platform,
                              location: job.location,
                              salaryRangeText: job.salaryRangeText || '',
                              postedDate: job.postedDate || '',
                              jdText: job.description || '',
                              status: 'Saved',
                              overrideDuplicate: true,
                            })
                          }
                          className="btn-primary shrink-0 px-3 py-1.5 text-xs"
                        >
                          <BookmarkPlus className="h-3.5 w-3.5" />
                          <span>Save to Tracker</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </form>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
        {[
          { id: 'inbox', label: `Jobs Inbox (${totalInboxCount})` },
          { id: 'profile', label: 'Role Profile' },
          { id: 'sources', label: `Sources & Companies (${trackedCompaniesCount})` },
          { id: 'saved_searches', label: 'Saved Searches' },
          { id: 'status', label: 'Status & Debugger' },
          { id: 'search', label: 'Safe Links & Capture' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
              activeTab === tab.id
                ? 'bg-brand-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* TAB 1: JOBS INBOX */}
      {activeTab === 'inbox' && (
        <div className="space-y-4">
          {missingStarterCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand-200 bg-brand-50/70 px-4 py-2.5 text-xs text-brand-900 dark:border-brand-900/50 dark:bg-brand-950/30 dark:text-brand-200">
              <span>
                Add {missingStarterCount} more open public source(s) covering{' '}
                <strong>Internships</strong>, <strong>India WFO</strong> (Postman, Razorpay,
                BrowserStack, Meesho, Atlassian, The Muse India),{' '}
                <strong>Other Countries</strong> (Arbeitnow Europe, Stripe, Cloudflare, Databricks),
                and <strong>Worldwide Remote</strong>!
              </span>
              <button
                type="button"
                onClick={() => runDiscoveryMutation.mutate({ includeStarterPresets: true })}
                disabled={runDiscoveryMutation.isPending}
                className="btn-primary shrink-0 px-3 py-1.5 text-xs"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${runDiscoveryMutation.isPending ? 'animate-spin' : ''}`}
                />
                <span>
                  {runDiscoveryMutation.isPending
                    ? 'Crawling All Websites...'
                    : 'Enable India WFO, Internships & Global Feeds'}
                </span>
              </button>
            </div>
          )}

          <div className="card space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <span>
                Last updated:{' '}
                <strong className="text-slate-700 dark:text-slate-200">
                  {lastUpdatedAt ? new Date(lastUpdatedAt).toLocaleString() : 'Not run yet'}
                </strong>
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-2.5 py-0.5 font-semibold text-brand-700 dark:bg-brand-950/50 dark:text-brand-300">
                {newSinceLastVisitCount} new since your last visit
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {['new', 'saved', 'applied', 'dismissed', 'all'].map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => {
                      setInboxFilter(status);
                      setPlatformFilter('all');
                    }}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize transition ${
                      inboxFilter === status
                        ? 'bg-brand-100 text-brand-800 dark:bg-brand-500/20 dark:text-brand-200'
                        : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
                    }`}
                  >
                    {status}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => setFresherOnly((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                    fresherOnly
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  <GraduationCap className="h-3.5 w-3.5" />
                  <span>{fresherOnly ? 'Fresher / Entry-Level Only: ON' : 'Fresher / 0–2 yr Filter'}</span>
                </button>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="Filter inbox..."
                    className="input-field pl-8 text-xs sm:w-52"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                  <span>Min score:</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={minScoreFilter}
                    onChange={(e) => setMinScoreFilter(Number(e.target.value) || 0)}
                    className="input-field w-16 py-1 text-xs"
                  />
                </label>
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value)}
                  aria-label="Sort inbox jobs"
                  className="input-field w-auto py-1.5 text-xs"
                >
                  <option value="priority">Sort: India-First Priority</option>
                  <option value="match">Sort: Best Match %</option>
                  <option value="recent">Sort: Most Recent</option>
                </select>
              </div>
            </div>

            {/* India-First Location Priority Tiers */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-[11px] dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium text-slate-500 dark:text-slate-400">
                  Location Priority:
                </span>
                {[
                  { id: 'all', label: 'All Eligible' },
                  { id: '1', label: `Tier 1 · India (${tierCounts.tier1 || 0})` },
                  { id: '2', label: `Tier 2 · Worldwide/APAC (${tierCounts.tier2 || 0})` },
                  { id: '3', label: `Tier 3 · Timezone (${tierCounts.tier3 || 0})` },
                  ...(includeExcluded
                    ? [{ id: '4', label: `Excluded (${tierCounts.excluded || 0})` }]
                    : []),
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setTierFilter(opt.id)}
                    className={`rounded-full px-2.5 py-1 font-medium transition ${
                      tierFilter === opt.id
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={includeExcluded}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setIncludeExcluded(next);
                    if (!next && tierFilter === '4') setTierFilter('all');
                  }}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600"
                />
                <span>Show excluded locations ({tierCounts.excluded || 0})</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-2.5 text-[11px] dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-1">
                <span className="font-medium text-slate-500 dark:text-slate-400">Resume Fit:</span>
                {[
                  { id: 20, label: 'Recommended (20%+)' },
                  { id: 45, label: 'Strong Match (45%+)' },
                  { id: 0, label: 'All Results' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setMinScoreFilter(opt.id)}
                    className={`rounded-full px-2.5 py-1 font-medium transition ${
                      minScoreFilter === opt.id
                        ? 'bg-brand-600 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <span className="font-medium text-slate-500 dark:text-slate-400">Type:</span>
                {[
                  { id: 'all', label: 'All Types' },
                  {
                    id: 'full_time',
                    label: `Full-Time${jobTypeCounts.full_time ? ` (${jobTypeCounts.full_time})` : ''}`,
                  },
                  {
                    id: 'internship',
                    label: `Internships${jobTypeCounts.internship ? ` (${jobTypeCounts.internship})` : ''}`,
                  },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setJobTypeFilter(opt.id)}
                    className={`rounded-full px-2.5 py-1 font-medium transition ${
                      jobTypeFilter === opt.id
                        ? 'bg-violet-600 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <span className="font-medium text-slate-500 dark:text-slate-400">Work Mode:</span>
                {[
                  { id: 'all', label: 'All Modes' },
                  {
                    id: 'remote',
                    label: `Remote${workModeCounts.remote ? ` (${workModeCounts.remote})` : ''}`,
                  },
                  {
                    id: 'wfo',
                    label: `WFO / Onsite${workModeCounts.wfo ? ` (${workModeCounts.wfo})` : ''}`,
                  },
                  {
                    id: 'hybrid',
                    label: `Hybrid${workModeCounts.hybrid ? ` (${workModeCounts.hybrid})` : ''}`,
                  },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setWorkModeFilter(opt.id)}
                    className={`rounded-full px-2.5 py-1 font-medium transition ${
                      workModeFilter === opt.id
                        ? 'bg-amber-600 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <span className="font-medium text-slate-500 dark:text-slate-400">Country:</span>
                {[
                  { id: 'all', label: 'All Countries' },
                  {
                    id: 'india',
                    label: `India${regionCounts.india ? ` (${regionCounts.india})` : ''}`,
                  },
                  {
                    id: 'worldwide',
                    label: `Worldwide Remote${regionCounts.worldwide ? ` (${regionCounts.worldwide})` : ''}`,
                  },
                  {
                    id: 'other_countries',
                    label: `Other Countries${regionCounts.other_countries ? ` (${regionCounts.other_countries})` : ''}`,
                  },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setRegionFilter(opt.id)}
                    className={`rounded-full px-2.5 py-1 font-medium transition ${
                      regionFilter === opt.id
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-2.5 text-[11px] dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-1">
                <span className="font-medium text-slate-500 dark:text-slate-400">Posted:</span>
                {[
                  { id: 'all', label: 'Any Time' },
                  { id: '24h', label: 'Last 24h' },
                  { id: '3d', label: '3 Days' },
                  { id: '7d', label: '7 Days' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPostedWithinFilter(opt.id)}
                    className={`rounded-full px-2.5 py-1 font-medium transition ${
                      postedWithinFilter === opt.id
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <span className="font-medium text-slate-500 dark:text-slate-400">Lifecycle:</span>
                {[
                  { id: 'open', label: 'Open' },
                  { id: 'closed', label: 'Closed' },
                  { id: 'all', label: 'All' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setLifecycleFilter(opt.id)}
                    className={`rounded-full px-2.5 py-1 font-medium transition ${
                      lifecycleFilter === opt.id
                        ? 'bg-slate-700 text-white dark:bg-slate-200 dark:text-slate-900'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                <span className="font-medium text-slate-500 dark:text-slate-400">Remote:</span>
                <select
                  value={remoteTypeFilter}
                  onChange={(e) => setRemoteTypeFilter(e.target.value)}
                  aria-label="Filter by remote type"
                  className="input-field w-auto py-1 text-[11px]"
                >
                  <option value="all">All Remote Types</option>
                  <option value="remote">Remote</option>
                  <option value="hybrid">Hybrid</option>
                  <option value="onsite">Onsite</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="font-medium text-slate-500 dark:text-slate-400">City:</span>
                <input
                  type="text"
                  value={cityFilter}
                  onChange={(e) => setCityFilter(e.target.value)}
                  placeholder="Bengaluru, Pune..."
                  className="input-field w-32 py-1 text-[11px]"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <span className="font-medium text-slate-500 dark:text-slate-400">State:</span>
                <input
                  type="text"
                  value={stateFilter}
                  onChange={(e) => setStateFilter(e.target.value)}
                  placeholder="Maharashtra, Karnataka..."
                  className="input-field w-32 py-1 text-[11px]"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <span className="font-medium text-slate-500 dark:text-slate-400">Sector:</span>
                <select
                  value={sectorFilter}
                  onChange={(e) => setSectorFilter(e.target.value)}
                  aria-label="Filter by sector"
                  className="input-field w-auto py-1 text-[11px]"
                >
                  <option value="all">Private &amp; Govt</option>
                  <option value="private">Private Employers</option>
                  <option value="government">Official Govt &amp; PSU</option>
                </select>
              </div>

              <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={hasSalaryOnly}
                  onChange={(e) => setHasSalaryOnly(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600"
                />
                <span>Salary known only</span>
              </label>

              <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={includeScam}
                  onChange={(e) => setIncludeScam(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-rose-600"
                />
                <span>Show flagged/scam ({scamCount})</span>
              </label>
            </div>

            {Object.keys(platformCounts).length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5 dark:border-slate-800">
                <span className="mr-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Website:
                </span>
                <button
                  type="button"
                  onClick={() => setPlatformFilter('all')}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                    platformFilter === 'all'
                      ? 'bg-brand-600 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                  }`}
                >
                  All Websites ({totalInboxCount})
                </button>
                {Object.entries(platformCounts)
                  .sort((a, b) => b[1] - a[1])
                  .map(([pf, cnt]) => (
                    <button
                      key={pf}
                      type="button"
                      onClick={() => setPlatformFilter(pf)}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                        platformFilter === pf
                          ? 'bg-brand-600 text-white'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                      }`}
                    >
                      {PLATFORM_LABELS[pf] || pf} ({cnt})
                    </button>
                  ))}
              </div>
            )}
          </div>

          {loadingInbox ? (
            <div className="card p-8 text-center text-sm text-slate-500 dark:text-slate-400">
              Loading discovered jobs from database...
            </div>
          ) : inboxFailed ? (
            <div className="card space-y-3 border-rose-200 bg-rose-50/70 p-8 text-center dark:border-rose-900/50 dark:bg-rose-950/30">
              <p className="text-sm font-semibold text-rose-800 dark:text-rose-200">
                Could not load your Jobs Inbox from the server.
              </p>
              <p className="text-xs text-rose-700 dark:text-rose-300">
                {inboxError?.message || 'Network or server error occurred.'}
              </p>
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={() => refetchInbox()}
                  className="btn-secondary px-4 py-1.5 text-xs"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Retry</span>
                </button>
              </div>
            </div>
          ) : filteredInboxJobs.length === 0 ? (
            <div className="card space-y-3 p-8 text-center">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                {totalInboxCount > 0
                  ? `No jobs matched your active filters (${totalInboxCount} discovered job(s) in this status tab).`
                  : 'No jobs in this view yet.'}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {totalInboxCount > 0
                  ? 'Lower the Resume Fit threshold or reset active filters to inspect other roles.'
                  : 'Add a public company board or developer job feed in Discovery Sources, then click "Run Discovery Now".'}
              </p>
              {totalInboxCount > 0 && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={() => {
                      setMinScoreFilter(0);
                      setFresherOnly(false);
                      setSearchText('');
                      setTierFilter('all');
                      setIncludeExcluded(false);
                      setPlatformFilter('all');
                      setRegionFilter('all');
                      setWorkModeFilter('all');
                      setRemoteTypeFilter('all');
                      setCityFilter('');
                      setStateFilter('');
                      setHasSalaryOnly(false);
                      setSectorFilter('all');
                      setIncludeScam(false);
                      setPostedWithinFilter('all');
                      setLifecycleFilter('open');
                      setJobTypeFilter('all');
                    }}
                    className="btn-secondary px-3 py-1.5 text-xs"
                  >
                    Show All Discovered Jobs
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Bulk Action Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/60">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      const allIds = filteredInboxJobs.map((j) => j._id);
                      const allSelected =
                        allIds.length > 0 && allIds.every((id) => selectedJobIds.includes(id));
                      setSelectedJobIds(allSelected ? [] : allIds);
                    }}
                    className="inline-flex items-center gap-1.5 font-medium text-slate-700 hover:text-brand-600 dark:text-slate-300"
                  >
                    {filteredInboxJobs.length > 0 &&
                    filteredInboxJobs.every((j) => selectedJobIds.includes(j._id)) ? (
                      <CheckSquare className="h-4 w-4 text-brand-600" />
                    ) : (
                      <Square className="h-4 w-4" />
                    )}
                    <span>
                      Select All ({filteredInboxJobs.length})
                    </span>
                  </button>
                  {selectedJobIds.length > 0 && (
                    <span className="rounded bg-brand-100 px-2 py-0.5 font-semibold text-brand-800 dark:bg-brand-950/50 dark:text-brand-200">
                      {selectedJobIds.length} selected
                    </span>
                  )}
                </div>
                {selectedJobIds.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => bulkInboxMutation.mutate({ ids: selectedJobIds, action: 'save' })}
                      disabled={bulkInboxMutation.isPending}
                      className="btn-primary px-2.5 py-1 text-xs"
                    >
                      <BookmarkPlus className="h-3.5 w-3.5" />
                      <span>Save Selected ({selectedJobIds.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => bulkInboxMutation.mutate({ ids: selectedJobIds, action: 'dismiss' })}
                      disabled={bulkInboxMutation.isPending}
                      className="btn-secondary px-2.5 py-1 text-xs text-rose-600 dark:text-rose-400"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      <span>Dismiss Selected</span>
                    </button>
                  </div>
                )}
              </div>

              {filteredInboxJobs.map((job) => {
                const safeLink = isSafeHttpUrl(job.link);
                const verdictStyle =
                  VERDICT_BADGE_STYLES[job.verdict] || VERDICT_BADGE_STYLES.Maybe;
                const isExpanded = expandedJobId === job._id;
                const isSelected = selectedJobIds.includes(job._id);
                const showVerdictBreakdown = verdictBreakdownJobId === job._id;
                const mergedSources = Array.isArray(job.sources) ? job.sources : [];

                return (
                  <div key={job._id} className="card p-5 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="flex items-start gap-2.5">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleJobSelection(job._id)}
                          aria-label={`Select ${job.title}`}
                          className="mt-1 h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                        />
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {safeLink ? (
                              <a
                                href={job.link}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-base font-semibold text-slate-900 hover:text-brand-600 dark:text-white dark:hover:text-brand-400"
                              >
                                <span>{job.title}</span>
                                <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                              </a>
                            ) : (
                              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                                {job.title}
                              </h3>
                            )}
                            {job.isNewUnseen && (
                              <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">
                                NEW
                              </span>
                            )}
                            {job.locationTier && (
                              <span
                                className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                                  job.locationTier === 1
                                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                                    : job.locationTier === 2
                                      ? 'bg-teal-100 text-teal-800 dark:bg-teal-950/50 dark:text-teal-200'
                                      : job.locationTier === 3
                                        ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-200'
                                        : 'bg-rose-100 text-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
                                }`}
                              >
                                {job.tierLabel || `Tier ${job.locationTier}`}
                              </span>
                            )}
                            <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                              {PLATFORM_LABELS[job.platform] || job.platform}
                            </span>
                            {mergedSources.length > 1 && (
                              <span
                                className="rounded bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300"
                                title={mergedSources.map((s) => s.source || s.platform).filter(Boolean).join(', ')}
                              >
                                {mergedSources.length} sources
                              </span>
                            )}
                            {renderJobTaxonomyBadges(job)}
                            {job.isGovernment && (
                              <span className="rounded bg-indigo-100 px-2 py-0.5 text-[10px] font-bold uppercase text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
                                Official Govt
                              </span>
                            )}
                            {job.indiaMeta?.panIndia && (
                              <span className="rounded bg-orange-100 px-2 py-0.5 text-[10px] font-medium text-orange-800 dark:bg-orange-950/50 dark:text-orange-200">
                                PAN India
                              </span>
                            )}
                            {job.indiaMeta?.multipleLocations && (
                              <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                Multiple Locations
                              </span>
                            )}
                            {job.indiaMeta?.noticePreference && (
                              <span className="rounded bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-700 dark:bg-sky-950/40 dark:text-sky-300">
                                Notice: {job.indiaMeta.noticePreference}
                              </span>
                            )}
                            {job.indiaMeta?.relocationRequired && (
                              <span className="rounded bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                                Relocation Required
                              </span>
                            )}
                            {job.seniority && job.seniority !== 'unknown' && (
                              <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium capitalize text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                {job.seniority}
                              </span>
                            )}
                            {job.confidence === 'low' && (
                              <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                                Low confidence (HTML fallback)
                              </span>
                            )}
                            {job.lifecycleStatus === 'closed' && (
                              <span className="rounded bg-rose-100 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">
                                Closed
                              </span>
                            )}
                            {job.repostCount > 1 && (
                              <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
                                Seen {job.repostCount}x
                              </span>
                            )}
                          </div>

                          <p className="text-sm text-slate-600 dark:text-slate-300">
                            <span className="font-medium text-slate-800 dark:text-slate-100">
                              {job.company}
                            </span>
                            {job.location ? ` • ${job.location}` : ''}
                            {job.salaryRangeText ? ` • ${job.salaryRangeText}` : ''}
                            {job.postedDate
                              ? ` • Posted ${new Date(job.postedDate).toLocaleDateString()}`
                              : ''}
                          </p>

                          {job.timezoneRequirement && (
                            <p className="text-[11px] text-amber-700 dark:text-amber-300">
                              Timezone requirement: {job.timezoneRequirement}
                            </p>
                          )}

                          {job.eligibilityReason && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              {job.eligibilityReason}
                            </p>
                          )}

                          {job.attribution && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              Source attribution: {job.attribution}
                            </p>
                          )}

                          {job.indiaMeta?.originalTitle && job.indiaMeta.originalTitle !== job.title && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              Original title: {job.indiaMeta.originalTitle}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-center dark:border-slate-700 dark:bg-slate-800/60">
                          <p className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                            Match
                          </p>
                          <p className="text-sm font-bold text-slate-900 dark:text-white">
                            {job.matchScore ?? 0}%
                          </p>
                        </div>

                        <div
                          className={`rounded-lg border px-3 py-1.5 text-center ${verdictStyle}`}
                        >
                          <p className="text-[10px] font-semibold uppercase opacity-80">Verdict</p>
                          <p className="text-sm font-bold">{job.verdict || 'Maybe'}</p>
                        </div>
                      </div>
                    </div>

                    {/* Verdict Reasons */}
                    {Array.isArray(job.verdictReasons) && job.verdictReasons.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {job.verdictReasons.map((reason, idx) => (
                          <span
                            key={idx}
                            className="rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                          >
                            {reason}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Official Indian Government Notification Box */}
                    {job.govtDetails?.isGovernment && (
                      <div className="space-y-1.5 rounded-lg border border-indigo-200 bg-indigo-50/70 p-3 text-xs dark:border-indigo-900/50 dark:bg-indigo-950/25">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-indigo-900 dark:text-indigo-200">
                            Official Government Notification — {job.govtDetails.organization}
                          </span>
                          <span className="rounded bg-indigo-600 px-2 py-0.5 text-[10px] font-bold text-white">
                            Verify on the official site before applying
                          </span>
                        </div>
                        <div className="grid gap-1 text-[11px] text-indigo-900/90 sm:grid-cols-3 dark:text-indigo-200/90">
                          {job.govtDetails.vacancies && (
                            <span>Vacancies: <strong>{job.govtDetails.vacancies}</strong></span>
                          )}
                          {job.govtDetails.qualification && (
                            <span>Qualification: <strong>{job.govtDetails.qualification}</strong></span>
                          )}
                          {job.govtDetails.ageLimit && (
                            <span>Age Limit: <strong>{job.govtDetails.ageLimit}</strong></span>
                          )}
                          {job.govtDetails.lastDate && (
                            <span>
                              Last Date:{' '}
                              <strong>{new Date(job.govtDetails.lastDate).toLocaleDateString()}</strong>
                            </span>
                          )}
                          {job.govtDetails.fee && (
                            <span>Fee: <strong>{job.govtDetails.fee}</strong></span>
                          )}
                          {isSafeHttpUrl(job.govtDetails.officialNotificationUrl) && (
                            <a
                              href={job.govtDetails.officialNotificationUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-semibold underline"
                            >
                              <span>Official Notification</span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Scam & Quality Protection Warning */}
                    {job.scamFlagged && (
                      <div className="space-y-1.5 rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 font-semibold">
                            <AlertTriangle className="h-4 w-4 text-rose-600" />
                            <span>Suspicious / Scam Signs Detected</span>
                          </span>
                          {!job.scamUnhidden && (
                            <button
                              type="button"
                              onClick={() => unhideScamMutation.mutate(job._id)}
                              className="rounded border border-rose-300 bg-white px-2 py-0.5 text-[11px] font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-700 dark:bg-slate-900 dark:text-rose-300"
                            >
                              Keep Unhidden
                            </button>
                          )}
                        </div>
                        {Array.isArray(job.scam?.reasons) && job.scam.reasons.length > 0 && (
                          <ul className="list-disc space-y-0.5 pl-4 text-[11px]">
                            {job.scam.reasons.map((r, i) => (
                              <li key={i}>{r}</li>
                            ))}
                          </ul>
                        )}
                        <p className="text-[11px] font-semibold text-rose-800 dark:text-rose-300">
                          {standingScamNote}
                        </p>
                      </div>
                    )}

                    {/* Quality Flags */}
                    {Array.isArray(job.qualityFlags) && job.qualityFlags.length > 0 && (
                      <div className="rounded-lg border border-amber-200/80 bg-amber-50/70 p-3 dark:border-amber-900/40 dark:bg-amber-950/20">
                        <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          <span>Job Quality Flags ({job.qualityFlags.length})</span>
                        </p>
                        <ul className="space-y-1 text-xs text-amber-900 dark:text-amber-200">
                          {job.qualityFlags.map((flag, idx) => (
                            <li key={idx} className="flex items-start gap-1.5">
                              {flag.severity === 'warning' ? (
                                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-600" />
                              ) : (
                                <Info className="mt-0.5 h-3 w-3 shrink-0 text-sky-600" />
                              )}
                              <span>
                                <strong className="font-medium">{flag.label}:</strong>{' '}
                                {flag.reason}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {/* Explainable Why Matched / What's Missing & Diffs */}
                    {(job.whyMatched?.length > 0 || job.whatsMissing?.length > 0) && (
                      <div className="grid gap-2 text-xs sm:grid-cols-2">
                        {job.whyMatched?.length > 0 && (
                          <div className="rounded-lg border border-emerald-200/70 bg-emerald-50/50 px-3 py-2 dark:border-emerald-900/40 dark:bg-emerald-950/20">
                            <p className="mb-1 font-semibold text-emerald-800 dark:text-emerald-300">
                              Why matched
                            </p>
                            <ul className="list-disc space-y-0.5 pl-4 text-emerald-900 dark:text-emerald-200">
                              {job.whyMatched.map((item, idx) => (
                                <li key={idx}>{item}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {job.whatsMissing?.length > 0 && (
                          <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 dark:border-slate-800 dark:bg-slate-900/40">
                            <p className="mb-1 font-semibold text-slate-700 dark:text-slate-300">
                              What&apos;s missing / notes
                            </p>
                            <ul className="list-disc space-y-0.5 pl-4 text-slate-600 dark:text-slate-400">
                              {job.whatsMissing.map((item, idx) => (
                                <li key={idx}>{item}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Inline Score Breakdown (Should I Apply) */}
                    {showVerdictBreakdown && job.scoreBreakdown && (
                      <div className="rounded-lg border border-brand-200 bg-brand-50/40 p-3 text-xs dark:border-brand-900/40 dark:bg-brand-950/20">
                        <p className="mb-2 font-semibold text-slate-900 dark:text-white">
                          Weighted Score Breakdown ({job.matchScore ?? 0}/100) — Verdict: {job.verdict || 'Maybe'}
                        </p>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                          {[
                            { label: 'Title (30%)', val: job.scoreBreakdown.titleScore },
                            { label: 'Skills (30%)', val: job.scoreBreakdown.skillsScore },
                            { label: 'Experience (15%)', val: job.scoreBreakdown.experienceScore },
                            { label: 'Location (10%)', val: job.scoreBreakdown.locationScore },
                            { label: 'Salary (5%)', val: job.scoreBreakdown.salaryScore },
                            { label: 'Freshness (10%)', val: job.scoreBreakdown.freshnessScore },
                          ].map((f) => (
                            <div
                              key={f.label}
                              className="rounded border border-slate-200 bg-white px-2 py-1 text-center dark:border-slate-700 dark:bg-slate-900"
                            >
                              <p className="text-[10px] text-slate-500">{f.label}</p>
                              <p className="font-semibold text-slate-900 dark:text-white">
                                {f.val ?? 0}%
                              </p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Repost Field Diff History */}
                    {Array.isArray(job.diffHistory) && job.diffHistory.length > 0 && (
                      <div className="rounded-lg border border-sky-200/70 bg-sky-50/60 px-3 py-2 text-xs text-sky-900 dark:border-sky-900/40 dark:bg-sky-950/20 dark:text-sky-200">
                        <span className="font-semibold">Updated since first seen: </span>
                        {job.diffHistory
                          .slice(-2)
                          .map((d) => `${d.field} updated`)
                          .join(' · ')}
                      </div>
                    )}

                    {/* Expandable Description (loaded lazily on detail view when list omits heavy text) */}
                    {(job.description || job.jobId || job.userJobId) && (
                      <div>
                        <button
                          type="button"
                          onClick={() => handleToggleJobDetail(job)}
                          className="text-xs font-medium text-brand-600 hover:underline dark:text-brand-400"
                        >
                          {isExpanded ? 'Hide Job Description' : 'Preview Job Description'}
                        </button>
                        {isExpanded && (
                          <div className="mt-2 space-y-2">
                            {loadingDetailId === job._id ? (
                              <p className="text-xs text-slate-500">Loading full job description...</p>
                            ) : (
                              <>
                                <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-3 font-sans text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                                  {expandedJobDetails[job._id]?.job?.descriptionText ||
                                    expandedJobDetails[job._id]?.description ||
                                    job.description ||
                                    'No description text provided by source.'}
                                </pre>
                                {Array.isArray(expandedJobDetails[job._id]?.versions) &&
                                  expandedJobDetails[job._id].versions.length > 0 && (
                                    <div className="rounded border border-slate-200 bg-slate-50/70 p-2 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
                                      <strong className="font-semibold">
                                        Version history ({expandedJobDetails[job._id].versions.length}):
                                      </strong>{' '}
                                      {expandedJobDetails[job._id].versions
                                        .slice(0, 3)
                                        .map((v) =>
                                          `${new Date(v.changedAt).toLocaleDateString()}: ${(v.changes || [])
                                            .map((c) => c.field)
                                            .join(', ')}`
                                        )
                                        .join(' | ')}
                                    </div>
                                  )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Actions */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        Discovered {new Date(job.discoveredAt).toLocaleString()}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        {safeLink && (
                          <a
                            href={job.link}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => {
                              if (job.isNewUnseen) markJobSeen(job._id);
                            }}
                            className="btn-secondary px-3 py-1.5 text-xs"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            <span>Open Listing</span>
                          </a>
                        )}

                        {job.status !== 'saved' && job.status !== 'applied' ? (
                          <button
                            type="button"
                            onClick={() => saveInboxJobMutation.mutate(job._id)}
                            disabled={saveInboxJobMutation.isPending}
                            className="btn-primary px-3 py-1.5 text-xs"
                          >
                            <BookmarkPlus className="h-3.5 w-3.5" />
                            <span>Save to Tracker</span>
                          </button>
                        ) : job.status === 'saved' ? (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Saved</span>
                          </span>
                        ) : null}

                        {job.status !== 'applied' ? (
                          <button
                            type="button"
                            onClick={() =>
                              statusInboxMutation.mutate({ id: job._id, status: 'applied' })
                            }
                            disabled={statusInboxMutation.isPending}
                            className="btn-secondary px-3 py-1.5 text-xs text-emerald-700 dark:text-emerald-300"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Mark Applied</span>
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-100 px-3 py-1.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Applied</span>
                          </span>
                        )}

                        <button
                          type="button"
                          onClick={() =>
                            setVerdictBreakdownJobId(showVerdictBreakdown ? null : job._id)
                          }
                          className="btn-secondary px-3 py-1.5 text-xs"
                        >
                          <TrendingUp className="h-3.5 w-3.5 text-emerald-600" />
                          <span>{showVerdictBreakdown ? 'Hide Fit Details' : 'Should I Apply?'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleTailorFromInbox(job)}
                          className="btn-secondary px-3 py-1.5 text-xs"
                        >
                          <Sparkles className="h-3.5 w-3.5 text-brand-600" />
                          <span>Tailor Resume</span>
                        </button>

                        {job.status === 'new' && (
                          <button
                            type="button"
                            onClick={() => dismissInboxJobMutation.mutate(job._id)}
                            disabled={dismissInboxJobMutation.isPending}
                            className="btn-secondary px-3 py-1.5 text-xs text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            <span>Dismiss</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => reportScamMutation.mutate(job._id)}
                          disabled={reportScamMutation.isPending}
                          className="btn-secondary px-2.5 py-1.5 text-xs text-rose-600 dark:text-rose-400"
                          title={standingScamNote}
                        >
                          <AlertTriangle className="h-3.5 w-3.5" />
                          <span>Report Scam</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}

              {totalPages > 1 && (
                <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900/60">
                  <span className="text-slate-600 dark:text-slate-400">
                    Page {page} of {totalPages} ({totalInboxCount} jobs total)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="btn-secondary px-3 py-1 text-xs disabled:opacity-50"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={page >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      className="btn-secondary px-3 py-1 text-xs disabled:opacity-50"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: ROLE PROFILE */}
      {activeTab === 'profile' && (
        <RoleProfilePanel
          onProfileUpdated={() => {
            queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
          }}
        />
      )}

      {/* TAB 3: DISCOVERY SOURCES */}
      {activeTab === 'sources' && (
        <div className="space-y-6">
          <SourceRegistryPanel />
          <div className="grid gap-6 lg:grid-cols-12">
          <form onSubmit={handleCreateSource} className="card space-y-4 p-5 lg:col-span-5">
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <Plus className="h-4 w-4 text-brand-600" />
              <span>Add Public Job Source</span>
            </h2>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Source Name
              </label>
              <input
                type="text"
                required
                value={sourceForm.name}
                onChange={(e) => setSourceForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="e.g. Stripe Backend Roles"
                className="input-field"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Platform
              </label>
              <select
                value={sourceForm.platform}
                onChange={(e) =>
                  setSourceForm((p) => ({ ...p, platform: e.target.value, companyIdentifier: '' }))
                }
                className="input-field"
              >
                {PLATFORM_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {selectedPlatformMeta.needsSlug && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {sourceForm.platform === 'auto'
                    ? 'Career Page, Feed, or ATS Board URL / Slug *'
                    : 'Company Board Identifier / URL *'}
                </label>
                <input
                  type="text"
                  required
                  value={sourceForm.companyIdentifier}
                  onChange={(e) =>
                    setSourceForm((p) => ({ ...p, companyIdentifier: e.target.value }))
                  }
                  placeholder={selectedPlatformMeta.placeholder}
                  className="input-field"
                />
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Keywords Filter (comma-separated, optional)
              </label>
              <input
                type="text"
                value={sourceForm.keywordsText}
                onChange={(e) => setSourceForm((p) => ({ ...p, keywordsText: e.target.value }))}
                placeholder="node, react, typescript, backend"
                className="input-field"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Locations (optional)
                </label>
                <input
                  type="text"
                  value={sourceForm.locationsText}
                  onChange={(e) => setSourceForm((p) => ({ ...p, locationsText: e.target.value }))}
                  placeholder="Remote, Bengaluru"
                  className="input-field"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Cron Schedule
                </label>
                <select
                  value={sourceForm.schedule}
                  onChange={(e) => setSourceForm((p) => ({ ...p, schedule: e.target.value }))}
                  className="input-field"
                >
                  <option value="manual">Manual only</option>
                  <option value="hourly">Hourly</option>
                  <option value="every_6h">Every 6 hours</option>
                  <option value="daily">Daily</option>
                </select>
              </div>
            </div>

            <button
              type="submit"
              disabled={createSourceMutation.isPending}
              className="btn-primary w-full"
            >
              {createSourceMutation.isPending ? 'Saving...' : 'Save Discovery Source'}
            </button>
          </form>

          <div className="space-y-3 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Configured Sources ({sources.length})
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {trackedCompaniesCount} companies tracked across 8 ATS boards &amp; public feeds
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  value={sourceSearchText}
                  onChange={(e) => setSourceSearchText(e.target.value)}
                  placeholder="Filter companies/boards..."
                  className="input-field w-44 py-1 text-xs"
                />
                <button
                  type="button"
                  onClick={() => discoverCompaniesMutation.mutate()}
                  disabled={discoverCompaniesMutation.isPending}
                  className="btn-secondary px-3 py-1.5 text-xs"
                  title="Search official web APIs for Greenhouse/Lever/Ashby company boards matching your Role Profile"
                >
                  <Search className="h-3.5 w-3.5 text-brand-600" />
                  <span>
                    {discoverCompaniesMutation.isPending
                      ? 'Searching Boards...'
                      : 'Discover Companies via Search API'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => seedPresetsMutation.mutate()}
                  disabled={seedPresetsMutation.isPending}
                  className="btn-secondary px-3 py-1.5 text-xs"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>
                    {seedPresetsMutation.isPending ? 'Adding...' : 'Add Starter Public Crawlers'}
                  </span>
                </button>
              </div>
            </div>
            {discoveredCompaniesResult && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/50">
                {discoveredCompaniesResult.configured ? (
                  <p>
                    Discovered{' '}
                    <strong>{discoveredCompaniesResult.discoveredCount ?? 0}</strong> new board(s)
                    via <strong>{discoveredCompaniesResult.providerUsed}</strong>.
                  </p>
                ) : (
                  <p className="text-amber-700 dark:text-amber-300">
                    {discoveredCompaniesResult.message}
                  </p>
                )}
              </div>
            )}
            {loadingSources ? (
              <div className="card p-6 text-sm text-slate-500">Loading sources...</div>
            ) : sources.length === 0 ? (
              <div className="card p-6 text-sm text-slate-500 dark:text-slate-400">
                No discovery sources configured yet. Add Greenhouse/Lever/Ashby company slugs or
                developer feeds on the left.
              </div>
            ) : (
              filteredSourcesList.slice(0, 60).map((src) => (
                <div key={src._id} className="card space-y-2 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {src.name}
                        </span>
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium uppercase text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          {PLATFORM_LABELS[src.platform] || src.platform}
                        </span>
                        {src.origin === 'discovered' && (
                          <span className="rounded bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300">
                            Discovered
                          </span>
                        )}
                        {src.origin === 'seed' && (
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                            Seed
                          </span>
                        )}
                        {src.companyIdentifier && (
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            slug: <code>{src.companyIdentifier}</code>
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        Schedule: {src.schedule}
                        {src.keywords?.length > 0 && ` • Keywords: ${src.keywords.join(', ')}`}
                        {src.locations?.length > 0 && ` • Locations: ${src.locations.join(', ')}`}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => testSourceMutation.mutate(src._id)}
                        disabled={testSourceMutation.isPending}
                        className="btn-secondary px-2.5 py-1 text-xs"
                        title="Test this source live and preview first 3 parsed jobs"
                      >
                        <span>Test now</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => runDiscoveryMutation.mutate([src._id])}
                        disabled={runDiscoveryMutation.isPending}
                        className="btn-secondary px-2.5 py-1 text-xs"
                        title="Run just this source"
                      >
                        <Play className="h-3 w-3" />
                        <span>Run</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          toggleSourceMutation.mutate({ id: src._id, enabled: !src.enabled })
                        }
                        className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                          src.enabled
                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                            : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                        }`}
                      >
                        {src.enabled ? 'Enabled' : 'Paused'}
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteSourceMutation.mutate(src._id)}
                        className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                        aria-label={`Delete ${src.name}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                    <span>
                      Last run:{' '}
                      {src.lastRunAt ? new Date(src.lastRunAt).toLocaleString() : 'Never'}
                    </span>
                    <span
                      className={`font-medium ${
                        src.lastRunStatus === 'error'
                          ? 'text-rose-600 dark:text-rose-400'
                          : src.lastRunStatus === 'success'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : ''
                      }`}
                    >
                      Status: {src.lastRunStatus || 'idle'}
                    </span>
                    {src.lastRunMessage && <span>({src.lastRunMessage})</span>}
                    {src.disabledReason && (
                      <span className="text-rose-600 dark:text-rose-400">
                        Auto-disabled: {src.disabledReason}
                      </span>
                    )}
                  </div>
                  {sourceTestResults[src._id] && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs dark:border-slate-800 dark:bg-slate-900/50">
                      {sourceTestResults[src._id].ok ? (
                        <div className="space-y-1">
                          <p className="font-medium text-emerald-700 dark:text-emerald-300">
                            Test OK ({sourceTestResults[src._id].parsedCount ?? 0} job(s) in{' '}
                            {sourceTestResults[src._id].durationMs ?? 0} ms)
                          </p>
                          {(sourceTestResults[src._id].sampleJobs || []).map((sj, i) => (
                            <p key={i} className="truncate text-slate-600 dark:text-slate-300">
                              • {sj.company}: {sj.title} {sj.location ? `(${sj.location})` : ''}
                            </p>
                          ))}
                        </div>
                      ) : (
                        <p className="text-rose-600 dark:text-rose-400">
                          Test failed: {sourceTestResults[src._id].error || 'Unknown error'}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
      )}

      {/* TAB 4: SAVED SEARCHES */}
      {activeTab === 'saved_searches' && <SavedSearchesPanel />}

      {/* TAB 5: OBSERVABILITY & DEBUGGER */}
      {activeTab === 'status' && <DiscoveryStatusPanel />}

      {/* TAB 6: SAFE SEARCH LINKS & QUICK PASTE */}
      {activeTab === 'search' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="card space-y-4 p-5 lg:col-span-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Manual Links Panel (Restricted Sites &amp; Safe New-Tab Launch)
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Launch your filtered searches in a new tab and paste promising listings on the
                right.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Target Role
                </label>
                <input
                  type="text"
                  value={searchParams.role}
                  onChange={(e) => setSearchParams((p) => ({ ...p, role: e.target.value }))}
                  className="input-field"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  City / Remote
                </label>
                <input
                  type="text"
                  value={searchParams.city}
                  onChange={(e) => setSearchParams((p) => ({ ...p, city: e.target.value }))}
                  className="input-field"
                />
              </div>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={Boolean(searchParams.fresher)}
                onChange={(e) => setSearchParams((p) => ({ ...p, fresher: e.target.checked }))}
                className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
              />
              <GraduationCap className="h-3.5 w-3.5 text-brand-600" />
              <span>Filter search links for Fresher / Entry-Level / Internship (0–1 yr)</span>
            </label>

            <button
              type="button"
              onClick={() => refetchSearchLinks()}
              className="btn-secondary w-full text-xs"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Update Search Links</span>
            </button>

            <div className="space-y-2 pt-1">
              {searchLinks.map((item) => (
                <a
                  key={item.platform}
                  href={isSafeHttpUrl(item.url) ? item.url : '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm transition hover:border-brand-300 hover:bg-brand-50/40 dark:border-slate-800 dark:hover:border-brand-800 dark:hover:bg-slate-800/50"
                >
                  <div>
                    <p className="font-medium text-slate-900 dark:text-white">{item.platform}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{item.note}</p>
                  </div>
                  <ExternalLink className="h-4 w-4 shrink-0 text-brand-600" />
                </a>
              ))}
            </div>
          </div>

          <form
            onSubmit={(e) => handleQuickPasteSubmit(e, false)}
            className="card space-y-4 p-5 lg:col-span-7"
          >
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <ClipboardPaste className="h-4 w-4 text-brand-600" />
              <span>Paste Job Link or Description</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Save directly to your Job Tracker with automatic duplicate detection.
            </p>

            {duplicateMatches.length > 0 && (
              <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                <p className="font-semibold">
                  Possible duplicate already in your Tracker ({duplicateMatches.length} match):
                </p>
                <ul className="list-disc space-y-0.5 pl-4">
                  {duplicateMatches.map((m) => (
                    <li key={m.jobId}>
                      {m.company} — {m.title} ({(m.reasons || []).join(' · ') || 'Possible duplicate'})
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={() => handleQuickPasteSubmit(null, true)}
                  disabled={quickSaveMutation.isPending}
                  className="btn-primary px-3 py-1.5 text-xs"
                >
                  Save Anyway (Override Duplicate)
                </button>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Company *
                </label>
                <input
                  type="text"
                  required
                  value={pasteForm.company}
                  onChange={(e) => setPasteForm((p) => ({ ...p, company: e.target.value }))}
                  className="input-field"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Job Title *
                </label>
                <input
                  type="text"
                  required
                  value={pasteForm.title}
                  onChange={(e) => setPasteForm((p) => ({ ...p, title: e.target.value }))}
                  className="input-field"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Job URL (https://...)
                </label>
                <div className="flex gap-2">
                  <input
                    type="url"
                    value={pasteForm.link}
                    onChange={(e) => setPasteForm((p) => ({ ...p, link: e.target.value }))}
                    placeholder="https://..."
                    className="input-field"
                  />
                  <button
                    type="button"
                    disabled={!pasteForm.link.trim() || captureUrlMutation.isPending}
                    onClick={() =>
                      captureUrlMutation.mutate({ url: pasteForm.link.trim(), saveToInbox: false })
                    }
                    className="btn-secondary shrink-0 px-3 py-1.5 text-xs"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-brand-600" />
                    <span>{captureUrlMutation.isPending ? 'Extracting...' : 'Extract & Score'}</span>
                  </button>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Source
                </label>
                <select
                  value={pasteForm.source}
                  onChange={(e) => setPasteForm((p) => ({ ...p, source: e.target.value }))}
                  className="input-field"
                >
                  {['LinkedIn', 'Naukri', 'Indeed', 'Wellfound', 'X / Twitter', 'Company Site', 'Manual'].map(
                    (src) => (
                      <option key={src} value={src}>
                        {src}
                      </option>
                    )
                  )}
                </select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Location
                </label>
                <input
                  type="text"
                  value={pasteForm.location}
                  onChange={(e) => setPasteForm((p) => ({ ...p, location: e.target.value }))}
                  placeholder="Remote / Bengaluru"
                  className="input-field"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Salary Range (optional)
                </label>
                <input
                  type="text"
                  value={pasteForm.salaryRangeText}
                  onChange={(e) =>
                    setPasteForm((p) => ({ ...p, salaryRangeText: e.target.value }))
                  }
                  placeholder="e.g. 24-32 LPA"
                  className="input-field"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Pasted Job Description
              </label>
              <textarea
                rows={6}
                value={pasteForm.jdText}
                onChange={(e) => setPasteForm((p) => ({ ...p, jdText: e.target.value }))}
                placeholder="Paste the full job description here..."
                className="input-field"
              />
            </div>

            {capturePreviewResult?.job && (
              <div className="space-y-1.5 rounded-lg border border-brand-200 bg-brand-50/50 p-3 text-xs dark:border-brand-900/50 dark:bg-brand-950/20">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    Extracted Match: {capturePreviewResult.job.matchScore ?? 0}% (
                    {capturePreviewResult.job.verdict || 'Maybe'})
                  </span>
                  {capturePreviewResult.job.confidence === 'low' && (
                    <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                      Low confidence extraction
                    </span>
                  )}
                </div>
                {capturePreviewResult.hardFilter && !capturePreviewResult.hardFilter.passed && (
                  <p className="text-rose-600 dark:text-rose-400">
                    Hard filter notice: {capturePreviewResult.hardFilter.reasons?.join(', ')}
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={
                  captureUrlMutation.isPending ||
                  (!pasteForm.link.trim() && !pasteForm.jdText.trim())
                }
                onClick={() =>
                  captureUrlMutation.mutate({
                    url: pasteForm.link.trim() || undefined,
                    company: pasteForm.company.trim() || undefined,
                    title: pasteForm.title.trim() || undefined,
                    location: pasteForm.location.trim() || undefined,
                    salaryRangeText: pasteForm.salaryRangeText.trim() || undefined,
                    jdText: pasteForm.jdText.trim() || undefined,
                    saveToInbox: true,
                  })
                }
                className="btn-secondary"
              >
                <Radar className="h-4 w-4 text-brand-600" />
                <span>Score &amp; Add to Inbox</span>
              </button>
              <button
                type="submit"
                disabled={quickSaveMutation.isPending}
                className="btn-primary"
              >
                <BookmarkPlus className="h-4 w-4" />
                <span>
                  {quickSaveMutation.isPending ? 'Saving...' : 'Check Duplicates & Save to Tracker'}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
