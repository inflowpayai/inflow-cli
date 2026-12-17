import { describe, expect, it, vi } from 'vitest';
import { createInMemoryOdpCache } from '@offering-protocol/agent';
import {
  createTapFetch,
  Inflow,
  TapSigningError,
  DirectoryResponseTooLargeError,
  OdpResponseTooLargeError,
  OdpResource,
} from '../../src/index.js';
import type { DirectoryServiceFilters, ICliCapabilitiesResource, ITapResource } from '../../src/index.js';

const serviceDocument = {
  odp_version: '1.0',
  name: 'Compute',
  description: 'Compute catalog',
  language: 'en',
  localizations: ['en'],
  operations: [
    { authentication: 'not-required', name: 'get-offering' },
    { authentication: 'not-required', name: 'list-offerings' },
  ],
  http: { endpoint_base: '/odp' },
  protocols: { payments: [{ name: 'x402', authentication: 'not-required', options: ['arc', 'monad'] }] },
};

describe('Inflow.odp', () => {
  it.each([undefined, 'test-user'])(
    'keeps federated transports separate with cache partition %s',
    async (cachePartition) => {
      const directoryRequests: Request[] = [];
      const serviceRequests: Request[] = [];
      const services = ['catalog', 'offline', 'reset', 'invalid', 'signing'].map((name) => ({
        ...serviceDocument,
        service_id: name,
        service_origin: `https://${name}.example`,
        indexed_at: '2026-09-18T12:00:00Z',
        source: { type: 'odp', url: `https://${name}.example/.well-known/odp`, x402_discovery: false },
      }));
      const directoryTransport: typeof globalThis.fetch = (input, init) => {
        directoryRequests.push(new Request(input, init));
        return Promise.resolve(Response.json({ items: services }));
      };
      const inspectionTransport: typeof globalThis.fetch = (input, init) => {
        serviceRequests.push(new Request(input, init));
        return Promise.resolve(Response.json(serviceDocument, { headers: { 'content-type': 'application/odp+json' } }));
      };
      const catalogTransport: typeof globalThis.fetch = (input, init) => {
        const request = new Request(input, init);
        serviceRequests.push(request);
        const host = new URL(request.url).hostname;
        if (host === 'reset.example') {
          const cause = Object.assign(new Error('private connection details'), { code: 'ECONNRESET' });
          return Promise.reject(new TypeError('private failure', { cause }));
        }
        if (host === 'signing.example')
          return Promise.reject(new TapSigningError(new Error('private signing failure')));
        if (host === 'invalid.example') return Promise.reject(new TypeError('invalid request'));
        return Promise.resolve(
          host === 'offline.example'
            ? Response.json({ title: 'Unavailable' }, { status: 503, headers: { 'retry-after': '60' } })
            : Response.json(
                { odp_version: '1.0', items: [{ id: 'gpu', name: '\u001b[31mGPU\u001b[0m' }] },
                { headers: { 'content-type': 'application/odp+json' } },
              ),
        );
      };
      const resource = new Inflow({ fetch: directoryTransport, apiKey: 'platform-only-key' }).odp.withServiceTransport({
        transport: catalogTransport,
        inspectionTransport,
        ...(cachePartition === undefined ? {} : { cachePartition }),
      });
      const results = [];
      for await (const result of resource.searchOfferingsAcrossServices({
        maxServices: services.length,
        concurrency: 1,
      }))
        results.push(result);
      expect(results).toHaveLength(services.length);
      expect(results[0], JSON.stringify(results)).toMatchObject({
        type: 'offering',
        service: { service_id: 'catalog' },
        offering: { id: 'gpu', name: 'GPU' },
      });
      expect(results[1]).toMatchObject({ type: 'issue', service: { service_id: 'offline' } });
      expect(results[2]).toMatchObject({
        type: 'issue',
        service: { service_id: 'reset' },
        issue: { cause: { name: 'InflowTransportError', code: 'transport_error' } },
      });
      expect(JSON.stringify(results[2])).not.toContain('private');
      expect(results[3]).toMatchObject({ type: 'issue', service: { service_id: 'invalid' } });
      expect(JSON.stringify(results[3])).not.toContain('transport_error');
      expect(results[4]).toMatchObject({
        type: 'issue',
        service: { service_id: 'signing' },
        issue: { cause: { name: 'TapSigningError' } },
      });
      expect(JSON.stringify(results[4])).not.toContain('private');
      expect(directoryRequests).toHaveLength(1);
      expect(new URL(directoryRequests[0]?.url ?? '').hostname).toBe('directory.offeringprotocol.org');
      expect(serviceRequests.map((request) => new URL(request.url).pathname)).toContain('/odp/offerings');
      for (const request of [...directoryRequests, ...serviceRequests]) {
        expect(request.headers.has('authorization')).toBe(false);
        expect(request.headers.has('x-api-key')).toBe(false);
      }
      expect(JSON.stringify(results)).not.toContain('\\u001b');
    },
  );

  it('retries the same Directory search without forwarding platform credentials', async () => {
    const requests: Request[] = [];
    const inflow = new Inflow({
      apiKey: 'platform-only-key',
      fetch: (input, init) => {
        requests.push(new Request(input, init));
        return Promise.resolve(
          requests.length === 1
            ? new Response('private failure', { status: 429, headers: { 'retry-after': '0' } })
            : Response.json({ items: [] }),
        );
      },
    });
    const page = await inflow.odp.searchServices({ query: 'plants' }).pages[Symbol.asyncIterator]().next();
    expect(page.value).toMatchObject({ items: [] });
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.method).toBe('POST');
      expect(new URL(request.url).pathname).toBe('/v1/services/search');
      expect(await request.json()).toMatchObject({ query: 'plants' });
      expect(request.headers.has('authorization')).toBe(false);
      expect(request.headers.has('x-api-key')).toBe(false);
    }
  });

  it('cancels discovery during a retry delay without replaying a Service request', async () => {
    const headers = { 'content-type': 'application/odp+json' };
    const controller = new AbortController();
    const service = {
      ...serviceDocument,
      service_origin: 'https://catalog.example',
      indexed_at: '2026-09-18T12:00:00Z',
    };
    const transport = vi.fn(() => {
      setTimeout(() => controller.abort(), 0);
      return Promise.resolve(new Response('private failure', { status: 429, headers: { 'retry-after': '10' } }));
    });
    const resource = new OdpResource('production', () =>
      Promise.resolve(Response.json({ items: [service] })),
    ).withServiceTransport({
      inspectionTransport: () => Promise.resolve(Response.json(serviceDocument, { headers })),
      transport,
    });
    const iterator = resource.searchOfferingsByService({ signal: controller.signal })[Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toMatchObject({ name: 'AbortError' });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('separates refinement diagnostics from continuation failure (next=%s)', async (next) => {
    const headers = { 'content-type': 'application/odp+json' };
    const filters = ['ready', 'other'].map((id) => ({
      id,
      title: id,
      description: id,
      type: 'boolean',
      operators: ['eq'],
      refinable: true,
    }));
    const document = {
      ...serviceDocument,
      operations: [...serviceDocument.operations, { name: 'search-offerings', authentication: 'not-required' }],
      search_capabilities: { filters: { inline: filters } },
    };
    const service = { ...document, service_origin: 'https://catalog.example', indexed_at: '2026-09-18T12:00:00Z' };
    const good = { filter_id: 'ready', values: [{ value: false, count: 0 }] };
    const transport = vi.fn<typeof fetch>((input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname === '/next')
        return Promise.resolve(new Response('private failure', { status: 503, headers: { 'retry-after': '60' } }));
      return Promise.resolve(
        Response.json(
          {
            odp_version: '1.0',
            items: [{ id: 'one', name: 'One' }],
            ...(next ? { next: '/next' } : {}),
            refinements: [
              good,
              { filter_id: 'other', values: [{ value: 'false', count: 4 }] },
              { filter_id: 'local', values: [{ value: true, count: 5 }] },
            ],
          },
          { headers },
        ),
      );
    });
    const resource = new OdpResource('production', () =>
      Promise.resolve(Response.json({ items: [service] })),
    ).withServiceTransport({
      inspectionTransport: () => Promise.resolve(Response.json(document, { headers })),
      transport,
    });
    const events = [];
    for await (const event of resource.searchOfferingsByService({
      offerings: { query: 'gpu', collection_id: 'compute', refinements: ['ready', 'other', 'local'] },
    }))
      events.push(event);
    expect(events).toMatchObject([
      {
        type: 'result',
        items: [{ id: 'one' }],
        refinements: [good],
        refinementDetails: {
          resolved: [{ definition: { id: 'ready', type: 'boolean' }, group: good }],
          issues: [
            { filterId: 'other', kind: 'invalid_value' },
            { filterId: 'local', kind: 'unresolved_filter' },
          ],
        },
      },
      ...(next ? [{ type: 'issue', issue: { cause: { status: 503 } } }] : []),
    ]);
    expect(transport.mock.calls.map((call) => new Request(...call).method)).toEqual(next ? ['POST', 'GET'] : ['POST']);
  });

  it('preserves first-page counts, empty Services and scoped errors through the bounded discovery adapter', async () => {
    const document = {
      ...serviceDocument,
      operations: [...serviceDocument.operations, { name: 'search-offerings', authentication: 'not-required' }],
      search_capabilities: {
        filters: {
          inline: [
            {
              id: 'readonly',
              title: 'Read only',
              description: 'Read only',
              type: 'boolean',
              operators: ['eq'],
              refinable: true,
            },
          ],
        },
      },
    };
    const services = ['first', 'second', 'empty', 'large', 'limited', 'malformed'].map((name) => ({
      ...document,
      service_origin: `https://${name}.example`,
      indexed_at: '2026-09-18T12:00:00Z',
    }));
    const headers = { 'content-type': 'application/odp+json' };
    const requests: Request[] = [];
    const odp = new OdpResource('production', () =>
      Promise.resolve(Response.json({ items: services })),
    ).withServiceTransport({
      inspectionTransport: () => Promise.resolve(Response.json(document, { headers })),
      transport: (input, init) => {
        const request = new Request(input, init);
        requests.push(request);
        const { hostname, pathname } = new URL(request.url);
        if (hostname === 'malformed.example')
          return Promise.resolve(new Response('private malformed body', { headers }));
        if (hostname === 'large.example') return Promise.resolve(new Response(new Uint8Array(524289), { headers }));
        if (hostname === 'limited.example')
          return Promise.resolve(
            new Response(new Uint8Array(16385), {
              status: 429,
              headers: { 'content-type': 'application/problem+json' },
            }),
          );
        if (hostname === 'empty.example')
          return Promise.resolve(Response.json({ odp_version: '1.0', items: [] }, { headers }));
        if (pathname === '/next')
          return Promise.resolve(
            Response.json(
              {
                odp_version: '1.0',
                items: [
                  { id: 'two', name: 'Two' },
                  { id: 'three', name: 'Three' },
                ],
              },
              { headers },
            ),
          );
        const first = hostname === 'first.example';
        return Promise.resolve(
          Response.json(
            {
              odp_version: '1.0',
              items: [{ id: 'one', name: '\u001b[31mOne\u001b[0m' }],
              ...(first ? { next: '/next' } : {}),
              refinements: [{ filter_id: 'readonly', values: [{ value: first, count: first ? 7 : 11 }] }],
            },
            { headers },
          ),
        );
      },
    });
    const results = [];
    for await (const event of odp.searchOfferingsByService({
      maxOfferingsPerService: 2,
      offerings: { query: 'gpu', refinements: ['readonly'] },
    }))
      results.push(event);
    expect(results).toMatchObject([
      {
        type: 'result',
        service: { service_origin: 'https://first.example' },
        items: [{ name: 'One' }, { name: 'Two' }],
        refinements: [{ filter_id: 'readonly', values: [{ value: true, count: 7 }] }],
      },
      {
        type: 'result',
        service: { service_origin: 'https://second.example' },
        items: [{ name: 'One' }],
        refinements: [{ filter_id: 'readonly', values: [{ value: false, count: 11 }] }],
      },
      { type: 'result', service: { service_origin: 'https://empty.example' }, items: [], refinements: [] },
      {
        type: 'issue',
        service: { service_origin: 'https://large.example' },
        issue: { cause: { code: 'response_too_large', name: 'OdpResponseTooLargeError' } },
      },
      {
        type: 'issue',
        service: { service_origin: 'https://limited.example' },
        issue: { cause: { status: 429, retryable: true } },
      },
      {
        type: 'issue',
        service: { service_origin: 'https://malformed.example' },
        issue: { cause: { name: 'SyntaxError' } },
      },
    ]);
    expect(JSON.stringify(results)).not.toContain('private malformed body');
    expect(requests.map((r) => r.method + ' ' + new URL(r.url).pathname).sort()).toEqual([
      'GET /next',
      ...services.map(() => 'POST /odp/offerings/search'),
    ]);
    for (const request of requests)
      if (request.method === 'POST')
        expect(await request.json()).toMatchObject({ query: 'gpu', refinements: ['readonly'] });
  });

  it('exposes typed size failures through the public Directory and Service clients', async () => {
    const oversized = (mediaType: string) =>
      Promise.resolve(new Response(null, { headers: { 'content-length': '524289', 'content-type': mediaType } }));
    const odp = new OdpResource('production', () => oversized('application/json')).withServiceTransport({
      inspectionTransport: () =>
        Promise.resolve(Response.json(serviceDocument, { headers: { 'content-type': 'application/odp+json' } })),
      transport: () => oversized('application/odp+json'),
    });
    await expect(odp.searchServices().pages[Symbol.asyncIterator]().next()).rejects.toBeInstanceOf(
      DirectoryResponseTooLargeError,
    );
    await expect(odp.service({ serviceUrl: 'https://compute.example' }).getOffering('gpu')).rejects.toBeInstanceOf(
      OdpResponseTooLargeError,
    );
  });

  it('isolates concurrent and cached reads across access partitions sharing one cache', async () => {
    const cache = createInMemoryOdpCache();
    const headers = { 'content-type': 'application/odp+json', 'cache-control': 'private, max-age=120' };
    const calls: string[] = [];
    function client(owner: string) {
      const transport: typeof fetch = (input, init) => {
        const path = new URL(new Request(input, init).url).pathname;
        calls.push(owner + path);
        return Promise.resolve(
          Response.json(
            path === '/.well-known/odp'
              ? { ...serviceDocument, name: owner }
              : { odp_version: '1.0', id: 'gpu', name: owner },
            { headers },
          ),
        );
      };
      return new OdpResource('production', transport)
        .withServiceTransport({ cachePartition: owner, transport })
        .service({ serviceUrl: 'https://compute.example', cache });
    }
    async function read(owner: string) {
      const service = client(owner);
      expect((await service.inspect()).document.name).toBe(owner);
      expect((await service.getOffering('gpu')).name).toBe(owner);
    }
    await Promise.all([read('one'), read('two')]);
    await read('two');
    await read('one');
    expect(calls.sort()).toEqual([
      'one/.well-known/odp',
      'one/odp/offerings/gpu',
      'two/.well-known/odp',
      'two/odp/offerings/gpu',
    ]);
  });

  it.each(['production', 'sandbox'] as const)('uses mixed discovery without credentials in %s', async (environment) => {
    const calls: Request[] = [];
    const stamp = '2026-09-18T12:00:00Z';
    const service = {
      ...serviceDocument,
      service_id: 'compute',
      source: { type: 'odp', url: 'https://compute.example/.well-known/odp', x402_discovery: false },
      service_origin: 'https://compute.example',
      indexed_at: stamp,
      protocols: {
        enrollment: [{ name: 'aep' }],
        payments: [{ name: 'x402', authentication: 'not-required', options: ['arc', 'monad'] }],
      },
    };
    const fetch: typeof globalThis.fetch = (input, init) => {
      const request = new Request(input, init);
      calls.push(request);
      return Promise.resolve(
        Response.json(
          request.url.includes('suggestions')
            ? { items: ['\u001b[31mCompute\u001b[0m'] }
            : {
                items: [
                  {
                    type: 'service',
                    service,
                    indexed_at: stamp,
                    available_through: { service_id: 'platform', service_origin: 'https://platform.example' },
                  },
                  {
                    type: 'collection',
                    service,
                    indexed_at: stamp,
                    collection: { id: 'GPU', name: '\u001b[31mGPU\u001b[0m' },
                  },
                  { type: 'future', label: '\u001b[31mUnknown\u001b[0m' },
                ],
              },
        ),
      );
    };
    const resource = new Inflow({ environment, fetch }).odp;
    const items = [];
    const filters: DirectoryServiceFilters = { payments: [{ name: 'x402', options: ['arc', 'monad'] }] };
    for await (const item of resource.search({ query: 'compute', filters }).items) items.push(item);
    expect(items[0]).toMatchObject({
      type: 'service',
      service: { protocols: service.protocols },
      available_through: { service_id: 'platform' },
    });
    expect(items[1]).toMatchObject({ type: 'collection', collection: { id: 'GPU', name: 'GPU' } });
    expect(items[2]).toEqual({ type: 'unknown', resource_type: 'future', raw: { type: 'future', label: 'Unknown' } });
    const pages = [];
    for await (const page of resource.continueSearch('/v1/directory/search?cursor=opaque', { maxPages: 1 }).pages)
      pages.push(page);
    expect(pages[0]?.items).toEqual(items);
    await expect(resource.suggest({ prefix: 'om', filters })).resolves.toEqual(['Compute']);
    const origin =
      environment === 'sandbox' ? 'https://sandbox.inflowpay.ai' : 'https://directory.offeringprotocol.org';
    expect(calls.map((request) => [request.url, request.method])).toEqual([
      [`${origin}/v1/directory/search`, 'POST'],
      [`${origin}/v1/directory/search?cursor=opaque`, 'GET'],
      [`${origin}/v1/directory/suggestions`, 'POST'],
    ]);
    expect(await calls[0]?.json()).toEqual({ query: 'compute', filters });
    expect(await calls[2]?.json()).toEqual({ prefix: 'om', filters });
    expect(calls.every((request) => !request.headers.has('authorization'))).toBe(true);
  });

  it('accepts an empty suggestion result from the directory', async () => {
    const fetch: typeof globalThis.fetch = () => Promise.resolve(Response.json({ items: [] }));
    const inflow = new Inflow({ fetch });

    await expect(inflow.odp.suggestServices({ prefix: 'unmatched' })).resolves.toEqual([]);
  });

  it('uses the canonical sandbox directory and sanitizes directory results', async () => {
    const calls: Request[] = [];
    const fetch: typeof globalThis.fetch = (input, init) => {
      const request = new Request(input, init);
      calls.push(request);
      return Promise.resolve(
        Response.json({
          items: [
            {
              service_id: 'eb825701-7eab-42a4-ad1f-c73c7f163c8c',
              service_origin: 'https://compute.example',
              name: '\u001b[31mCompute\u001b[0m',
              description: 'Compute catalog',
              language: 'en',
              localizations: ['en'],
              operations: [
                { authentication: 'not-required', name: 'get-offering' },
                { authentication: 'not-required', name: 'list-offerings' },
              ],
              indexed_at: '2026-08-03T00:00:00Z',
            },
          ],
        }),
      );
    };
    const inflow = new Inflow({ environment: 'sandbox', fetch });
    const services = [];
    for await (const service of inflow.odp.searchServices().items) services.push(service);

    expect(calls[0]?.url).toBe('https://sandbox.inflowpay.ai/v1/services/search');
    expect(services[0]?.name).toBe('Compute');
    expect(services[0]?.['service_id']).toBe('eb825701-7eab-42a4-ad1f-c73c7f163c8c');
    expect(inflow.odp.environment).toBe('sandbox');

    const continued = [];
    for await (const page of inflow.odp.continueSearchServices('/v1/services/search?cursor=opaque', { maxPages: 1 })
      .pages) {
      continued.push(page);
    }
    expect(calls[1]?.url).toBe('https://sandbox.inflowpay.ai/v1/services/search?cursor=opaque');
    expect(calls[1]?.method).toBe('GET');
    expect(continued[0]?.items).toEqual(services);
    expect(calls[1]?.headers.has('authorization')).toBe(false);
    expect(calls[1]?.headers.has('x-api-key')).toBe(false);
  });

  it('uses the configured transport for Service inspection and clients', async () => {
    const calls: Request[] = [];
    const fetch: typeof globalThis.fetch = (input, init) => {
      const request = new Request(input, init);
      calls.push(request);
      if (new URL(request.url).pathname !== '/.well-known/odp') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              odp_version: '1.0',
              items: [{ id: 'gpu', name: '\u001b[31mGPU\u001b[0m' }],
            }),
            { headers: { 'content-type': 'application/odp+json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify(serviceDocument), {
          headers: { 'content-type': 'application/odp+json' },
        }),
      );
    };
    const inflow = new Inflow({ fetch });
    const inspection = await inflow.odp.inspect({ serviceUrl: 'https://compute.example' });

    expect(calls[0]?.url).toBe('https://compute.example/.well-known/odp');
    expect(inspection.document.name).toBe('Compute');
    expect(inspection.capabilities.payments).toEqual(serviceDocument.protocols.payments);
    const service = inflow.odp.service({ serviceUrl: 'https://compute.example' });
    const offerings = [];
    for await (const offering of service.listOfferings().items) offerings.push(offering);
    expect(offerings[0]?.name).toBe('GPU');
  });

  it('keeps public inspection separate and requires an access partition to cache catalog responses', async () => {
    const publicCalls: Request[] = [];
    const publicFetch: typeof globalThis.fetch = (input, init) => {
      const request = new Request(input, init);
      publicCalls.push(request);
      return Promise.resolve(
        new Response(JSON.stringify(serviceDocument), {
          headers: { 'content-type': 'application/odp+json' },
        }),
      );
    };
    const authenticatedCalls: Request[] = [];
    const authenticatedFetch: typeof globalThis.fetch = (input, init) => {
      const request = new Request(input, init);
      authenticatedCalls.push(request);
      const body =
        new URL(request.url).pathname === '/.well-known/odp'
          ? serviceDocument
          : { id: 'gpu', name: 'GPU', odp_version: '1.0' };
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          headers: { 'content-type': 'application/odp+json' },
        }),
      );
    };
    const inflow = new Inflow({ fetch: publicFetch });
    const partitioned = inflow.odp.withServiceTransport({
      cachePartition: 'principal:one',
      transport: authenticatedFetch,
    });

    await partitioned.inspect({ serviceUrl: 'https://compute.example' });
    const partitionedClient = partitioned.service({ serviceUrl: 'https://compute.example' });
    await partitionedClient.getOffering('gpu', { representation: 'full' });
    await partitionedClient.getOffering('gpu', { representation: 'full' });

    expect(publicCalls).toHaveLength(2);
    expect(authenticatedCalls.map(({ url }) => new URL(url).pathname)).toEqual(['/odp/offerings/gpu']);

    authenticatedCalls.length = 0;
    const unpartitionedClient = inflow.odp
      .withServiceTransport({ transport: authenticatedFetch })
      .service({ serviceUrl: 'https://compute.example' });
    await unpartitionedClient.getOffering('gpu', { representation: 'full' });
    await unpartitionedClient.getOffering('gpu', { representation: 'full' });
    expect(publicCalls).toHaveLength(3);
    expect(authenticatedCalls.map(({ url }) => new URL(url).pathname)).toEqual([
      '/odp/offerings/gpu',
      '/odp/offerings/gpu',
    ]);
  });

  it('allows inspection and service operations to use distinct configured transports', async () => {
    const inspectionFetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(
        new Response(JSON.stringify(serviceDocument), {
          headers: { 'content-type': 'application/odp+json' },
        }),
      ),
    );
    const serviceFetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(
        new Response(JSON.stringify({ id: 'gpu', name: 'GPU', odp_version: '1.0' }), {
          headers: { 'content-type': 'application/odp+json' },
        }),
      ),
    );
    const resource = new Inflow({ fetch: vi.fn<typeof globalThis.fetch>() }).odp.withServiceTransport({
      inspectionTransport: inspectionFetch,
      transport: serviceFetch,
    });

    await resource.inspect({ serviceUrl: 'https://compute.example' });
    await resource.service({ serviceUrl: 'https://compute.example' }).getOffering('gpu', { representation: 'full' });

    expect(inspectionFetch).toHaveBeenCalledTimes(2);
    expect(serviceFetch).toHaveBeenCalledOnce();
  });

  it('signs actual ODP inspection and catalog requests as browsing attempts', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>((input, init) => {
      const request = new Request(input, init);
      const body =
        new URL(request.url).pathname === '/.well-known/odp'
          ? serviceDocument
          : { odp_version: '1.0', items: [{ id: 'gpu', name: 'GPU' }] };
      return Promise.resolve(
        new Response(JSON.stringify(body), { headers: { 'content-type': 'application/odp+json' } }),
      );
    });
    const sign = vi.fn<ITapResource['sign']>((request) =>
      Promise.resolve({
        created: 1,
        expires: 301,
        keyid: 'key',
        nonce: request.targetUrl,
        signature: `sig2=:${request.targetUrl}:`,
        signatureInput: 'sig2=("@method")',
      }),
    );
    const tapFetch = createTapFetch({
      capabilities: enabledTapCapabilities(),
      fetch,
      operation: 'odp.browse',
      tap: { canSign: () => true, finalize: vi.fn<ITapResource['finalize']>(), sign },
    });
    const odp = new Inflow({ fetch }).odp.withServiceTransport({
      inspectionTransport: tapFetch,
      transport: tapFetch,
    });

    const offerings = [];
    for await (const offering of odp.service({ serviceUrl: 'https://compute.example' }).listOfferings().items) {
      offerings.push(offering);
    }

    const transmitted = fetch.mock.calls.map(([input, init]) => new Request(input, init));
    expect(offerings).toHaveLength(1);
    expect(sign.mock.calls.map(([request]) => request)).toEqual(
      transmitted.map((request) => ({
        method: 'GET',
        operation: 'odp.browse',
        targetUrl: request.url,
      })),
    );
    expect(transmitted.map(({ url }) => new URL(url).pathname)).toEqual(['/.well-known/odp', '/odp/offerings']);
    expect(transmitted.every(({ headers }) => headers.has('Signature'))).toBe(true);
  });

  it('lets ODP enforce redirects and signs each accepted request attempt independently', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { headers: { Location: '/odp-document' }, status: 307 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify(serviceDocument), { headers: { 'content-type': 'application/odp+json' } }),
      );
    const sign = vi.fn<ITapResource['sign']>(() =>
      Promise.resolve({
        created: 1,
        expires: 301,
        keyid: 'key',
        nonce: 'nonce',
        signature: 'sig2=:value:',
        signatureInput: 'sig2=("@method")',
      }),
    );
    const tapFetch = createTapFetch({
      capabilities: enabledTapCapabilities(),
      fetch,
      operation: 'odp.browse',
      tap: { canSign: () => true, finalize: vi.fn<ITapResource['finalize']>(), sign },
    });
    const odp = new Inflow({ fetch }).odp.withServiceTransport({ inspectionTransport: tapFetch, transport: tapFetch });

    await odp.inspect({ serviceUrl: 'https://compute.example' });

    expect(sign.mock.calls.map(([request]) => request.targetUrl)).toEqual([
      'https://compute.example/.well-known/odp',
      'https://compute.example/odp-document',
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

function enabledTapCapabilities(): ICliCapabilitiesResource {
  return {
    get: vi.fn(() => Promise.resolve({ features: ['visa_tap'], minimumSupportedVersion: '0.12.1' })),
    has: vi.fn(() => Promise.resolve(true)),
  };
}
