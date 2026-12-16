import { OdpResource } from '@inflowpayai/inflow-core';
import { Cli } from 'incur';
import { render } from 'ink-testing-library';
import { describe, expect, it, vi } from 'vitest';
import { createOfferingsCli } from '../../../src/commands/odp/offerings.js';
import { discoveryOutput } from '../../../src/commands/odp/schema.js';
import * as renderer from '../../../src/utils/render-ink-until-exit.js';

const document = {
  odp_version: '1.0',
  name: 'Compute',
  description: 'Compute catalog',
  language: 'en',
  localizations: ['en'],
  http: { endpoint_base: '/odp' },
  operations: ['list-offerings', 'get-offering', 'search-offerings'].map((name) => ({
    name,
    authentication: 'not-required',
  })),
};
const headers = { 'content-type': 'application/odp+json' };

function fixture(hosts: string[], last?: string) {
  const items = hosts.map((host) => ({
    ...document,
    service_origin: 'https://' + host + '.example',
    ...(host === 'missing-id' ? {} : { service_id: host }),
    indexed_at: '2026-09-18T12:00:00Z',
  }));
  const requests: Request[] = [];
  const completed: string[] = [];
  let release: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const resource = new OdpResource('production', () => Promise.resolve(Response.json({ items }))).withServiceTransport({
    inspectionTransport: (url) =>
      new URL(url instanceof Request ? url.url : url).hostname === 'unreachable.example'
        ? Promise.reject(new TypeError('private inspection failure'))
        : Promise.resolve(Response.json(document, { headers })),
    transport: async (input, init) => {
      const request = new Request(input, init);
      requests.push(request);
      const host = new URL(request.url).hostname.replace('.example', '');
      if (host === last) await ready;
      completed.push(host);
      release();
      if (host === 'offline')
        throw new TypeError('private network failure', {
          cause: Object.assign(new Error('private address'), { code: 'ECONNRESET' }),
        });
      if (host === 'unknown') throw new TypeError('private network failure');
      if (host === 'paged') {
        if (new URL(request.url).pathname === '/next')
          return Response.json(
            {
              odp_version: '1.0',
              items: [
                { id: 'two', name: 'Two' },
                { id: 'three', name: 'Three' },
              ],
            },
            { headers },
          );
        return Response.json(
          {
            odp_version: '1.0',
            items: [{ id: 'one', name: 'One' }],
            next: '/next',
            refinements: [{ filter_id: 'memory', values: [{ value: 80, count: 12, count_relation: 'lower_bound' }] }],
          },
          { headers },
        );
      }
      if (host === 'counts')
        return Response.json(
          {
            odp_version: '1.0',
            items: [],
            refinements: [
              { filter_id: 'memory', values: [{ value: 80, count: 0 }] },
              { filter_id: 'readonly', values: [{ value: false, count: 0 }] },
              { filter_id: 'region', values: [{ value: 'east', count: 0 }] },
            ],
          },
          { headers },
        );
      const status = host === 'missing-id' ? 403 : Number(host);
      if (status >= 400)
        return Response.json(
          {
            type: 'https://errors.example/problem',
            title: 'private provider failure',
            detail: 'private detail',
            code: 'REQUEST_FAILED',
            status,
          },
          { status, headers: { 'content-type': 'application/problem+json', 'x-diagnostic': 'private header' } },
        );
      return Response.json(
        { odp_version: '1.0', items: host === 'empty' ? [] : [{ id: 'a100', name: 'A100 GPU' }] },
        { headers },
      );
    },
  });
  const cli = createOfferingsCli(resource);
  async function json(...options: string[]) {
    const output: string[] = [];
    const exit = vi.fn();
    await cli.serve(['discover', 'gpu', ...options, '--format', 'json'], {
      exit,
      stdout: (chunk) => output.push(chunk),
    });
    expect(exit.mock.calls.every(([code]) => code === 0)).toBe(true);
    expect(output.join('')).not.toContain('private');
    const result: unknown = JSON.parse(output.join(''));
    expect(result).toHaveProperty('refinements');
    return discoveryOutput.parse(result);
  }
  async function terminal(...options: string[]) {
    const descriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    const rendered = vi.spyOn(renderer, 'renderInkUntilExit').mockResolvedValue(undefined);
    try {
      await cli.serve(['discover', 'gpu', ...options], { exit: vi.fn(), stdout: vi.fn() });
      const element = rendered.mock.calls[0]?.[0];
      if (!element) throw new Error('Missing discovery view');
      const view = render(element);
      try {
        return view.lastFrame();
      } finally {
        view.unmount();
      }
    } finally {
      rendered.mockRestore();
      if (descriptor === undefined) Reflect.deleteProperty(process.stdout, 'isTTY');
      else Object.defineProperty(process.stdout, 'isTTY', descriptor);
    }
  }
  return { json, terminal, requests, resource, completed };
}

