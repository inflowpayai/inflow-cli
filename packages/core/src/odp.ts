import {
  createOdpAgent,
  createOdpServiceClient,
  inspectService,
  type FederatedOfferingSearchRequest,
  type FederatedDiscoveryEvent,
  type InspectServiceOptions,
  type OdpDiscoveryAgent,
  type ServiceOfferingResult,
  type OdpServiceClient,
  type OdpServiceClientOptions,
  type ServiceInspection,
} from '@offering-protocol/agent';
import {
  createDirectoryClient,
  type DirectoryClient,
  type DirectoryResult,
  type DirectoryResourceSearchRequest,
  type DirectoryIterationOptions,
  type DirectorySearchRequest,
  type DirectorySearchSequence,
  type DirectorySuggestionRequest,
} from '@offering-protocol/directory';
import type { InflowEnvironment } from './config.js';
import { InflowTransportError } from './errors.js';
import { sanitizeDeep } from './utils/sanitize-text.js';

export { PAYMENT_OPTIONS } from '@offering-protocol/core';
export { OdpInspectionError, OdpRequestError, OdpResponseTooLargeError } from '@offering-protocol/agent';
export { DirectoryRequestError, DirectoryResponseTooLargeError } from '@offering-protocol/directory';

export type {
  DirectoryResult,
  DirectoryResourceSearchRequest,
  DirectorySearchPage,
  DirectorySearchRequest,
  DirectoryService,
  DirectoryServiceFilters,
  DirectorySuggestionRequest,
} from '@offering-protocol/directory';
export type {
  CollectionGetOptions,
  CollectionListOptions,
  CollectionSearchOptions,
  CollectionSequence,
  ContinuationOptions,
  OdpServiceClient,
  FederatedDiscoveryEvent,
  FederatedOfferingSearchRequest,
  OfferingDetails,
  OfferingGetOptions,
  OfferingListOptions,
  OfferingSearchOptions,
  ResolvedSortDefinition,
  SearchCapabilityCatalog,
  ResolvedAction,
  ServiceInspection,
  ServiceOfferingResult,
} from '@offering-protocol/agent';
export type {
  Collection,
  FilterDefinition,
  McpEndpoint,
  Offering,
  OfferingPage,
  PageEnvelope,
  PaymentOption,
  PaymentProtocol,
  TerseCollection,
  TerseOffering,
} from '@offering-protocol/core';

export interface OdpServiceOptions extends Omit<OdpServiceClientOptions, 'serviceUrl' | 'transport'> {
  serviceUrl: string | URL;
  transport?: typeof globalThis.fetch;
}

export interface OdpInspectOptions extends Omit<InspectServiceOptions, 'fetch'> {
  fetch?: typeof globalThis.fetch;
}

export interface OdpServiceTransportOptions {
  cachePartition?: string;
  inspectionTransport?: typeof globalThis.fetch;
  transport: typeof globalThis.fetch;
}

export interface IOdpResource {
  readonly environment: InflowEnvironment;
  search(request?: DirectoryResourceSearchRequest): DirectorySearchSequence<DirectoryResult>;
  continueSearch(next: string, options?: DirectoryIterationOptions): DirectorySearchSequence<DirectoryResult>;
  suggest(request: DirectorySuggestionRequest): Promise<string[]>;
  searchServices(request?: DirectorySearchRequest): DirectorySearchSequence;
  continueSearchServices(next: string, options?: DirectoryIterationOptions): DirectorySearchSequence;
  suggestServices(request: DirectorySuggestionRequest): Promise<string[]>;
  searchOfferingsAcrossServices(request?: FederatedOfferingSearchRequest): AsyncIterable<FederatedDiscoveryEvent>;
  searchOfferingsByService(request?: FederatedOfferingSearchRequest): AsyncIterable<ServiceOfferingResult>;
  inspect(options: OdpInspectOptions): Promise<ServiceInspection>;
  service(options: OdpServiceOptions): OdpServiceClient;
  withServiceTransport(options: OdpServiceTransportOptions): IOdpResource;
}

const networkCodes = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
]);

function discoveryTransport(transport: typeof globalThis.fetch): typeof globalThis.fetch {
  return async (input, init) => {
    try {
      return await transport(input, init);
    } catch (error) {
      // Error.cause is non-enumerable and is lost when discovery events are sanitized.
      const cause = error instanceof TypeError ? error.cause : undefined;
      if (cause instanceof Error && 'code' in cause && typeof cause.code === 'string' && networkCodes.has(cause.code)) {
        throw new InflowTransportError('The Service request could not be completed.');
      }
      throw error;
    }
  };
}

export class OdpResource implements IOdpResource {
  readonly environment: InflowEnvironment;
  private readonly directory: DirectoryClient;
  private readonly agent: OdpDiscoveryAgent;
  private readonly transport: typeof globalThis.fetch;
  private readonly serviceTransport: typeof globalThis.fetch;
  private readonly inspectionTransport: typeof globalThis.fetch;
  private readonly serviceCachePartition: string | undefined;

