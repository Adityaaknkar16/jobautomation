import { describe, expect, it, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();
let mockQueryStateByKey = {};

vi.mock('../lib/api.js', () => ({
  api: {
    get: (...args) => apiGetMock(...args),
    post: (...args) => apiPostMock(...args),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock('../components/discovery/RoleProfilePanel.jsx', () => ({
  RoleProfilePanel: () => React.createElement('div', null, 'RoleProfilePanel'),
}));

vi.mock('../components/discovery/DiscoveryStatusPanel.jsx', () => ({
  DiscoveryStatusPanel: () => React.createElement('div', null, 'DiscoveryStatusPanel'),
}));

vi.mock('../components/discovery/SavedSearchesPanel.jsx', () => ({
  SavedSearchesPanel: () => React.createElement('div', null, 'SavedSearchesPanel'),
}));

vi.mock('../components/discovery/SourceRegistryPanel.jsx', () => ({
  SourceRegistryPanel: () => React.createElement('div', null, 'SourceRegistryPanel'),
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({
    invalidateQueries: vi.fn(),
    setQueryData: vi.fn(),
  }),
  useMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
  useQuery: ({ queryKey, queryFn, enabled = true }) => {
    const keyRoot = Array.isArray(queryKey) ? queryKey.slice(0, 2).join(':') : String(queryKey);
    if (enabled && typeof queryFn === 'function') {
      // Execute mount queryFn directly so we verify exact GET endpoint & query params requested on mount
      Promise.resolve(queryFn()).catch(() => {});
    }
    return (
      mockQueryStateByKey[keyRoot] || {
        data: undefined,
        isLoading: false,
        isFetched: true,
        error: null,
        refetch: vi.fn(),
      }
    );
  },
}));

const { DiscoveryPage } = await import('../pages/DiscoveryPage.jsx');

describe('DiscoveryPage mount loading, states, and India-first Inbox UI', () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    apiGetMock.mockResolvedValue({ jobs: [] });
    mockQueryStateByKey = {
      profile: { data: { profile: { skills: ['Node.js'] } }, isFetched: true, error: null },
      'resumes:master': { data: { resume: { rawText: 'Node.js Developer' } }, isFetched: true, error: null },
      sources: { data: { sources: [], trackedCompaniesCount: 312 }, isLoading: false, error: null },
      'sources:search-links': { data: { links: [] }, isLoading: false, error: null },
    };
  });

  it('calls GET /jobs?view=inbox on mount and renders loaded India-first jobs & unseen badges', () => {
    mockQueryStateByKey['jobs:inbox'] = {
      data: {
        jobs: [
          {
            _id: 'uj-1',
            title: 'Backend Engineer',
            company: 'Postman',
            platform: 'greenhouse',
            location: 'Bengaluru, IN',
            locationTier: 1,
            tierLabel: 'Tier 1 · India Hybrid',
            eligibilityReason: 'Located in India',
            isNewUnseen: true,
            matchScore: 92,
            verdict: 'Yes',
            status: 'new',
            link: 'https://boards.greenhouse.io/postman/jobs/1',
            discoveredAt: '2026-12-01T10:00:00.000Z',
          },
        ],
        totalCount: 1,
        totalPages: 1,
        tierCounts: { tier1: 1, tier2: 0, tier3: 0, excluded: 1 },
        lastUpdatedAt: '2026-12-01T10:00:00.000Z',
        newSinceLastVisitCount: 1,
      },
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    };

    const html = renderToStaticMarkup(React.createElement(DiscoveryPage));
    const inboxCalls = apiGetMock.mock.calls.map((c) => c[0]).filter((u) => u.startsWith('/jobs?view=inbox'));
    expect(inboxCalls.length).toBeGreaterThan(0);
    expect(inboxCalls[0]).toContain('sort=priority');
    expect(html).toContain('Run Discovery Now');
    expect(html).toContain('Last updated:');
    expect(html).toContain('1 new since your last visit');
    expect(html).toContain('Tier 1 · India Hybrid');
    expect(html).toContain('NEW');
    expect(html).toContain('Backend Engineer');
    expect(html).toContain('Mark Applied');
    expect(html).toContain('Show excluded locations (1)');
  });

  it('renders loading state, empty state, and error recovery state explicitly', () => {
    mockQueryStateByKey['jobs:inbox'] = { data: undefined, isLoading: true, error: null, refetch: vi.fn() };
    const loadingHtml = renderToStaticMarkup(React.createElement(DiscoveryPage));
    expect(loadingHtml).toContain('Loading discovered jobs from database...');

    mockQueryStateByKey['jobs:inbox'] = {
      data: undefined,
      isLoading: false,
      error: new Error('Mongo Atlas unreachable'),
      refetch: vi.fn(),
    };
    const errorHtml = renderToStaticMarkup(React.createElement(DiscoveryPage));
    expect(errorHtml).toContain('Could not load your Jobs Inbox from the server.');
    expect(errorHtml).toContain('Mongo Atlas unreachable');
    expect(errorHtml).toContain('Retry');

    mockQueryStateByKey['jobs:inbox'] = {
      data: { jobs: [], totalCount: 0, totalPages: 1, tierCounts: { tier1: 0, tier2: 0, tier3: 0, excluded: 0 } },
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    };
    const emptyHtml = renderToStaticMarkup(React.createElement(DiscoveryPage));
    expect(emptyHtml).toContain('No jobs in this view yet.');
  });
});