describe('federated Offering discovery', () => {
  const flags = ['--refinement', 'memory', '--refinement', 'readonly', '--refinement', 'region'];
  it('keeps first-page refinement counts separate from limited items and absent counts', async () => {
    const { json, requests } = fixture(['paged', 'counts', 'catalog', '403']);
    const result = await json(...flags, '--max-offerings-per-service', '2');
    expect(requests.map((r) => r.method + ' ' + r.url).sort()).toEqual([
      'GET https://paged.example/next',
      'POST https://403.example/odp/offerings/search?representation=terse',
      'POST https://catalog.example/odp/offerings/search?representation=terse',
      'POST https://counts.example/odp/offerings/search?representation=terse',
      'POST https://paged.example/odp/offerings/search?representation=terse',
    ]);
    for (const request of requests.filter((r) => r.method === 'POST'))
      expect(await request.json()).toMatchObject({ query: 'gpu', refinements: ['memory', 'readonly', 'region'] });
    expect(result.items.map((item) => item.offering.id)).toEqual(['one', 'two', 'a100']);
    expect(result.issues).toMatchObject([{ service_id: '403' }]);
    expect(result).toMatchObject({
      refinements: [
        {
          service: { service_origin: 'https://paged.example' },
          filter_id: 'memory',
          values: [{ value: 80, count: 12, count_relation: 'lower_bound' }],
        },
        {
          service: { service_origin: 'https://counts.example' },
          filter_id: 'memory',
          values: [{ value: 80, count: 0 }],
        },
        {
          service: { service_origin: 'https://counts.example' },
          filter_id: 'readonly',
          values: [{ value: false, count: 0 }],
        },
        {
          service: { service_origin: 'https://counts.example' },
          filter_id: 'region',
          values: [{ value: 'east', count: 0 }],
        },
      ],
    });
  });

  it('renders counts with their Service origins alongside partial failures and without matches', async () => {
    const frame = await fixture(['paged', 'counts', '403']).terminal(...flags);
    expect(frame).toContain('Compute (https://paged.example)');
    expect(frame).toContain('80: at least 12');
    expect(frame).toContain('Compute (https://counts.example)');
    expect(frame).toContain('80: 0');
    expect(frame?.match(/Refinement counts for memory/g)).toHaveLength(2);
    expect(frame).toContain('Discovery incomplete');
    const empty = await fixture(['counts']).terminal(...flags);
    expect(empty).toContain('false: 0');
    expect(empty).toContain('east: 0');
  });

  it.each(['catalog', '403'])('retains matches and attributes failures when %s finishes last', async (last) => {
    const { json, completed } = fixture(['catalog', '403'], last);
    const result = await json();
    expect(completed.at(-1)).toBe(last);
    expect(result.items).toMatchObject([
      { service: { service_origin: 'https://catalog.example' }, offering: { id: 'a100' } },
    ]);
    expect(result.issues).toEqual([
      {
        service_id: '403',
        service_origin: 'https://403.example',
        code: 'ODP_DISCOVERY_ACCESS_DENIED',
        message: 'Check authentication and access to this Service.',
        retryable: false,
      },
    ]);
  });

  it('keeps safe issue categories and directory order in MCP output', async () => {
    const { resource } = fixture(['paged', '401', 'offline', 'unknown', 'unreachable', '429', '503']);
    const cli = Cli.create('inflow', { mcp: { tools: { discovery: 'direct' } } }).command(
      Cli.create('odp').command(createOfferingsCli(resource)),
    );
    const response = await cli.fetch(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'odp_offerings_discover',
            arguments: { query: 'gpu', refinement: ['memory'], maxOfferingsPerService: 1 },
          },
        }),
      }),
    );
    const body: unknown = await response.json();
    expect(JSON.stringify(body)).not.toContain('private');
    expect(body).toMatchObject({
      result: {
        structuredContent: {
          items: [{ offering: { id: 'one' } }],
          refinements: [
            {
              service: { service_origin: 'https://paged.example', service_id: 'paged' },
              filter_id: 'memory',
              values: [{ value: 80, count: 12, count_relation: 'lower_bound' }],
            },
          ],
          issues: [
            { service_id: '401', code: 'ODP_DISCOVERY_ACCESS_DENIED', retryable: false },
            { service_id: 'offline', code: 'ODP_DISCOVERY_TRANSPORT_FAILED', retryable: true },
            { service_id: 'unknown', code: 'ODP_DISCOVERY_FAILED', retryable: false },
            { service_id: 'unreachable', code: 'ODP_DISCOVERY_TRANSPORT_FAILED', retryable: true },
            { service_id: '429', code: 'ODP_DISCOVERY_RATE_LIMITED', retryable: true },
            { service_id: '503', code: 'ODP_DISCOVERY_SERVICE_UNAVAILABLE', retryable: true },
          ],
        },
      },
    });
  });

  it.each([
    [
      '--filter',
      '{"id":"memory","operator":"eq","value":80}',
      { filters: [{ id: 'memory', operator: 'eq', value: 80 }] },
    ],
    ['--sort', 'price', { sort: 'price' }],
    ['--collection-id', 'compute', { collection_id: 'compute' }],
    ['--refinement', 'memory', { refinements: ['memory'] }],
  ] as const)('never retries without %s', async (flag, value, expected) => {
    const host = flag === '--collection-id' ? '404' : '400';
    const { json, requests } = fixture([host]);
    const result = await json(flag, value);
    expect(result.items).toEqual([]);
    expect(result.issues).toMatchObject([
      { code: host === '404' ? 'ODP_DISCOVERY_NOT_FOUND' : 'ODP_DISCOVERY_REQUEST_REJECTED' },
    ]);
    expect(requests).toHaveLength(1);
    const request = requests[0];
    if (!request) throw new Error('Missing search request');
    expect(request.method).toBe('POST');
    expect(await request.json()).toMatchObject({ query: 'gpu', ...expected });
  });

  it('attributes a failure by origin when the directory supplies no Service identifier', async () => {
    const { json, terminal } = fixture(['missing-id']);
    const { issues } = await json();
    expect(issues).toMatchObject([
      { service_origin: 'https://missing-id.example', code: 'ODP_DISCOVERY_ACCESS_DENIED' },
    ]);
    expect(issues[0]).not.toHaveProperty('service_id');
    expect(await terminal()).toContain('https://missing-id.example');
  });

  it('keeps directory failure at command level', async () => {
    const resource = new OdpResource('production', () => Promise.reject(new Error('private directory failure')));
    const output: string[] = [];
    const exit = vi.fn();
    await createOfferingsCli(resource).serve(['discover', 'gpu', '--format', 'json'], {
      exit,
      stdout: (chunk) => output.push(chunk),
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(output.join(''))).toMatchObject({ code: 'ODP_OFFERING_DISCOVERY_FAILED' });
    expect(output.join('')).not.toContain('private');
  });

  it('distinguishes empty catalogs, failed discovery and partial matches', async () => {
    expect(await fixture(['empty']).json()).toEqual({ items: [], issues: [], refinements: [] });
    expect(await fixture(['catalog']).json()).toMatchObject({ issues: [] });
    expect(await fixture(['empty']).terminal()).toContain('No Offerings found.');
    const failed = await fixture(['403', 'offline']).terminal();
    expect(failed).toContain('Discovery incomplete. No Offerings returned.');
    expect(failed).toContain('https://403.example');
    expect(failed).toContain('Check authentication');
    expect(failed).toContain('https://offline.example');
    expect(failed).toContain('Check connectivity');
    expect(failed).not.toContain('private');
    const mixed = await fixture(['catalog', '503']).terminal();
    expect(mixed).toContain('A100 GPU');
    expect(mixed).toContain('Discovery incomplete');
    expect(mixed).toContain('Retry later');
  });
});
