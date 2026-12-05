import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isBlockedIPAddress, validateOutboundUrl } from '../src/utils/ssrf.js';

describe('SSRF protection', () => {
  const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
  const rebindingDns = async () => [{ address: '10.20.30.40', family: 4 }];
  const allowedHosts = ['boards-api.greenhouse.io', 'api.lever.co', '.ashbyhq.com'];

  it('identifies private, loopback, link-local, CGNAT, and mapped IPv6 addresses', () => {
    assert.equal(isBlockedIPAddress('127.0.0.1'), true);
    assert.equal(isBlockedIPAddress('10.0.0.1'), true);
    assert.equal(isBlockedIPAddress('172.16.0.1'), true);
    assert.equal(isBlockedIPAddress('192.168.1.5'), true);
    assert.equal(isBlockedIPAddress('169.254.169.254'), true);
    assert.equal(isBlockedIPAddress('100.64.0.5'), true);
    assert.equal(isBlockedIPAddress('::1'), true);
    assert.equal(isBlockedIPAddress('::ffff:127.0.0.1'), true);
    assert.equal(isBlockedIPAddress('fe80::1'), true);
    assert.equal(isBlockedIPAddress('fd12:3456::1'), true);

    assert.equal(isBlockedIPAddress('93.184.216.34'), false);
    assert.equal(isBlockedIPAddress('2606:4700:4700::1111'), false);
  });

  it('allows valid HTTPS allow-listed URLs resolving to public IPs', async () => {
    const parsed = await validateOutboundUrl(
      'https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true',
      { allowedHosts, dnsLookup: publicDns }
    );
    assert.equal(parsed.hostname, 'boards-api.greenhouse.io');

    const sub = await validateOutboundUrl('https://api.ashbyhq.com/posting-api/job-board/acme', {
      allowedHosts,
      dnsLookup: publicDns,
    });
    assert.equal(sub.hostname, 'api.ashbyhq.com');
  });

  it('blocks non-HTTPS schemes, credentials in URLs, localhost, non-allowlisted hosts, and private DNS', async () => {
    await assert.rejects(
      () =>
        validateOutboundUrl('http://boards-api.greenhouse.io/v1/boards/acme/jobs', {
          allowedHosts,
          dnsLookup: publicDns,
        }),
      (err) => err.code === 'SSRF_PROTOCOL_BLOCKED'
    );

    await assert.rejects(
      () =>
        validateOutboundUrl('https://user:pass@boards-api.greenhouse.io/jobs', {
          allowedHosts,
          dnsLookup: publicDns,
        }),
      (err) => err.code === 'SSRF_AUTH_BLOCKED'
    );

    await assert.rejects(
      () => validateOutboundUrl('https://localhost:8080/internal', { allowedHosts }),
      (err) => err.code === 'SSRF_LOCAL_BLOCKED'
    );

    await assert.rejects(
      () => validateOutboundUrl('https://169.254.169.254/latest/meta-data', { allowedHosts }),
      (err) => err.code === 'SSRF_PRIVATE_IP_BLOCKED'
    );

    await assert.rejects(
      () =>
        validateOutboundUrl('https://evil.example.com/jobs', {
          allowedHosts,
          dnsLookup: publicDns,
        }),
      (err) => err.code === 'SSRF_HOST_NOT_ALLOWED'
    );

    await assert.rejects(
      () =>
        validateOutboundUrl('https://boards-api.greenhouse.io/v1/boards/acme/jobs', {
          allowedHosts,
          dnsLookup: rebindingDns,
        }),
      (err) => err.code === 'SSRF_DNS_PRIVATE_IP'
    );
  });
});
