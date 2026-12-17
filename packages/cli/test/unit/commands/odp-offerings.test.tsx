import { Inflow } from '@inflowpayai/inflow-core';
import type {
  DirectoryService,
  ServiceOfferingResult,
  OfferingDetails,
  OfferingPage,
  SearchCapabilityCatalog,
  ServiceInspection,
  TerseOffering,
} from '@inflowpayai/inflow-core';
import { render } from 'ink-testing-library';
import { describe, expect, it, vi } from 'vitest';
import {
  capabilitiesOutput,
  discoveryOutput,
  offeringOutput,
  offeringPageOutput,
} from '../../../src/commands/odp/schema.js';
import {
  DiscoveryView,
  OfferingCapabilitiesView,
  OfferingView,
  OfferingsView,
  __testing,
  createOfferingsCli,
} from '../../../src/commands/odp/offerings.js';
import { OdpCommandError } from '../../../src/commands/odp/command.js';
import { pricePreviewDetails } from '../../../src/commands/odp/presentation.js';
import * as renderer from '../../../src/utils/render-ink-until-exit.js';

const offering: TerseOffering = { description: 'On-demand accelerator capacity.', id: 'gpu-a100', name: 'A100 GPU' };
const priceCases: Array<[NonNullable<TerseOffering['price']>, string]> = [
  [{ amount: '1', currency: 'USDC', type: 'fixed' }, 'fixed - one advertised price'],
  [{ type: 'free' }, 'free - no price is required'],
  [{ amount: '1', currency: 'USDC', type: 'metered', unit: 'hour' }, 'metered - a price per advertised unit'],
  [{ type: 'quote' }, 'quote - the price is determined by a later action'],
  [{ currency: 'USDC', maximum: '2', minimum: '1', type: 'range' }, 'range - an advertised minimum-to-maximum price'],
  [{ amount: '1', currency: 'USDC', type: 'starting_at' }, 'starting_at - the lowest advertised starting price'],
];
const directoryService: DirectoryService = {
  description: 'Compute catalog',
  indexed_at: '2026-08-03T00:00:00Z',
  language: 'en',
  localizations: ['en'],
  name: 'Compute',
  operations: [{ authentication: 'not-required', name: 'search-offerings' }],
  service_origin: 'https://compute.example',
};
const listCollectionOfferingsOperation = {
  authentication: 'not-required',
  name: 'list-collection-offerings',
} as const;
const operations = [
  { authentication: 'not-required', name: 'get-offering' },
  listCollectionOfferingsOperation,
  { authentication: 'not-required', name: 'get-collection' },
  { authentication: 'not-required', name: 'list-offerings' },
  { authentication: 'not-required', name: 'search-offerings' },
] satisfies ServiceInspection['capabilities']['operations'];
const inspection: ServiceInspection = {
  capabilities: { enrollment: [], operations, payments: [], trust: [] },
  document: {
    description: 'Compute catalog',
    http: { endpoint_base: '/odp' },
    language: 'en',
    localizations: ['en'],
    name: 'Compute',
    odp_version: '1.0',
    operations,
    protocols: {},
  },
  finalUrl: new URL('https://compute.example/.well-known/odp'),
  freshness: 'fetched',
  requestedUrl: new URL('https://compute.example/.well-known/odp'),
  serviceOrigin: 'https://compute.example',
};
const searchCapabilities = {
  filters: new Map([
    [
      'memory',
      {
        description: 'GPU memory',
        id: 'memory',
        operators: ['eq', 'gte'],
        refinable: true,
        title: 'Memory',
        type: 'number',
      },
    ],
  ]),
  issues: [],
  sorts: new Map([
    ['price-lowest', { description: 'Lowest price', filters: [], id: 'price-lowest', keys: [], title: 'Lowest price' }],
  ]),
} satisfies SearchCapabilityCatalog;

function sequence(page: OfferingPage<TerseOffering>) {
  return {
    pages: {
      async *[Symbol.asyncIterator]() {
        await Promise.resolve();
        yield page;
      },
    },
  };
}

function offeringResource() {
  const page = sequence({ items: [offering], odp_version: '1.0' });
  const service = {
    continueListOfferings: vi.fn(() => page),
    continueSearchOfferings: vi.fn(() => page),
    getOffering: vi.fn(() => Promise.resolve({ ...offering, odp_version: '1.0' } satisfies OfferingDetails)),
    getOfferingSearchCapabilities: vi.fn(() => Promise.resolve(searchCapabilities)),
    inspect: vi.fn(() => Promise.resolve(inspection)),
    listCollectionOfferings: vi.fn(() => page),
    listOfferings: vi.fn(() => page),
    searchOfferings: vi.fn(() => page),
  };
  return {
    resource: {
      searchOfferingsByService: vi.fn(() =>
        events([{ items: [offering], refinements: [], service: directoryService, type: 'result' }]),
      ),
      service: vi.fn(() => service),
    },
    service,
  };
}

function events(values: ServiceOfferingResult[]): AsyncIterable<ServiceOfferingResult> {
  return {
    async *[Symbol.asyncIterator]() {
      await Promise.resolve();
      yield* values;
    },
  };
}

function failingSequence() {
  return {
    pages: {
      async *[Symbol.asyncIterator]() {
        await Promise.resolve();
        throw new TypeError('private Offering failure');
      },
    },
  };
}

function failingEvents(): AsyncIterable<ServiceOfferingResult> {
  return {
    async *[Symbol.asyncIterator]() {
      await Promise.resolve();
      throw new TypeError('private Offering failure');
    },
  };
}

const emptyPageInput = {
  collectionId: undefined,
  filters: [],
  includeDescendants: undefined,
  language: undefined,
  limit: undefined,
  next: undefined,
  query: undefined,
  refinements: [],
  service: 'https://compute.example',
  sort: undefined,
};