  constructor(
    environment: InflowEnvironment,
    transport: typeof globalThis.fetch,
    serviceOptions?: OdpServiceTransportOptions,
  ) {
    this.environment = environment;
    this.transport = transport;
    this.serviceTransport = serviceOptions?.transport ?? transport;
    this.inspectionTransport = serviceOptions?.inspectionTransport ?? transport;
    this.serviceCachePartition = serviceOptions?.cachePartition;
    this.directory = createDirectoryClient({ environment, transport });
    const catalogTransport = discoveryTransport(this.serviceTransport);
    this.agent = createOdpAgent({
      environment,
      directoryTransport: transport,
      serviceClient: (service) =>
        createOdpServiceClient({
          inspectionTransport: this.inspectionTransport,
          serviceUrl: service.service_origin,
          transport: catalogTransport,
          ...(this.serviceCachePartition === undefined ? {} : { cachePartition: this.serviceCachePartition }),
        }),
    });
  }

  search(request?: DirectoryResourceSearchRequest): DirectorySearchSequence<DirectoryResult> {
    return sanitizeSequence(this.directory.search(request));
  }

  continueSearch(next: string, options?: DirectoryIterationOptions): DirectorySearchSequence<DirectoryResult> {
    return sanitizeSequence(this.directory.continueSearch(next, options));
  }

  suggest(request: DirectorySuggestionRequest): Promise<string[]> {
    return this.directory.suggest(request).then(sanitizeDeep);
  }

  searchServices(request?: DirectorySearchRequest): DirectorySearchSequence {
    const sequence = this.directory.searchServices(request);
    return sanitizeSequence(sequence);
  }

  continueSearchServices(next: string, options?: DirectoryIterationOptions): DirectorySearchSequence {
    return sanitizeSequence(this.directory.continueSearchServices(next, options));
  }

  suggestServices(request: DirectorySuggestionRequest): Promise<string[]> {
    return this.directory.suggestServices(request).then(sanitizeDeep);
  }

  searchOfferingsAcrossServices(request?: FederatedOfferingSearchRequest): AsyncIterable<FederatedDiscoveryEvent> {
    return sanitizeDiscovery(this.agent.searchOfferingsAcrossServices(request));
  }

  searchOfferingsByService(request?: FederatedOfferingSearchRequest): AsyncIterable<ServiceOfferingResult> {
    return sanitizeDiscovery(this.agent.searchOfferingsByService(request));
  }

  inspect(options: OdpInspectOptions): Promise<ServiceInspection> {
    return inspectService({ ...options, fetch: options.fetch ?? this.inspectionTransport }).then(sanitizeDeep);
  }

  service(options: OdpServiceOptions): OdpServiceClient {
    const usesConfiguredTransport = options.transport === undefined;
    return sanitizeServiceClient(
      createOdpServiceClient({
        ...options,
        inspectionTransport: options.inspectionTransport ?? this.inspectionTransport,
        transport: options.transport ?? this.serviceTransport,
        ...(usesConfiguredTransport && options.cachePartition === undefined && this.serviceCachePartition !== undefined
          ? { cachePartition: this.serviceCachePartition }
          : {}),
      }),
    );
  }

  withServiceTransport(options: OdpServiceTransportOptions): IOdpResource {
    return new OdpResource(this.environment, this.transport, options);
  }
}

function sanitizeSequence<Item>(sequence: DirectorySearchSequence<Item>): DirectorySearchSequence<Item> {
  return {
    items: sanitizeIterable(sequence.items),
    pages: sanitizeIterable(sequence.pages),
  };
}

async function* sanitizeDiscovery<Event extends FederatedDiscoveryEvent | ServiceOfferingResult>(
  source: AsyncIterable<Event>,
): AsyncIterable<Event> {
  for await (const event of source) {
    // A native SyntaxError loses its non-enumerable name during recursive sanitization.
    if (event.type === 'issue' && event.issue.cause instanceof SyntaxError) {
      yield sanitizeDeep({ ...event, issue: { message: 'Invalid Service JSON.', cause: { name: 'SyntaxError' } } });
    } else {
      yield sanitizeDeep(event);
    }
  }
}

function sanitizeIterable<Value>(source: AsyncIterable<Value>): AsyncIterable<Value> {
  return {
    async *[Symbol.asyncIterator]() {
      for await (const value of source) yield sanitizeDeep(value);
    },
  };
}

function sanitizeServiceClient(client: OdpServiceClient): OdpServiceClient {
  return new Proxy(client, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => sanitizeOperationResult(method.apply(target, args));
    },
  });
}

function sanitizeOperationResult(result: unknown): unknown {
  if (result instanceof Promise) return result.then(sanitizeDeep);
  if (isSequence(result)) {
    return {
      items: sanitizeIterable(result.items),
      pages: sanitizeIterable(result.pages),
    };
  }
  return result;
}

function isSequence(value: unknown): value is {
  items: AsyncIterable<unknown>;
  pages: AsyncIterable<unknown>;
} {
  if (value === null || typeof value !== 'object') return false;
  const candidate = value as { items?: unknown; pages?: unknown };
  return isAsyncIterable(candidate.items) && isAsyncIterable(candidate.pages);
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return value !== null && typeof value === 'object' && Symbol.asyncIterator in value;
}
