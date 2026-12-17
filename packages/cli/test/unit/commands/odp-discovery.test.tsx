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
  search_capabilities: {
    filters: {
      inline: [
        ['memory', 'integer'],
        ['readonly', 'boolean'],
        ['region', 'string'],
      ].map(([id, type]) => ({ id, type, title: id, description: id, operators: ['eq'], refinable: true })),
    },
    sorts: {
      inline: [
        {
          id: 'price',
          title: 'Price',
          description: 'Price',
          keys: [{ filter_id: 'memory', direction: 'ascending', missing: 'last' }],
        },
      ],
    },
  },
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
  const directory = vi.fn(() => Promise.resolve(Response.json({ items })));
  const inspections: string[] = [];
  const resource = new OdpResource('production', directory).withServiceTransport({
    inspectionTransport: (url) => {
      const service = new URL(url instanceof Request ? url.url : url);
      inspections.push(service.hostname);
      return service.hostname === 'unreachable.example'
        ? Promise.reject(new TypeError('private inspection failure'))
        : Promise.resolve(
            Response.json(
              service.hostname === 'unsupported.example' ? { ...document, search_capabilities: undefined } : document,
              { headers },
            ),
          );
    },
    transport: async (input, init) => {
      const request = new Request(input, init);
      requests.push(request);
      const host = new URL(request.url).hostname.replace('.example', '');
      if (host === last) await ready;
      completed.push(host);
      release();
      if (host === 'limited')
        return new Response(new Uint8Array(16385), {
          status: 429,
          headers: { 'content-type': 'application/problem+json' },
        });
      if (host === 'malformed') return new Response('{"private":', { headers });
      if (host === 'invalid') return Response.json({ odp_version: '1.0', items: 'private' }, { headers });
      if (host === 'large') return new Response(new Uint8Array(524289), { headers });
      if (host === 'declared') return new Response(null, { headers: { ...headers, 'content-length': '524289' } });
      if (host === 'offline')
        throw new TypeError('private network failure', {
          cause: Object.assign(new Error('private address'), { code: 'ECONNRESET' }),
        });
      if (host === 'unknown') throw new TypeError('private network failure');
      if (host === 'partial' && new URL(request.url).pathname === '/next')
        return new Response('private continuation error', { status: 503, headers: { 'retry-after': '0' } });
      if (host === 'paged' || host === 'partial') {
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
          {
            status,
            headers: {
              'content-type': 'application/problem+json',
              'x-diagnostic': 'private header',
              'retry-after': '60',
            },
          },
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
  return { json, terminal, requests, resource, completed, directory, inspections };
}

describe('federated Offering discovery', () => {
  const flags = ['--refinement', 'memory', '--refinement', 'readonly', '--refinement', 'region'];
  it('retains one initial page and issue in Service order after exhausting only the failed continuation', async () => {
    const { json, requests, directory } = fixture(['partial', 'unsupported', 'catalog'], 'partial');
    const result = await json('--refinement', 'memory');
    expect(result.items.map(({ offering }) => offering.id)).toEqual(['one', 'a100']);
    expect(result.refinements).toMatchObject([
      {
        service: { service_origin: 'https://partial.example' },
        filter_id: 'memory',
        values: [{ value: 80, count: 12, count_relation: 'lower_bound' }],
      },
    ]);
    expect(result.issues).toMatchObject([
      { service_id: 'partial', code: 'ODP_DISCOVERY_SERVICE_UNAVAILABLE', retryable: true },
      {
        service_id: 'unsupported',
        code: 'ODP_DISCOVERY_REQUEST_REJECTED',
        retryable: false,
      },
    ]);
    expect(result.issues[1]?.message).toContain('--refinement');
    expect(directory).toHaveBeenCalledTimes(1);
    expect(
      requests
        .filter((r) => r.method === 'POST')
        .map((r) => new URL(r.url).hostname)
        .sort(),
    ).toEqual(['catalog.example', 'partial.example']);
    expect(requests.filter((r) => r.method === 'GET').map((r) => r.url)).toEqual(
      Array(4).fill('https://partial.example/next'),
    );
  });

  it('shows selector guidance alongside other Services in human output', async () => {
    const { terminal, requests } = fixture(['unsupported', 'catalog']);
    const output = await terminal('--filter', JSON.stringify({ id: 'memory', operator: 'eq', value: 80 }));
    expect(output).toContain('A100 GPU');
    expect(output).toContain('https://unsupported.example');
    expect(output).toContain('--filter');
    expect(requests).toHaveLength(1);
  });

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

  it.each(['paged', 'partial'] as const)('preserves ordered MCP results and issues for %s', async (host) => {
    const { resource, requests } = fixture([
      host,
      'unsupported',
      '401',
      'offline',
      'unknown',
      'unreachable',
      '429',
      '503',
    ]);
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
            arguments: { query: 'gpu', refinement: ['memory'], maxOfferingsPerService: host === 'paged' ? 1 : 2 },
          },
        }),
      }),
    );
    const body: unknown = await response.json();
    expect(JSON.stringify(body)).not.toContain('private');
    expect(requests.filter((r) => new URL(r.url).pathname === '/next')).toHaveLength(host === 'paged' ? 0 : 4);
    expect(requests.some((r) => new URL(r.url).hostname === 'unsupported.example')).toBe(false);
    expect(body).toMatchObject({
      result: {
        structuredContent: {
          items: [{ offering: { id: 'one' } }],
          refinements: [
            {
              service: { service_origin: 'https://' + host + '.example', service_id: host },
              filter_id: 'memory',
              values: [{ value: 80, count: 12, count_relation: 'lower_bound' }],
            },
          ],
          issues: [
            ...(host === 'paged'
              ? []
              : [{ service_id: 'partial', code: 'ODP_DISCOVERY_SERVICE_UNAVAILABLE', retryable: true }]),
            { service_id: 'unsupported', code: 'ODP_DISCOVERY_REQUEST_REJECTED', retryable: false },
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

  it('forwards scoped filters and sorts once per Service without capability preflight', async () => {
    const { json, requests, directory, inspections } = fixture(['catalog', '403']);
    const filter = { id: 'readonly', operator: 'eq', value: false };
    const result = await json('--collection-id', 'compute', '--filter', JSON.stringify(filter), '--sort', 'first');
    expect(directory).toHaveBeenCalledTimes(1);
    expect(inspections.sort()).toEqual(['403.example', 'catalog.example']);
    expect(result.issues).toMatchObject([{ service_id: '403', code: 'ODP_DISCOVERY_ACCESS_DENIED' }]);
    expect(requests.map((r) => r.method + ' ' + r.url).sort()).toEqual([
      'POST https://403.example/odp/offerings/search?representation=terse',
      'POST https://catalog.example/odp/offerings/search?representation=terse',
    ]);
    for (const request of requests)
      expect(await request.json()).toMatchObject({ collection_id: 'compute', filters: [filter], sort: 'first' });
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

  it('attributes invalid and oversized results without guessing untyped failures', async () => {
    const { json, requests } = fixture(['malformed', 'invalid', 'large', 'unknown', 'catalog']);
    const result = await json();
    expect(result.items).toHaveLength(1);
    expect(result.issues).toMatchObject([
      { service_id: 'malformed', code: 'ODP_DISCOVERY_RESPONSE_INVALID', retryable: false },
      { service_id: 'invalid', code: 'ODP_DISCOVERY_RESPONSE_INVALID', retryable: false },
      { service_id: 'large', code: 'ODP_DISCOVERY_RESPONSE_TOO_LARGE', retryable: false },
      { service_id: 'unknown', code: 'ODP_DISCOVERY_FAILED', retryable: false },
    ]);
    expect(requests).toHaveLength(5);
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

describe('Service read failures', () => {
  async function search(host: string, human = false) {
    const { resource, requests } = fixture([]);
    const output: string[] = [];
    const exit = vi.fn();
    const descriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    if (human) Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    try {
      await createOfferingsCli(resource).serve(
        ['search', 'https://' + host + '.example', 'gpu', ...(human ? [] : ['--format', 'json'])],
        { exit, stdout: (chunk) => output.push(chunk) },
      );
    } finally {
      if (descriptor === undefined) Reflect.deleteProperty(process.stdout, 'isTTY');
      else Object.defineProperty(process.stdout, 'isTTY', descriptor);
    }
    expect(exit).toHaveBeenCalledWith(1);
    expect(requests.map((request) => request.method)).toEqual(['POST']);
    expect(output.join('')).not.toContain('private');
    return output.join('');
  }

  it.each([
    [400, 'request_rejected', false, 'Check the requested parameters'],
    [401, 'access_denied', false, 'Check authentication'],
    [403, 'access_denied', false, 'Check authentication'],
    [404, 'not_found', false, 'Check the resource'],
    [429, 'rate_limited', true, 'Retry later'],
    [503, 'service_unavailable', true, 'Retry later'],
  ] as const)('keeps HTTP %i actionable and safe', async (status, reason, retryable, guidance) => {
    const output = await search(String(status));
    expect(output).toContain(guidance);
    expect(JSON.parse(output)).toMatchObject({
      code: 'ODP_SERVICE_HTTP_ERROR',
      details: { status, reason },
      retryable,
    });
    expect(await search(String(status), true)).toContain(guidance);
  });

  it.each([
    ['malformed', 'ODP_SERVICE_RESPONSE_INVALID', 'invalid_response', 'invalid ODP response'],
    ['invalid', 'ODP_SERVICE_RESPONSE_INVALID', 'invalid_response', 'invalid ODP response'],
    ['large', 'ODP_SERVICE_RESPONSE_TOO_LARGE', 'response_too_large', 'smaller response'],
    ['declared', 'ODP_SERVICE_RESPONSE_TOO_LARGE', 'response_too_large', 'smaller response'],
  ])('reports %s Service responses', async (host, code, reason, guidance) => {
    expect(JSON.parse(await search(host))).toMatchObject({ code, details: { reason }, retryable: false });
    expect(await search(host, true)).toContain(guidance);
  });

  it('retains the status of an oversized problem response', async () => {
    expect(JSON.parse(await search('limited'))).toMatchObject({
      code: 'ODP_SERVICE_HTTP_ERROR',
      details: { reason: 'rate_limited', status: 429 },
      retryable: true,
    });
  });

  it('returns only safe rate-limit details through MCP', async () => {
    const { resource, requests } = fixture([]);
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
          params: { name: 'odp_offerings_search', arguments: { service: 'https://429.example', query: 'gpu' } },
        }),
      }),
    );
    const body: unknown = await response.json();
    expect(body).toMatchObject({
      result: { isError: true },
    });
    expect(JSON.stringify(body)).toContain('rate_limited');
    expect(JSON.stringify(body)).not.toContain('private');
    expect(requests).toHaveLength(1);
  });
});