describe('ODP Offering commands', () => {
  it.each(['list', 'search'])('preserves the continuation returned by the %s command', async (command) => {
    const { resource, service } = offeringResource();
    const page = sequence({ items: [offering], odp_version: '1.0', next: 'opaque-next-page' });
    service.listOfferings.mockReturnValue(page);
    service.searchOfferings.mockReturnValue(page);
    const output: string[] = [];
    await createOfferingsCli(resource).serve(
      [command, 'https://compute.example', ...(command === 'search' ? ['gpu'] : []), '--format', 'json'],
      {
        exit: vi.fn(),
        stdout: (chunk) => output.push(chunk),
      },
    );
    expect(output.join('')).toContain('opaque-next-page');
  });

  it('renders filters that have no physical unit', () => {
    const view = render(
      <OfferingCapabilitiesView
        result={{
          filters: [...searchCapabilities.filters.values()],
          sorts: [],
          issues: [],
          service_origin: 'https://compute.example',
        }}
      />,
    );
    try {
      expect(view.lastFrame()).toContain('Memory');
      expect(view.lastFrame()).toContain('Yes');
      expect(view.lastFrame()).toContain('None');
    } finally {
      view.unmount();
    }
  });
  it('searches by structured filters without inventing a text query and preserves the page limit', async () => {
    const { resource, service } = offeringResource();
    await __testing.runOfferingSearch(resource, {
      ...emptyPageInput,
      limit: 7,
      filters: [{ id: 'memory', operator: 'gte', value: 16 }],
    });
    expect(service.getOfferingSearchCapabilities).not.toHaveBeenCalled();
    expect(service.searchOfferings).toHaveBeenCalledWith({
      filters: [{ id: 'memory', operator: 'gte', value: 16 }],
      limit: 7,
      maxPages: 1,
      representation: 'terse',
    });
  });

  it('renders empty discovery and Offerings without descriptions without inventing values', () => {
    const empty = render(<DiscoveryView refinements={[]} issues={[]} items={[]} />);
    const minimal = render(
      <OfferingsView command="list" service="https://compute.example" offerings={[{ id: 'one', name: 'One' }]} />,
    );
    try {
      expect(empty.lastFrame()).toContain('No Offerings found.');
      expect(minimal.lastFrame()).toContain('One');
      expect(minimal.lastFrame()).not.toContain('undefined');
    } finally {
      empty.unmount();
      minimal.unmount();
    }
  });

  it.each(['list', 'get', 'search'])('renders Offering %s in a human terminal', async (command) => {
    const descriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    const rendered = vi.spyOn(renderer, 'renderInkUntilExit').mockResolvedValue(undefined);
    const { resource, service } = offeringResource();
    const args = [command, 'https://compute.example'];
    if (command !== 'list') args.push('gpu-a100');
    if (command === 'search') {
      args.push('--refinement', 'memory');
      service.searchOfferings.mockReturnValue(
        sequence({
          odp_version: '1.0',
          items: [offering],
          refinements: [{ filter_id: 'memory', values: [{ value: 80, count: 2 }] }],
        }),
      );
    }
    try {
      await createOfferingsCli(resource).serve(args, { exit: vi.fn(), stdout: vi.fn() });
      expect(rendered).toHaveBeenCalledOnce();
      const element = rendered.mock.calls[0]?.[0];
      if (element === undefined) throw new Error('Missing Offering view');
      const view = render(element);
      expect(view.lastFrame()).toContain('A100 GPU');
      if (command === 'search') expect(view.lastFrame()).toContain('80: 2');
      view.unmount();
    } finally {
      rendered.mockRestore();
      if (descriptor === undefined) Reflect.deleteProperty(process.stdout, 'isTTY');
      else Object.defineProperty(process.stdout, 'isTTY', descriptor);
    }
  });

  it.each([{ collectionId: 'compute' }, { limit: 10 }])(
    'rejects list continuation conflicts before creating a client: %j',
    async (conflict) => {
      const { resource } = offeringResource();
      await expect(
        __testing.runOfferingList(resource, {
          ...emptyPageInput,
          next: '/odp/offerings?cursor=opaque',
          ...conflict,
        }),
      ).rejects.toMatchObject({ detail: { code: 'ODP_OFFERING_NEXT_CONFLICT', exitCode: 2 } });
      expect(resource.service).not.toHaveBeenCalled();
    },
  );

  it.each([
    { collectionId: 'compute' },
    { filters: [{ id: 'memory', operator: 'gte', value: 80 }] },
    { includeDescendants: false },
    { limit: 10 },
    { query: 'gpu' },
    { refinements: ['memory'] },
    { sort: 'price-lowest' },
  ])('rejects search continuation conflicts before creating a client: %j', async (conflict) => {
    const { resource } = offeringResource();
    await expect(
      __testing.runOfferingSearch(resource, {
        ...emptyPageInput,
        next: '/odp/offerings/search?cursor=opaque',
        ...conflict,
      }),
    ).rejects.toMatchObject({ detail: { code: 'ODP_OFFERING_NEXT_CONFLICT', exitCode: 2 } });
    expect(resource.service).not.toHaveBeenCalled();
  });

  it('continues a list without inspecting or restarting the catalog', async () => {
    const { resource, service } = offeringResource();
    const next = '/odp/offerings?cursor=a%2Fb%3D';
    const result = await __testing.runOfferingList(resource, { ...emptyPageInput, next });
    expect(result.items).toEqual([offering]);
    expect(service.continueListOfferings).toHaveBeenCalledWith(next, { maxPages: 1, representation: 'terse' });
    expect(service.inspect).not.toHaveBeenCalled();
    expect(service.listOfferings).not.toHaveBeenCalled();
  });

  it('stops after the first page and closes the iterator', async () => {
    const { resource, service } = offeringResource();
    const closed = vi.fn();
    const secondPage = vi.fn();
    service.listOfferings.mockReturnValue({
      pages: {
        async *[Symbol.asyncIterator]() {
          await Promise.resolve();
          try {
            yield { items: [offering], odp_version: '1.0', next: '/odp/offerings?cursor=next' };
            secondPage();
            yield { items: [], odp_version: '1.0' };
          } finally {
            closed();
          }
        },
      },
    });
    await expect(__testing.runOfferingList(resource, emptyPageInput)).resolves.toMatchObject({
      items: [offering],
      next: '/odp/offerings?cursor=next',
    });
    expect(closed).toHaveBeenCalledOnce();
    expect(secondPage).not.toHaveBeenCalled();
  });

  it.each(['null', '[]', '42', 'true', '"memory"'])('rejects non-object filters: %s', (value) => {
    expect(() => __testing.parseFilters([value])).toThrow(OdpCommandError);
  });

  it('preserves structured filters without changing their values', () => {
    const filter = { id: 'memory', operator: 'gte', value: 80 };
    expect(__testing.parseFilters([JSON.stringify(filter)])).toEqual([filter]);
  });

  it.each([
    [{}, 'list-offerings'],
    [{ query: 'gpu' }, 'search-offerings'],
    [{ filters: [{ id: 'memory', operator: 'gte', value: 80 }] }, 'search-offerings'],
    [{ includeDescendants: false }, 'search-offerings'],
    [{ refinements: ['memory'] }, 'search-offerings'],
    [{ sort: 'price-lowest' }, 'search-offerings'],
  ] as const)('selects directory capabilities for discovery inputs %j', async (overrides, operation) => {
    const { resource } = offeringResource();
    await __testing.runOfferingDiscovery(resource, {
      collectionId: undefined,
      concurrency: undefined,
      includeDescendants: undefined,
      keywords: [],
      maxOfferingsPerService: undefined,
      maxServices: undefined,
      withAep: false,
      operations: [],
      payments: [],
      query: undefined,
      serviceQuery: undefined,
      sort: undefined,
      ...overrides,
      filters: 'filters' in overrides ? [...overrides.filters] : [],
      refinements: 'refinements' in overrides ? [...overrides.refinements] : [],
    });
    expect(resource.searchOfferingsByService).toHaveBeenCalledWith({
      offerings: {
        ...('query' in overrides ? { query: overrides.query } : {}),
        ...('filters' in overrides ? { filters: overrides.filters } : {}),
        ...('includeDescendants' in overrides ? { include_descendants: false } : {}),
        ...('refinements' in overrides ? { refinements: overrides.refinements } : {}),
        ...('sort' in overrides ? { sort: overrides.sort } : {}),
      },
      services: { filters: { operations: [{ name: operation }] } },
    });
  });

  it.each(priceCases)('describes the %s Price Preview type', (price, description) => {
    expect(pricePreviewDetails(price).map((row) => row.value)).toContain(description);
  });

  it('omits a Price Preview when none is advertised', () => {
    expect(pricePreviewDetails(undefined)).toEqual([]);
  });

  it('returns an empty page when a client sequence has no pages', async () => {
    const { resource, service } = offeringResource();
    service.listOfferings.mockReturnValue({
      pages: {
        async *[Symbol.asyncIterator]() {
          await Promise.resolve();
          yield* [];
        },
      },
    });
    await expect(__testing.runOfferingList(resource, emptyPageInput)).resolves.toEqual({
      items: [],
      odp_version: '1.0',
      service_origin: 'https://compute.example',
    });
  });

  it('renders optional metadata, OpenAPI actions, and unresolved action issues', () => {
    const output = render(
      <OfferingView
        serviceOrigin="https://compute.example"
        offering={{
          id: 'gpu',
          name: 'GPU',
          odp_version: '1.0',
          web_url: '/gpu',
          language: 'en',
          localizations: ['en', 'ja'],
          collection_ids: ['compute'],
          schema: { url: '/schemas/gpu' },
          actions: [
            {
              id: 'quote',
              rel: 'quote',
              authentication: 'optional',
              target: { kind: 'openapi', url: '/openapi.json', operation_id: 'quoteGpu' },
            },
            {
              id: 'details',
              rel: 'invoke',
              authentication: 'not-required',
              target: { kind: 'http', method: 'GET', url: '/gpu/details' },
            },
          ],
          issues: [
            { scope: 'attribute_schema', message: 'Schema unavailable' },
            { scope: 'action', action_id: 'quote', message: 'Operation unavailable' },
          ],
        }}
      />,
    ).lastFrame();
    expect(output).toContain('https://compute.example/gpu');
    expect(output).toContain('https://compute.example/schemas/gpu');
    expect(output).toContain('Localizations');
    expect(output).toContain('ja');
    expect(output).toContain('Optional');
    expect(output).toContain('Not required');
    expect(output).toContain('OpenAPI');
    expect(output).toContain('https://compute.example/openapi.json#operationId=quoteGpu');
    expect(output).toContain('Schema unavailable');
    expect(output).toContain('Operation unavailable');
    expect(output).not.toContain('Price Preview');
    expect(output).not.toContain('Attributes');
  });

  it('lists one terse Offering page for a Collection', async () => {
    const { resource, service } = offeringResource();
    const result = await __testing.runOfferingList(resource, {
      ...emptyPageInput,
      collectionId: 'compute',
      language: 'en',
      limit: 25,
    });

    expect(result).toEqual({ items: [offering], odp_version: '1.0', service_origin: 'https://compute.example' });
    expect(resource.service).toHaveBeenCalledWith({ acceptLanguage: 'en', serviceUrl: 'https://compute.example' });
    expect(service.listCollectionOfferings).toHaveBeenCalledWith('compute', {
      limit: 25,
      maxPages: 1,
      representation: 'terse',
    });
  });

  it('searches Offerings with structured filters', async () => {
    const { resource, service } = offeringResource();
    await __testing.runOfferingSearch(resource, {
      ...emptyPageInput,
      collectionId: 'compute',
      filters: [{ id: 'memory', operator: 'gte', value: 80 }],
      includeDescendants: true,
      query: 'gpu',
      refinements: ['memory'],
      sort: 'price-lowest',
    });

    expect(service.getOfferingSearchCapabilities).not.toHaveBeenCalled();
    expect(service.searchOfferings).toHaveBeenCalledWith({
      collection_id: 'compute',
      filters: [{ id: 'memory', operator: 'gte', value: 80 }],
      include_descendants: true,
      maxPages: 1,
      query: 'gpu',
      refinements: ['memory'],
      representation: 'terse',
      sort: 'price-lowest',
    });
  });

  it('rejects Offering search without a query or filter before contacting the Service', async () => {
    const { resource, service } = offeringResource();

    await expect(__testing.runOfferingSearch(resource, emptyPageInput)).rejects.toMatchObject({
      detail: {
        code: 'ODP_OFFERING_SEARCH_INPUT_REQUIRED',
        message: 'A query or --filter is required. Use `offerings list` for an unconstrained request.',
      },
    });
    expect(resource.service).not.toHaveBeenCalled();
    expect(service.searchOfferings).not.toHaveBeenCalled();
  });

  it('resolves effective Offering search capabilities into JSON-friendly arrays', async () => {
    const { resource } = offeringResource();

    await expect(
      __testing.runOfferingCapabilities(resource, 'https://compute.example', 'compute', 'en'),
    ).resolves.toEqual({
      filters: [
        {
          description: 'GPU memory',
          id: 'memory',
          operators: ['eq', 'gte'],
          refinable: true,
          title: 'Memory',
          type: 'number',
        },
      ],
      issues: [],
      service_origin: 'https://compute.example',
      sorts: [{ description: 'Lowest price', filters: [], id: 'price-lowest', keys: [], title: 'Lowest price' }],
    });
  });

  it('directs unsupported Offering search to the advertised scoped list operation', async () => {
    const { resource, service } = offeringResource();
    service.inspect.mockResolvedValue({
      ...inspection,
      capabilities: { ...inspection.capabilities, operations: [listCollectionOfferingsOperation] },
    });

    try {
      await __testing.runOfferingSearch(resource, {
        ...emptyPageInput,
        collectionId: 'compute',
        query: 'gpu',
      });
      throw new Error('Expected Offering search to reject an unadvertised operation.');
    } catch (error) {
      expect(error).toBeInstanceOf(OdpCommandError);
      if (error instanceof OdpCommandError) {
        expect(error.detail.code).toBe('ODP_OPERATION_NOT_SUPPORTED');
        expect(error.detail.message).toContain('inflow odp offerings list <service> --collection-id <collection-id>');
        expect(error.detail.retryable).toBe(false);
      }
    }
    expect(service.searchOfferings).not.toHaveBeenCalled();
  });

  it('delegates opaque Offering continuations to the client', async () => {
    const { resource, service } = offeringResource();
    await __testing.runOfferingSearch(resource, {
      ...emptyPageInput,
      next: '/odp/offerings/search?cursor=opaque',
    });
    expect(service.continueSearchOfferings).toHaveBeenCalledWith('/odp/offerings/search?cursor=opaque', {
      maxPages: 1,
      representation: 'terse',
    });
  });

  it('gets enriched full Offering details', async () => {
    const { resource, service } = offeringResource();
    await expect(__testing.runOfferingGet(resource, 'https://compute.example', 'gpu-a100', undefined)).resolves.toEqual(
      {
        offering: { ...offering, odp_version: '1.0' },
        service_origin: 'https://compute.example',
      },
    );
    expect(service.getOffering).toHaveBeenCalledWith('gpu-a100', { representation: 'full' });
  });

  it('preserves discovery constraints and reports unclassified failures safely', async () => {
    const service = directoryService;
    const searchOfferingsByService = vi.fn(() =>
      events([
        { items: [offering], refinements: [], service, type: 'result' },
        { issue: { cause: new Error('offline'), message: 'offline' }, service, type: 'issue' },
      ]),
    );
    const resource = { searchOfferingsByService, service: vi.fn() };

    const result = await __testing.runOfferingDiscovery(resource, {
      collectionId: undefined,
      concurrency: 4,
      filters: [],
      includeDescendants: undefined,
      keywords: ['gpu'],
      maxOfferingsPerService: 5,
      maxServices: 10,
      trust: 'tap',
      withAep: true,
      operations: ['search-offerings'],
      payments: ['mpp:inflow', 'mpp:tempo'],
      query: 'a100',
      refinements: [],
      serviceQuery: 'compute',
      sort: undefined,
    });

    expect(result).toEqual({
      items: [{ offering, service }],
      refinements: [],
      issues: [
        {
          service_origin: service.service_origin,
          code: 'ODP_DISCOVERY_FAILED',
          message: 'Discovery failed. Inspect this Service directly.',
          retryable: false,
        },
      ],
    });
    expect(searchOfferingsByService).toHaveBeenCalledWith({
      concurrency: 4,
      maxOfferingsPerService: 5,
      maxServices: 10,
      offerings: { query: 'a100' },
      services: {
        filters: {
          trust: [{ name: 'tap' }],
          enrollment: [{ name: 'aep' }],
          keywords: ['gpu'],
          operations: [{ name: 'search-offerings' }],
          payments: [{ name: 'mpp', options: ['inflow', 'tempo'] }],
        },
        query: 'compute',
      },
    });
  });

  it('rejects malformed filter JSON before calling a Service', () => {
    try {
      __testing.parseFilters(['not-json']);
      throw new Error('Expected filter parsing to fail.');
    } catch (error) {
      expect(error).toBeInstanceOf(OdpCommandError);
      if (error instanceof OdpCommandError) expect(error.detail.code).toBe('ODP_FILTER_JSON_INVALID');
    }
  });

  it('derives the directory operation for aggregate Offering discovery', async () => {
    const { resource } = offeringResource();

    await __testing.runOfferingDiscovery(resource, {
      collectionId: 'compute',
      concurrency: undefined,
      withAep: false,
      filters: [],
      includeDescendants: undefined,
      keywords: [],
      maxOfferingsPerService: undefined,
      maxServices: undefined,
      operations: [],
      payments: [],
      query: undefined,
      refinements: [],
      serviceQuery: undefined,
      sort: undefined,
    });

    expect(resource.searchOfferingsByService).toHaveBeenCalledWith({
      offerings: { collection_id: 'compute' },
      services: { filters: { operations: [{ name: 'list-collection-offerings' }] } },
    });
  });

  it('renders Offering lists and enriched details for interactive terminals', () => {
    const page = render(
      <OfferingsView
        command="list"
        next="/odp/offerings?cursor=next"
        offerings={[{ ...offering, price: { amount: '0.014', currency: 'USDC', type: 'fixed' } }]}
        service="https://compute.example/catalog"
      />,
    ).lastFrame();
    expect(page).toContain('A100 GPU');
    expect(page).toContain('0.014 USDC');
    expect(page).toContain('On-demand accelerator capacity.');
    expect(page).toMatch(/Name\s+Price\s+Description\s+ID/u);
    expect(page).toContain("inflow odp offerings list 'https://compute.example/catalog' --next");
    expect(
      render(<OfferingsView command="list" offerings={[]} service="https://compute.example" />).lastFrame(),
    ).toContain('No Offerings found');
    const details = render(
      <OfferingView
        offering={{
          ...offering,
          actions: [
            {
              authentication: 'required',
              id: 'purchase',
              rel: 'purchase',
              target: { kind: 'http', method: 'POST', url: 'https://compute.example/actions/purchase' },
            },
          ],
          attribute_schema: {
            $defs: { image: { format: 'uri-reference', title: 'Image', type: 'string' } },
            properties: { image: { $ref: '#/$defs/image' } },
            type: 'object',
          },
          attributes: { image: '/images/a100.png' },
          description: 'On-demand GPU',
          images: [
            {
              alt: 'A100 GPU front view',
              height: 800,
              src: '/images/a100-front.webp',
              type: 'image/webp',
              width: 1200,
            },
            { src: 'https://cdn.example/a100-back.webp' },
          ],
          odp_version: '1.0',
          price: { amount: '0.014', currency: 'USDC', type: 'fixed' },
        }}
        serviceOrigin="https://compute.example"
      />,
    ).lastFrame();
    expect(details).toContain('On-demand GPU');
    expect(details).toContain('https://compute.example/images/a100.png');
    expect(details).toContain('Images');
    expect(details).toContain('A100 GPU front view');
    expect(details).toContain('1200 x 800');
    expect(details).toContain('image/webp');
    expect(details).toContain('https://compute.example/images/a100-front.webp');
    expect(details).toContain('https://cdn.example/a100-back.webp');
    expect(details).toContain('Price Preview');
    expect(details).toContain('fixed - one advertised price');
    expect(details).toContain('Available Actions');
    expect(details).toContain('Action ID');
    expect(details).toContain('https://compute.example/actions/purchase');
    const discovery = render(
      <DiscoveryView refinements={[]} issues={[]} items={[{ offering, service: directoryService }]} />,
    ).lastFrame();
    expect(discovery).toContain('Compute');
    expect(discovery).toContain('https://compute.example');
  });

  it('renders Offering search filters, sorts, and capability issues', () => {
    const capabilities = render(
      <OfferingCapabilitiesView
        result={{
          filters: [
            {
              description: 'GPU memory',
              id: 'memory',
              operators: ['gte'],
              refinable: false,
              title: 'Memory',
              type: 'number',
              unit: { code: 'GiBy', system: 'ucum' },
            },
          ],
          issues: [{ kind: 'sorts', message: 'Collection sort document was unavailable.', scope: 'collection' }],
          service_origin: 'https://compute.example',
          sorts: [
            {
              description: 'Highest memory first',
              filters: [],
              id: 'memory-highest',
              keys: [{ direction: 'descending', filter_id: 'memory', missing: 'last' }],
              title: 'Highest memory',
            },
          ],
        }}
      />,
    ).lastFrame();

    expect(capabilities).toContain('Filters');
    expect(capabilities).toContain('GiBy');
    expect(capabilities).toContain('Refinable');
    expect(capabilities).toContain('No');
    expect(capabilities).toContain('Sorts');
    expect(capabilities).toContain('memory descending');
    expect(capabilities).toContain('Issues');
    expect(capabilities).toContain('Collection sort document was unavailable.');

    const empty = render(
      <OfferingCapabilitiesView
        result={{ filters: [], issues: [], service_origin: 'https://compute.example', sorts: [] }}
      />,
    ).lastFrame();
    expect(empty).toContain('No filters advertised.');
    expect(empty).toContain('No sorts advertised.');
  });

  it.each([
    ['capabilities', ['capabilities', 'https://compute.example', '--format', 'json'], 'memory'],
    ['list', ['list', 'https://compute.example', '--format', 'json'], 'gpu-a100'],
    ['search', ['search', 'https://compute.example', 'gpu', '--format', 'json'], 'gpu-a100'],
    ['get', ['get', 'https://compute.example', 'gpu-a100', '--format', 'json'], 'gpu-a100'],
    ['discover', ['discover', 'gpu', '--format', 'json'], 'gpu-a100'],
  ] as const)('dispatches the registered %s command in agent mode', async (_name, argv, expected) => {
    const { resource } = offeringResource();
    const output: string[] = [];

    await createOfferingsCli(resource).serve([...argv], {
      exit: vi.fn(),
      stdout(chunk) {
        output.push(chunk);
      },
    });

    expect(output.join('')).toContain(expected);
    const schema = {
      capabilities: capabilitiesOutput,
      discover: discoveryOutput,
      get: offeringOutput,
      list: offeringPageOutput,
      search: offeringPageOutput,
    }[_name];
    expect(schema.safeParse(JSON.parse(output.join(''))).error).toBeUndefined();
  });

  it.each([
    ['capabilities', ['capabilities', 'https://compute.example'], 'ODP_OFFERING_CAPABILITIES_FAILED'],
    ['list', ['list', 'https://compute.example'], 'ODP_OFFERING_LIST_FAILED'],
    ['search', ['search', 'https://compute.example', 'gpu'], 'ODP_OFFERING_SEARCH_FAILED'],
    ['get', ['get', 'https://compute.example', 'gpu-a100'], 'ODP_OFFERING_GET_FAILED'],
    ['discover', ['discover', 'gpu'], 'ODP_OFFERING_DISCOVERY_FAILED'],
  ] as const)('returns a stable %s failure', async (_name, argv, code) => {
    const output: string[] = [];
    const exit = vi.fn();
    const failure = failingSequence();
    const service = {
      continueListOfferings: vi.fn(() => failure),
      continueSearchOfferings: vi.fn(() => failure),
      getOffering: vi.fn(() => Promise.reject(new TypeError('private Offering failure'))),
      getOfferingSearchCapabilities: vi.fn(() => Promise.reject(new TypeError('private Offering failure'))),
      inspect: vi.fn(() => Promise.resolve(inspection)),
      listCollectionOfferings: vi.fn(() => failure),
      listOfferings: vi.fn(() => failure),
      searchOfferings: vi.fn(() => failure),
    };
    const resource = {
      searchOfferingsByService: vi.fn(() => failingEvents()),
      service: vi.fn(() => service),
    };

    await createOfferingsCli(resource).serve([...argv], {
      exit,
      stdout(chunk) {
        output.push(chunk);
      },
    });

    expect(exit).toHaveBeenCalledWith(1);
    expect(output.join('')).toContain(code);
    expect(output.join('')).not.toContain('private Offering failure');
  });
});

const booleanFilter = {
  id: 'x402',
  title: 'Payment',
  description: 'Supports x402',
  type: 'boolean',
  operators: ['eq'],
};
const counts = [
  {
    filter_id: 'readonly',
    values: [
      { value: true, count: 3, count_relation: 'lower_bound' },
      { value: false, count: 0 },
    ],
  },
] satisfies OfferingPage<TerseOffering>['refinements'];

function refinementFixture(
  collection: 'inline' | 'linked' | 'linked-sorts' | 'unavailable' = 'inline',
  capabilities = {
    filters: { inline: [booleanFilter, { ...booleanFilter, id: 'readonly', refinable: true }] },
  },
) {
  const headers = { 'content-type': 'application/odp+json' };
  const document = {
    ...inspection.document,
    operations:
      collection === 'unavailable'
        ? operations.filter(({ name }) => name !== 'get-collection')
        : [...operations, { name: 'list-collections', authentication: 'not-required' }],
    ...(capabilities.filters.inline.length ? { search_capabilities: capabilities } : {}),
  };
  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    if (path === '/odp/collections/compute') {
      const filters =
        collection === 'linked' ? { linked: { href: '/filters' } } : { inline: [{ ...booleanFilter, id: 'gpu' }] };
      const search_capabilities =
        collection === 'linked-sorts' ? { sorts: { linked: { href: '/sorts' } } } : { filters };
      return Response.json({ odp_version: '1.0', id: 'compute', name: 'Compute', search_capabilities }, { headers });
    }
    if (collection === 'linked' || path === '/sorts')
      return Response.json({ title: 'private provider failure' }, { status: 503, headers: { 'retry-after': '60' } });
    const page = { odp_version: '1.0', items: [] };
    if (!(await request.text()).includes('refinements')) return Response.json(page, { headers });
    const refinements =
      collection === 'unavailable' ? [{ filter_id: 'gpu', values: [{ value: true, count: 1 }] }] : counts;
    return Response.json({ ...page, refinements }, { headers });
  });
  const resource = new Inflow({ apiKey: 'fixture' }).odp.withServiceTransport({
    inspectionTransport: () => Promise.resolve(Response.json(document, { headers })),
    transport,
  });
  async function run(...args: string[]) {
    const exit = vi.fn();
    const output: string[] = [];
    await createOfferingsCli(resource).serve([...args, '--format', 'json'], {
      exit,
      stdout: (chunk) => output.push(chunk),
    });
    return { exit, output: output.join('') };
  }
  return { run, transport };
}

describe('direct Offering refinement counts', () => {
  const url = 'https://compute.example';
  it('reports effective support and keeps ordinary equality filters usable', async () => {
    const { run, transport } = refinementFixture();
    const { output } = await run('capabilities', url);
    expect(capabilitiesOutput.parse(JSON.parse(output)).filters).toMatchObject([
      { id: 'x402', refinable: false },
      { id: 'readonly', refinable: true },
    ]);
    const result = await run('search', url, '--filter', JSON.stringify({ id: 'x402', operator: 'eq', value: true }));
    expect(offeringPageOutput.parse(JSON.parse(result.output)).items).toEqual([]);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('identifies only unsupported IDs before submitting a mixed search', async () => {
    const { run, transport } = refinementFixture();
    const { output, exit } = await run(
      'search',
      url,
      'gpu',
      '--refinement',
      'readonly',
      '--refinement',
      'x402',
      '--refinement',
      'unknown',
    );
    expect(output).toContain('ODP_REFINEMENT_UNSUPPORTED');
    expect(output).toContain('x402');
    expect(output).toContain('unknown');
    expect(output).not.toContain('readonly');
    expect(output).toContain('--filter');
    expect(exit).toHaveBeenCalledWith(2);
    expect(transport).not.toHaveBeenCalled();
  });

  it('shows exact and lower-bound counts even on an empty page', async () => {
    const { run } = refinementFixture();
    const { output } = await run('search', url, 'gpu', '--refinement', 'readonly');
    const page = offeringPageOutput.parse(JSON.parse(output));
    expect(page.refinements).toEqual(counts);
    const view = render(
      <OfferingsView command="search" service={url} offerings={[]} refinements={counts} />,
    ).lastFrame();
    expect(view).toContain('readonly');
    expect(view).toContain('true: at least 3');
    expect(view).toContain('false: 0');
  });

  it('rejects a non-refinable Collection filter before search', async () => {
    const { run, transport } = refinementFixture();
    const { output, exit } = await run('search', url, 'compute', '--collection-id', 'compute', '--refinement', 'gpu');
    expect(output).toContain('ODP_REFINEMENT_UNSUPPORTED');
    expect(output).toContain('gpu');
    expect(exit).toHaveBeenCalledWith(2);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('keeps transport errors separate from invalid input', async () => {
    const { run, transport } = refinementFixture();
    transport.mockRejectedValue(new TypeError('private transport failure'));
    const { output, exit } = await run('search', url, 'gpu', '--refinement', 'readonly');
    expect(output).toContain('ODP_OFFERING_SEARCH_FAILED');
    expect(output).not.toContain('private transport failure');
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('rejects a known Service filter even when a linked Collection source fails', async () => {
    const { run, transport } = refinementFixture('linked');
    const { output, exit } = await run('search', url, 'gpu', '--collection-id', 'compute', '--refinement', 'x402');
    expect(output).toContain('ODP_REFINEMENT_UNSUPPORTED');
    expect(output).toContain('x402');
    expect(output).toContain('--refinement');
    expect(output).toContain('--filter');
    expect(exit).toHaveBeenCalledWith(2);
    expect(transport.mock.calls.map(([input, init]) => new Request(input, init).method)).toEqual(['GET', 'GET']);
  });

  it('forwards a scoped search without get-collection and omits unresolved counts', async () => {
    const { run, transport } = refinementFixture('unavailable');
    const { output } = await run('search', url, 'gpu', '--collection-id', 'compute', '--refinement', 'gpu');
    expect(offeringPageOutput.parse(JSON.parse(output)).refinements).toBeUndefined();
    expect(output).not.toMatch(/unresolved_filter|refinementDetails/);
    expect(transport).toHaveBeenCalledTimes(1);
    const request = transport.mock.calls[0];
    if (!request) throw new Error('Missing search request');
    expect(await new Request(...request).json()).toMatchObject({ collection_id: 'compute', refinements: ['gpu'] });
  });

  it('preserves typed size issues for linked definitions without failing the catalog', async () => {
    const { run, transport } = refinementFixture('linked');
    const fetchDocument = transport.getMockImplementation();
    if (!fetchDocument) throw new Error('Missing catalog transport');
    transport.mockImplementation((input, init) =>
      new URL(new Request(input, init).url).pathname === '/filters'
        ? Promise.resolve(new Response(new Uint8Array(524289), { headers: { 'content-type': 'application/odp+json' } }))
        : fetchDocument(input, init),
    );
    const { output } = await run('capabilities', url, '--collection-id', 'compute');
    expect(capabilitiesOutput.parse(JSON.parse(output)).issues).toMatchObject([
      { scope: 'collection', kind: 'filters', code: 'response_too_large' },
    ]);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])('keeps supporting schema errors scoped and safe (oversized %s)', async (oversized) => {
    const headers = { 'content-type': 'application/odp+json' };
    const supportingTransport = vi.fn(() =>
      Promise.resolve(
        new Response(oversized ? new Uint8Array(1048577) : 'private malformed body', {
          headers: { 'content-type': 'application/schema+json' },
        }),
      ),
    );
    const client = new Inflow({ apiKey: 'fixture' }).odp.service({
      serviceUrl: url,
      inspectionTransport: () => Promise.resolve(Response.json(inspection.document, { headers })),
      transport: () =>
        Promise.resolve(
          Response.json({ odp_version: '1.0', id: 'gpu', name: 'GPU', schema: { url: '/schemas/gpu' } }, { headers }),
        ),
      supportingTransport,
    });
    const result = await __testing.runOfferingGet(
      { service: () => client, searchOfferingsByService: vi.fn() },
      url,
      'gpu',
    );
    const issues = offeringOutput.parse(result).offering.issues;
    expect(issues).toMatchObject([{ scope: 'attribute_schema', ...(oversized ? { code: 'response_too_large' } : {}) }]);
    expect(JSON.stringify(result)).not.toContain('private');
    expect(supportingTransport).toHaveBeenCalledTimes(1);
  });

  it('reports scoped definition failures without disclosing the provider message', async () => {
    const { run, transport } = refinementFixture('linked');
    const { output } = await run('capabilities', url, '--collection-id', 'compute');
    expect(output).not.toContain('private provider failure');
    expect(capabilitiesOutput.parse(JSON.parse(output)).issues).toEqual([
      {
        scope: 'collection',
        kind: 'filters',
        message: 'Could not resolve these definitions. Check the advertised source.',
      },
    ]);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('preserves a search failure after a linked filter read fails', async () => {
    const { run, transport } = refinementFixture('linked');
    const { output, exit } = await run('search', url, 'gpu', '--collection-id', 'compute', '--refinement', 'gpu');
    expect(output).toContain('ODP_SERVICE_HTTP_ERROR');
    expect(output).not.toContain('private provider failure');
    expect(exit).toHaveBeenCalledWith(1);
    expect(
      transport.mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : input).pathname),
    ).toEqual(['/odp/collections/compute', '/filters', '/odp/offerings/search']);
  });
});

describe('direct Offering search constraints', () => {
  const url = 'https://compute.example';
  const capabilities = {
    filters: {
      inline: ['number', 'integer', 'decimal', 'boolean', 'string', 'date', 'date-time'].map((type) => ({
        ...booleanFilter,
        id: type,
        type,
        operators: ['eq', 'in', 'exists'],
      })),
    },
    sorts: {
      inline: [
        {
          id: 'first',
          title: 'First',
          description: 'First',
          keys: [{ filter_id: 'number', direction: 'ascending', missing: 'last' }],
        },
      ],
    },
  };
  it.each([
    ['missing', 'eq', 1, 'ODP_FILTER_UNSUPPORTED'],
    ['number', 'gte', 1, 'ODP_FILTER_OPERATOR_UNSUPPORTED'],
    ['number', 'eq', '1', 'ODP_FILTER_VALUE_INVALID'],
    ['integer', 'eq', 1.5, 'ODP_FILTER_VALUE_INVALID'],
    ['decimal', 'in', ['1.0', '1.00'], 'ODP_FILTER_VALUE_INVALID'],
    ['date-time', 'in', ['2026-01-01T00:00:00Z', '2026-01-01T01:00:00+01:00'], 'ODP_FILTER_VALUE_INVALID'],
    ['decimal', 'eq', '1e3', 'ODP_FILTER_VALUE_INVALID'],
    ['boolean', 'eq', 'false', 'ODP_FILTER_VALUE_INVALID'],
    ['string', 'eq', false, 'ODP_FILTER_VALUE_INVALID'],
    ['date', 'eq', '2025-02-29', 'ODP_FILTER_VALUE_INVALID'],
    ['date-time', 'eq', '2024-02-29T00:00:00', 'ODP_FILTER_VALUE_INVALID'],
    ['number', 'exists', 1, 'ODP_FILTER_VALUE_INVALID'],
    ['number', 'in', [], 'ODP_FILTER_VALUE_INVALID'],
    ['number', 'in', [1, 1], 'ODP_FILTER_VALUE_INVALID'],
    ['number', 'in', [1, '2'], 'ODP_FILTER_VALUE_INVALID'],
    ['number', 'in', Array.from({ length: 101 }, (_, i) => i), 'ODP_FILTER_VALUE_INVALID'],
  ] as const)('rejects invalid %s %s value %j before search', async (id, operator, value, code) => {
    const { run, transport } = refinementFixture('inline', capabilities);
    const { exit, output } = await run('search', url, '--filter', JSON.stringify({ id, operator, value }));
    expect(JSON.parse(output)).toMatchObject({ code });
    expect(exit).toHaveBeenCalledWith(2);
    expect(transport).not.toHaveBeenCalled();
  });

  it('preserves supported wire types, the upper in bound and repeated filter ids in one POST', async () => {
    const { run, transport } = refinementFixture('inline', capabilities);
    const filters = [
      { id: 'number', operator: 'in', value: Array.from({ length: 100 }, (_, i) => i) },
      { id: 'number', operator: 'exists', value: false },
      { id: 'integer', operator: 'eq', value: 1 },
      { id: 'decimal', operator: 'eq', value: '-1.20' },
      { id: 'date', operator: 'eq', value: '2024-02-29' },
      { id: 'date-time', operator: 'eq', value: '2024-02-29T12:34:56+02:00' },
      { id: 'string', operator: 'eq', value: 'north' },
      { id: 'boolean', operator: 'in', value: [false] },
    ];
    const { output } = await run(
      'search',
      url,
      '--sort',
      'first',
      ...filters.flatMap((filter) => ['--filter', JSON.stringify(filter)]),
    );
    expect(JSON.parse(output)).toMatchObject({ items: [] });
    expect(transport).toHaveBeenCalledTimes(1);
    const call = transport.mock.calls[0];
    if (!call) throw new Error('Missing search');
    const request = new Request(...call);
    expect(request.method).toBe('POST');
    expect(await request.json()).toMatchObject({ filters, sort: 'first' });
  });

  it('rejects unknown sort ids in complete metadata', async () => {
    const { run, transport } = refinementFixture('inline', capabilities);
    const { exit, output } = await run('search', url, 'gpu', '--sort', 'missing');
    expect(JSON.parse(output)).toMatchObject({ code: 'ODP_SORT_UNSUPPORTED' });
    expect(exit).toHaveBeenCalledWith(2);
    expect(transport).not.toHaveBeenCalled();
  });

  describe.each(['linked', 'unavailable'] as const)('with %s Collection filters', (scope) => {
    const unresolved = { id: 'gpu', operator: 'eq', value: true };
    const reads = scope === 'linked' ? ['GET /odp/collections/compute', 'GET /filters'] : [];
    it.each([
      ['eq', 'yes', 'ODP_FILTER_VALUE_INVALID'],
      ['gte', true, 'ODP_FILTER_OPERATOR_UNSUPPORTED'],
    ] as const)('checks the resolved Service filter after an unknown id for %s', async (operator, value, code) => {
      const { run, transport } = refinementFixture(scope);
      const { exit, output } = await run(
        'search',
        url,
        '--collection-id',
        'compute',
        '--filter',
        JSON.stringify(unresolved),
        '--filter',
        JSON.stringify({ id: 'readonly', operator, value }),
      );
      expect(
        transport.mock.calls.map((call) => {
          const request = new Request(...call);
          return request.method + ' ' + new URL(request.url).pathname;
        }),
      ).toEqual(reads);
      expect(JSON.parse(output)).toMatchObject({ code });
      expect(exit).toHaveBeenCalledWith(2);
    });

    it('sends valid and unresolved scoped constraints together once', async () => {
      const { run, transport } = refinementFixture(scope);
      const filters = [unresolved, { id: 'readonly', operator: 'eq', value: false }];
      const { output } = await run(
        'search',
        url,
        '--collection-id',
        'compute',
        ...filters.flatMap((filter) => ['--filter', JSON.stringify(filter)]),
      );
      expect(JSON.parse(output)).toMatchObject(scope === 'linked' ? { code: 'ODP_SERVICE_HTTP_ERROR' } : { items: [] });
      const requests = transport.mock.calls.map((call) => new Request(...call));
      expect(requests.map((request) => request.method + ' ' + new URL(request.url).pathname)).toEqual([
        ...reads,
        'POST /odp/offerings/search',
      ]);
      expect(await requests.at(-1)?.json()).toMatchObject({ collection_id: 'compute', filters });
    });
  });

  it('rejects an unknown sort when only the Collection filters failed', async () => {
    const { run, transport } = refinementFixture('linked', capabilities);
    const { output, exit } = await run('search', url, 'gpu', '--collection-id', 'compute', '--sort', 'other');
    expect(transport.mock.calls.map((call) => new Request(...call).method)).toEqual(['GET', 'GET']);
    expect(JSON.parse(output)).toMatchObject({ code: 'ODP_SORT_UNSUPPORTED' });
    expect(exit).toHaveBeenCalledWith(2);
  });

  it.each(['linked-sorts', 'unavailable'] as const)(
    'forwards unresolved sorts with %s Collection metadata',
    async (scope) => {
      const { run, transport } = refinementFixture(scope, capabilities);
      const { output } = await run('search', url, 'gpu', '--collection-id', 'compute', '--sort', 'other');
      expect(JSON.parse(output)).toMatchObject({ items: [] });
      const requests = transport.mock.calls.map((call) => new Request(...call));
      expect(requests.map((r) => r.method)).toEqual(scope === 'linked-sorts' ? ['GET', 'GET', 'POST'] : ['POST']);
      expect(await requests.at(-1)?.json()).toMatchObject({ collection_id: 'compute', sort: 'other' });
    },
  );

  it('rejects an unknown filter when the Service advertises no definitions', async () => {
    const { run, transport } = refinementFixture('inline', { filters: { inline: [] } });
    const { exit, output } = await run(
      'search',
      url,
      '--filter',
      JSON.stringify({ id: 'missing', operator: 'eq', value: true }),
    );
    expect(JSON.parse(output)).toMatchObject({ code: 'ODP_FILTER_UNSUPPORTED' });
    expect(exit).toHaveBeenCalledWith(2);
    expect(transport).not.toHaveBeenCalled();
  });
});
