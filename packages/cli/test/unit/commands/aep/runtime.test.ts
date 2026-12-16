import {
  AepStorage,
  createTapFetch,
  Inflow,
  InflowApiError,
  MemoryStorage,
  PaymentInspectionBlockedError,
  SecureStorageError,
  runInspectPipeline,
  runAepFetch,
  runMppInspectPipeline,
  runMppPayPipeline,
  runMppFetch,
  type MppPayEvent,
  type SellerAuthenticationError,
} from '@inflowpayai/inflow-core';
import { encode, renderChallengeHeader, MppClient } from '@inflowpayai/mpp';
import {
  AepCommandError,
  AepPendingSignResolverError,
  signClientAssertion,
  inspectService,
  type AepAgentOptions,
  type AgentCredentialRecord,
  type AgentServiceIdentity,
  type PlatformIdentityProvider,
} from '@aep-foundation/agent';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as Ink from 'ink';
import type { AuthenticationApprovalController } from '../../../../src/commands/payment-authentication-approval.js';
import { __testing as mppCommands } from '../../../../src/commands/mpp/index.js';
import { __testing as x402Commands } from '../../../../src/commands/x402/index.js';
import {
  aepCachePartition,
  createAepAwareFetch,
  createAepAwareInspectProbe,
  createAepAwareSellerTransport,
  createCliAepAgentOptions,
  createTapAepAwareSellerTransport,
  mapAepRuntimeError,
  storedAepCredentialAuthenticationHeaders,
} from '../../../../src/commands/aep/runtime.js';

const approvalRendering = vi.hoisted(() => ({
  clear: vi.fn(),
  unmount: vi.fn(),
  render: vi.fn(),
}));

vi.mock('ink', async (importOriginal) => ({
  ...(await importOriginal<typeof Ink>()),
  render: (element: unknown) => {
    approvalRendering.render(element);
    return { clear: approvalRendering.clear, unmount: approvalRendering.unmount };
  },
}));

const INSPECT_DOCUMENT = {
  aep_version: '1.0',
  authentication: { methods: ['aep-jwt'] },
  bindings: { supported: ['http'] },
  claims: { optional: [], preferred: [], required: [] },
  commands: { grant_types: ['oauth-bearer'], supported: ['inspect', 'enroll', 'grant', 'revoke', 'status'] },
  core: { signing_algorithms: ['EdDSA', 'ES256'] },
  extensions: { supported: [] },
  http: {
    endpoint_base: '/aep',
    openapi: { path_matching: { trailing_slash: 'strict' as const }, url: '/openapi.json' },
  },
  identity: { methods: ['did:web'] },
  service: { did: 'did:web:seller.test' },
};

const OPENAPI_DOCUMENT = {
  openapi: '3.1.0',
  components: {
    securitySchemes: {
      session: { type: 'http', scheme: 'bearer', 'x-aep-authentication-method': 'aep-jwt' },
    },
  },
  security: [{ session: [] }],
  paths: { '/resource': { get: {} } },
};

const API_KEY_INSPECT_DOCUMENT = {
  ...INSPECT_DOCUMENT,
  authentication: { methods: ['api-key'] },
  commands: { ...INSPECT_DOCUMENT.commands, grant_types: ['api-key'] },
};

const API_KEY_OPENAPI_DOCUMENT = {
  openapi: '3.1.0',
  components: {
    securitySchemes: {
      session: { type: 'apiKey', in: 'header', name: 'x-aep-api-key', 'x-aep-authentication-method': 'api-key' },
    },
  },
  security: [{ session: [] }],
  paths: { '/resource': { get: {} } },
};

const OAUTH_INSPECT_DOCUMENT = {
  ...INSPECT_DOCUMENT,
  authentication: { methods: ['oauth-bearer'] },
};

const OAUTH_OPENAPI_DOCUMENT = {
  ...OPENAPI_DOCUMENT,
  components: {
    securitySchemes: {
      session: { type: 'http', scheme: 'bearer', 'x-aep-authentication-method': 'oauth-bearer' },
    },
  },
};

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return String(input);
  return input.url;
}

function inflow(): Inflow {
  const client = new Inflow({ apiBaseUrl: 'https://platform.example', apiKey: 'key' });
  vi.spyOn(client, 'platformAuthenticationHeaders').mockResolvedValue({ 'X-Test-Platform': 'yes' });
  vi.spyOn(client.user, 'retrieve').mockResolvedValue({
    created: '2026-01-01T00:00:00.000Z',
    email: null,
    firstName: null,
    lastName: null,
    locale: 'en-US',
    mobile: null,
    timezone: 'UTC',
    updated: '2026-01-01T00:00:00.000Z',
    userId: 'user-1',
    username: null,
  });
  return client;
}

function context() {
  return {
    agent: true,
    error: (error: { code: string }): never => {
      throw new Error(error.code);
    },
    formatExplicit: true,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('AEP-aware seller transport', () => {
  it.each([
    { header: undefined, supported: true },
    { header: 'Payment-Authorization', supported: true },
    { header: 'pAyMeNt-AuThOrIzAtIoN', supported: true },
    { header: 'Authorization', supported: false },
    { header: 'X-Payment', supported: false },
  ])(
    'validates the header for initial and resumed AEP-authenticated payments: $header',
    async ({ header, supported }) => {
      const authStorage = new MemoryStorage();
      const storage = new AepStorage(authStorage, { platformOrigin: 'https://platform.example', userId: 'user-1' });
      await storage.credentials().saveCredential({
        credential: {
          access_token: 'stored-token',
          token_type: 'Bearer',
          scopes: [],
          credential_id: 'cred-1',
          expires_at: '2999-01-01T00:00:00.000Z',
        },
        credentialId: 'cred-1',
        expiresAt: '2999-01-01T00:00:00.000Z',
        grantType: 'oauth-bearer',
        issuedAt: '2026-01-01T00:00:00.000Z',
        serviceDid: 'did:web:seller.test',
      });
      const challenge = {
        id: 'challenge',
        realm: 'seller.test',
        method: 'inflow',
        intent: 'charge',
        request: encode({ amount: '1', currency: 'USD', methodDetails: { rail: 'balance' } }),
        ...(header === undefined ? {} : { header }),
      };
      const credential = encode({ challenge, payload: { transactionId: 'tx-header' } });
      const selectedHeader = header ?? 'Authorization';
      let paidRequests = 0;
      const fetch = vi.fn<typeof globalThis.fetch>((input, init) => {
        const url = requestUrl(input);
        if (url.endsWith('/.well-known/aep'))
          return Promise.resolve(
            Response.json(OAUTH_INSPECT_DOCUMENT, {
              headers: { 'Content-Type': 'application/aep+json' },
            }),
          );
        if (url.endsWith('/openapi.json')) return Promise.resolve(Response.json(OAUTH_OPENAPI_DOCUMENT));
        const headers = new Headers(init?.headers);
        if (headers.get('AEP-Authorization') !== 'Bearer stored-token') {
          expect(headers.has(selectedHeader)).toBe(false);
          return Promise.resolve(
            new Response(null, {
              status: 401,
              headers: {
                'WWW-Authenticate':
                  'AEP service_did="did:web:seller.test", inspect="https://seller.test/.well-known/aep"',
              },
            }),
          );
        }
        if (headers.get(selectedHeader) === `Payment ${credential}`) {
          paidRequests += 1;
          return Promise.resolve(new Response('paid'));
        }
        return Promise.resolve(
          new Response(null, { status: 402, headers: { 'WWW-Authenticate': renderChallengeHeader(challenge) } }),
        );
      });
      const sellerTransport = createAepAwareSellerTransport({
        authStorage,
        context: context(),
        fetch,
        inflow: inflow(),
        timeout: 30,
      });
      const client = new MppClient({ apiKey: 'test', baseUrl: 'https://platform.example' });
      const ready = { state: 'ready' as const, transactionId: 'tx-header', credential };
      const create = vi.spyOn(client, 'createTransaction').mockResolvedValue(ready);
      vi.spyOn(client, 'getTransaction').mockResolvedValue(ready);
      const input = {
        client,
        apiBaseUrl: 'https://platform.example',
        url: 'https://seller.test/resource',
        probeOptions: { method: 'GET', headers: {} },
        sellerTransport,
        showBody: false,
        interval: 0,
        maxAttempts: 1,
        timeout: 30,
      };
      const emit = vi.fn<(event: MppPayEvent) => void>();
      await runMppPayPipeline(input, emit);
      expect(emit.mock.calls.at(-1)?.[0], JSON.stringify(emit.mock.calls)).toMatchObject(
        supported ? { type: 'replayed' } : { type: 'errored', code: 'NO_INFLOW_MATCH' },
      );
      expect(create).toHaveBeenCalledTimes(supported ? 1 : 0);
      if (supported) expect(create).toHaveBeenCalledWith(expect.objectContaining({ challenge }));
      const callsBeforeResume = fetch.mock.calls.length;
      const resumed = [];
      for await (const event of runMppFetch({ ...input, transactionId: 'tx-header' }).events) resumed.push(event);
      expect(resumed.at(-1)).toMatchObject(
        supported ? { type: 'replayed' } : { type: 'errored', code: 'UNSUPPORTED_MPP_HEADER' },
      );
      if (!supported) expect(fetch).toHaveBeenCalledTimes(callsBeforeResume);
      expect(paidRequests).toBe(supported ? 2 : 0);
      expect(create).toHaveBeenCalledTimes(supported ? 1 : 0);
    },
  );

  it.each([401, 403, 500])('does not send payment credentials after an unrelated HTTP %s response', async (status) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('rejected', { status }));
    const client = inflow();
    const retrieve = vi.spyOn(client.user, 'retrieve');
    const transport = createAepAwareSellerTransport({
      authStorage: new MemoryStorage(),
      context: context(),
      fetch,
      inflow: client,
      timeout: 30,
    });
    const result = await transport.request({
      additionalAuthenticationHeaders: { Authorization: 'Payment secret' },
      headers: {},
      method: 'GET',
      url: 'https://seller.test/resource',
    });
    expect(result.status).toBe(status);
    expect(Buffer.from(result.bytes).toString()).toBe('rejected');
    expect(fetch).toHaveBeenCalledOnce();
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).has('Authorization')).toBe(false);
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('propagates a failed payment-bearing retry without replaying it again', async () => {
    const failure = new Error('Connection lost after transmission');
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 402 }))
      .mockRejectedValueOnce(failure);
    const transport = createAepAwareSellerTransport({
      authStorage: new MemoryStorage(),
      context: context(),
      fetch,
      inflow: inflow(),
      timeout: 30,
    });
    await expect(
      transport.request({
        additionalAuthenticationHeaders: { Authorization: 'Payment secret' },
        headers: {},
        method: 'GET',
        url: 'https://seller.test/resource',
      }),
    ).rejects.toBe(failure);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).has('Authorization')).toBe(false);
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe('Payment secret');
    expect(fetch.mock.calls[1]?.[1]?.body).toBeUndefined();
  });

  it('runs the MPP pay pipeline against loopback without calling TAP or creating a payment for HTTP 200', async () => {
    const client = inflow();
    vi.spyOn(client.tap, 'canSign').mockReturnValue(true);
    const sign = vi
      .spyOn(client.tap, 'sign')
      .mockRejectedValue(new InflowApiError('The TAP target URL is invalid.', { status: 400 }));
    vi.spyOn(client.capabilities, 'has').mockResolvedValue(true);
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(new Response('local test', { status: 200 })));
    const sellerTransport = createTapAepAwareSellerTransport({
      authStorage: new MemoryStorage(),
      context: context(),
      fetch,
      inflow: client,
      inspectionOperation: 'mpp.inspect',
      paymentOperation: 'mpp.payment',
      timeout: 30,
    });
    const paymentClient = new MppClient({ apiKey: 'test', baseUrl: 'https://platform.example' });
    const create = vi.spyOn(paymentClient, 'createTransaction');
    const emit = vi.fn<(event: MppPayEvent) => void>();
    await runMppPayPipeline(
      {
        client: paymentClient,
        apiBaseUrl: 'https://platform.example',
        url: 'http://localhost:3002',
        probeOptions: { method: 'GET', headers: {} },
        sellerTransport,
        showBody: true,
        interval: 0,
        maxAttempts: 1,
        timeout: 30,
      },
      emit,
    );
    expect(emit.mock.calls[0]?.[0]).toMatchObject({
      type: 'short-circuited',
      result: { outcome: 'no-payment-required', status: 200 },
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(sign).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('leaves redirect acceptance to the AEP transport after signing one request attempt', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { headers: { Location: 'https://other.test/resource' }, status: 307 }));
    const sign = vi.fn().mockResolvedValue({
      created: 1,
      expires: 301,
      keyid: 'key',
      nonce: 'nonce',
      signature: 'sig2=:value:',
      signatureInput: 'sig2=("@method")',
    });
    const transport = createTapAepAwareSellerTransport({
      authStorage: new MemoryStorage(),
      context: context(),
      fetch,
      inflow: {
        capabilities: { has: vi.fn().mockResolvedValue(true) },
        tap: { canSign: () => true, sign },
      } as never,
      inspectionOperation: 'mpp.inspect',
      paymentOperation: 'mpp.payment',
      timeout: 30,
    });

    const result = await transport.request({
      headers: {},
      method: 'GET',
      url: 'https://seller.test/resource',
    });

    expect(result.status).toBe(307);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it('preserves ordinary non-AEP seller responses without attaching payment headers', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('free', { headers: { 'content-type': 'text/plain' }, status: 200 }));
    const transport = createAepAwareSellerTransport({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      timeout: 30,
    });

    const result = await transport.request({
      headers: { Authorization: 'Bearer caller' },
      method: 'GET',
      url: 'https://seller.test/resource',
    });

    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(new Headers(fetchSpy.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe('Bearer caller');
    expect(result.status).toBe(200);
    expect(result.contentType).toBe('text/plain');
    expect(Buffer.from(result.bytes).toString('utf8')).toBe('free');
  });

  it('sends payment headers only after a non-AEP payment challenge is observed', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('payment required', { status: 402 }))
      .mockResolvedValueOnce(new Response('paid', { status: 200 }));
    const transport = createAepAwareSellerTransport({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      timeout: 30,
    });

    const result = await transport.request({
      additionalAuthenticationHeaders: { Authorization: 'Payment CRED' },
      headers: { 'X-Request': 'one' },
      method: 'POST',
      data: '{}',
      url: 'https://seller.test/resource',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(new Headers(fetchSpy.mock.calls[0]?.[1]?.headers).get('Authorization')).toBeNull();
    expect(new Headers(fetchSpy.mock.calls[0]?.[1]?.headers).get('Content-Type')).toBe('application/json');
    expect(new Headers(fetchSpy.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe('Payment CRED');
    expect(new Headers(fetchSpy.mock.calls[1]?.[1]?.headers).get('Content-Type')).toBe('application/json');
    expect(new Headers(fetchSpy.mock.calls[1]?.[1]?.headers).get('X-Request')).toBe('one');
    expect(result.status).toBe(200);
    expect(Buffer.from(result.bytes).toString('utf8')).toBe('paid');
  });

  it('preserves an explicit content type for request bodies', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('accepted', { status: 200 }));
    const transport = createAepAwareSellerTransport({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      timeout: 30,
    });

    await transport.request({
      data: 'plain text',
      headers: { 'content-type': 'text/plain' },
      method: 'POST',
      url: 'https://seller.test/resource',
    });

    expect(new Headers(fetchSpy.mock.calls[0]?.[1]?.headers).get('Content-Type')).toBe('text/plain');
  });

  it('rejects caller-controlled AEP authentication header collisions before contacting the seller', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const transport = createAepAwareSellerTransport({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      timeout: 30,
    });

    await expect(
      transport.request({
        headers: { 'aep-authorization': 'caller' },
        method: 'GET',
        url: 'https://seller.test/resource',
      }),
    ).rejects.toMatchObject({
      code: 'AEP_AUTHENTICATION_HEADER_COLLISION',
      message: 'AEP-Authorization is reserved for AEP credentials. Remove that header from the request.',
    } satisfies Partial<SellerAuthenticationError>);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects payment-layer attempts to occupy the AEP authentication header', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const transport = createAepAwareSellerTransport({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      timeout: 30,
    });

    await expect(
      transport.request({
        additionalAuthenticationHeaders: { 'AEP-Authorization': 'service' },
        headers: {},
        method: 'GET',
        url: 'https://seller.test/resource',
      }),
    ).rejects.toMatchObject({ code: 'AEP_AUTHENTICATION_HEADER_COLLISION' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not attach payment when AEP authentication cannot complete', async () => {
    const inspectDocument = {
      aep_version: '1.0',
      authentication: { methods: ['aep-jwt'] },
      bindings: { supported: ['http'] },
      claims: { optional: [], preferred: [], required: [] },
      commands: { grant_types: ['oauth-bearer'], supported: ['inspect', 'enroll', 'grant', 'revoke', 'status'] },
      core: { signing_algorithms: ['ES256'] },
      http: { endpoint_base: '/aep' },
      identity: { methods: ['did:web'] },
      service: { did: 'did:web:seller.test' },
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? String(input) : input.url;
      if (url === 'https://seller.test/.well-known/aep') {
        return Promise.resolve(Response.json(inspectDocument, { headers: { 'content-type': 'application/aep+json' } }));
      }
      expect(new Headers(init?.headers).get('Authorization')).not.toBe('Payment CRED');
      return Promise.resolve(
        new Response('aep required', {
          headers: {
            'WWW-Authenticate': 'AEP service_did="did:web:seller.test", inspect="https://seller.test/.well-known/aep"',
          },
          status: 401,
        }),
      );
    });
    const transport = createAepAwareSellerTransport({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      timeout: 30,
    });

    await expect(
      transport.request({
        additionalAuthenticationHeaders: { Authorization: 'Payment CRED' },
        headers: {},
        method: 'GET',
        url: 'https://seller.test/resource',
      }),
    ).rejects.toThrow();
    expect(fetchSpy.mock.calls.length).toBeGreaterThan(1);
  });
});

describe('AEP-aware ODP transport', () => {
  async function storedCatalogCredential() {
    const authStorage = new MemoryStorage();
    const storage = new AepStorage(authStorage, {
      platformOrigin: 'https://platform.example',
      userId: 'user-1',
    });
    await storage.credentials().saveCredential({
      credential: {
        access_token: 'stored-token',
        credential_id: 'cred-1',
        expires_at: '2999-01-01T00:00:00.000Z',
        scopes: [],
        token_type: 'Bearer',
      },
      credentialId: 'cred-1',
      expiresAt: '2999-01-01T00:00:00.000Z',
      grantType: 'oauth-bearer',
      issuedAt: '2026-01-01T00:00:00.000Z',
      serviceDid: 'did:web:seller.test',
    });
    return authStorage;
  }

  it('hands off a scoped ODP search through AEP and TAP once with the stored credential', async () => {
    const authStorage = await storedCatalogCredential();
    const client = inflow();
    const calls: Request[] = [];
    const fetch: typeof globalThis.fetch = (input, init) => {
      const request = new Request(input, init);
      calls.push(request);
      const path = new URL(request.url).pathname;
      if (path === '/.well-known/odp')
        return Promise.resolve(
          Response.json(
            {
              odp_version: '1.0',
              name: 'Compute',
              description: 'Compute catalog',
              language: 'en',
              localizations: ['en'],
              protocols: { enrollment: [{ name: 'aep' }] },
              http: { endpoint_base: '/odp' },
              operations: ['list-offerings', 'get-offering', 'search-offerings'].map((name) => ({
                name,
                authentication: name === 'search-offerings' ? 'required' : 'not-required',
              })),
            },
            { headers: { 'content-type': 'application/odp+json' } },
          ),
        );
      if (path === '/.well-known/aep')
        return Promise.resolve(
          Response.json(OAUTH_INSPECT_DOCUMENT, { headers: { 'content-type': 'application/aep+json' } }),
        );
      if (path === '/openapi.json')
        return Promise.resolve(
          Response.json({ ...OAUTH_OPENAPI_DOCUMENT, paths: { '/odp/offerings/search': { post: {} } } }),
        );
      if (path === '/odp/offerings/search')
        return Promise.resolve(
          Response.json({ odp_version: '1.0', items: [] }, { headers: { 'content-type': 'application/odp+json' } }),
        );
      throw new Error('Unexpected request');
    };
    const signature = {
      created: 1,
      expires: 301,
      keyid: 'key',
      nonce: 'nonce',
      signature: 'sig2=:value:',
      signatureInput: 'sig2=("@method")',
    };
    const finalize = vi.fn().mockResolvedValue(signature);
    const tapFetch = createTapFetch({
      capabilities: { get: vi.fn(), has: () => Promise.resolve(true) },
      tap: {
        canSign: () => true,
        sign: () => Promise.resolve({ ...signature, signingRequestId: 'request' }),
        finalize,
      },
      operation: 'odp.browse',
      fetch,
    });
    const cachePartition = await aepCachePartition(authStorage, client);
    if (!cachePartition) throw new Error('Missing credential owner');
    const service = client.odp
      .withServiceTransport({
        cachePartition,
        inspectionTransport: tapFetch,
        transport: createAepAwareFetch({
          authStorage,
          context: context(),
          inflow: client,
          fetch: tapFetch,
          aepReadFetch: fetch,
          aepWriteFetch: fetch,
          timeout: 30,
        }),
      })
      .service({ serviceUrl: 'https://seller.test' });
    const pages = [];
    for await (const page of service.searchOfferings({ query: 'café', collection_id: 'gpu' }).pages) pages.push(page);
    expect(pages).toEqual([{ odp_version: '1.0', items: [] }]);
    expect(calls.filter((r) => r.method !== 'GET').map((r) => r.url.split('?')[0])).toEqual([
      'https://seller.test/odp/offerings/search',
    ]);
    const search = calls.find((r) => r.method === 'POST');
    expect(search?.headers.get('AEP-Authorization')).toBe('Bearer stored-token');
    expect(search?.headers.get('Signature')).toBe(signature.signature);
    expect(search?.headers.get('Content-Digest')).toMatch(/^sha-256=:/);
    expect(finalize).toHaveBeenCalledOnce();
    expect(await search?.json()).toMatchObject({ query: 'café', collection_id: 'gpu' });
    expect(calls.filter((r) => r !== search).every((r) => !r.headers.has('AEP-Authorization'))).toBe(true);
  });

  it('rejects a consumed-body risk before sending a Request without replayable input', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const transport = createAepAwareFetch({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      fetch,
      timeout: 30,
    });
    await expect(
      transport(new Request('https://seller.test/odp/offerings', { method: 'POST', body: '{}' })),
    ).rejects.toThrow('require a replayable body');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('preserves anonymous responses and caller headers', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (requestUrl(input) === 'https://seller.test/odp/offerings') {
        expect(new Headers(init?.headers).get('Accept')).toBe('application/odp+json');
        return Promise.resolve(new Response('public', { status: 200 }));
      }
      return Promise.resolve(new Response('missing', { status: 404 }));
    });
    const transport = createAepAwareFetch({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      timeout: 30,
    });

    const response = await transport('https://seller.test/odp/offerings', {
      headers: { Accept: 'application/odp+json' },
    });

    expect(await response.text()).toBe('public');
    expect(fetchSpy).toHaveBeenCalled();
  });

  it.each(
    [undefined, '', '{"query":"café"}'].flatMap((body) =>
      (['catalog', 'seller'] as const).flatMap((kind) =>
        [false, true].map((customFetch) => ({ body, kind, customFetch })),
      ),
    ),
  )(
    'uses a stored credential while preserving $kind request data: $body (custom fetch: $customFetch)',
    async ({ body, kind, customFetch }) => {
      const authStorage = await storedCatalogCredential();
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = requestUrl(input);
        if (url === 'https://seller.test/.well-known/aep') {
          return Promise.resolve(
            Response.json(OAUTH_INSPECT_DOCUMENT, { headers: { 'content-type': 'application/aep+json' } }),
          );
        }
        if (url === 'https://seller.test/openapi.json') {
          return Promise.resolve(
            Response.json(OAUTH_OPENAPI_DOCUMENT, { headers: { 'content-type': 'application/json' } }),
          );
        }
        const authentication = new Headers(init?.headers).get('AEP-Authorization');
        if (authentication === null) {
          return Promise.resolve(
            new Response('authentication required', {
              headers: {
                'WWW-Authenticate':
                  'AEP service_did="did:web:seller.test", inspect="https://seller.test/.well-known/aep"',
              },
              status: 401,
            }),
          );
        }
        expect(authentication).toBe('Bearer stored-token');
        expect(init?.method).toBe(body === undefined ? 'GET' : 'POST');
        expect(init?.body).toBe(body);
        return Promise.resolve(Response.json({ items: [], odp_version: '1.0' }));
      });
      const options = {
        authStorage,
        context: context(),
        inflow: inflow(),
        timeout: 30,
        ...(customFetch ? { fetch: globalThis.fetch, maxRedirects: 0 } : {}),
      };
      if (kind === 'catalog') {
        const input =
          body === undefined
            ? 'https://seller.test/resource'
            : new Request('https://seller.test/resource', { method: 'POST', body });
        const response = await createAepAwareFetch(options)(input, {
          method: body === undefined ? 'GET' : 'POST',
          ...(body === undefined ? {} : { body }),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ items: [], odp_version: '1.0' });
      } else {
        const response = await createAepAwareSellerTransport(options).request({
          headers: {},
          method: body === undefined ? 'GET' : 'POST',
          ...(body === undefined ? {} : { data: body }),
          url: 'https://seller.test/resource',
        });
        expect(response.status).toBe(200);
        expect(JSON.parse(Buffer.from(response.bytes).toString('utf8'))).toEqual({ items: [], odp_version: '1.0' });
      }
      expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(3);
      await expect(aepCachePartition(authStorage, inflow())).resolves.toBe('aep:["https://platform.example","user-1"]');
    },
  );

  it('rejects caller-controlled AEP authentication and omits a cache partition without an owner', async () => {
    const authStorage = new MemoryStorage();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const transport = createAepAwareFetch({ authStorage, context: context(), inflow: inflow(), timeout: 30 });

    await expect(
      transport('https://seller.test/odp/offerings', { headers: { 'AEP-Authorization': 'caller' } }),
    ).rejects.toThrow('AEP-Authorization');
    expect(fetchSpy).not.toHaveBeenCalled();
    await expect(aepCachePartition(authStorage, inflow())).resolves.toBeUndefined();
  });

  it('disables catalog caching when the persisted AEP owner differs from the current user', async () => {
    const authStorage = new MemoryStorage();
    const storage = new AepStorage(authStorage, {
      platformOrigin: 'https://platform.example',
      userId: 'prior-user',
    });
    await storage.credentials().saveCredential({
      credential: {
        access_token: 'stored-token',
        credential_id: 'cred-1',
        expires_at: '2999-01-01T00:00:00.000Z',
        scopes: [],
        token_type: 'Bearer',
      },
      credentialId: 'cred-1',
      expiresAt: '2999-01-01T00:00:00.000Z',
      grantType: 'oauth-bearer',
      issuedAt: '2026-01-01T00:00:00.000Z',
      serviceDid: 'did:web:seller.test',
    });

    await expect(aepCachePartition(authStorage, inflow())).resolves.toBeUndefined();
  });

  it('leaves public ODP commands available when AEP storage is unavailable', async () => {
    await expect(aepCachePartition({} as never, inflow())).resolves.toBeUndefined();
  });
});

describe('AEP-aware read-only inspection probe', () => {
  it.each([
    ['MPP', mppCommands.runInspectCommand],
    ['x402', x402Commands.runInspectCommand],
  ] as const)('returns an actionable blocked %s command result without granting or paying', async (_name, run) => {
    const client = inflow();
    vi.spyOn(Object.getPrototypeOf(client.capabilities) as { has: () => Promise<boolean> }, 'has').mockResolvedValue(
      false,
    );
    vi.spyOn(client.user, 'retrieve').mockRejectedValue(new SecureStorageError('vault_locked', 'The vault is locked.'));
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/.well-known/aep'))
        return Promise.resolve(
          Response.json(API_KEY_INSPECT_DOCUMENT, { headers: { 'content-type': 'application/aep+json' } }),
        );
      if (url.endsWith('/openapi.json')) return Promise.resolve(Response.json(API_KEY_OPENAPI_DOCUMENT));
      throw new Error(`Unexpected request: ${url}`);
    });
    const result = await run(
      {
        ...context(),
        args: { url: 'https://seller.test/resource' },
        options: { header: [], method: 'GET' },
      },
      client,
      new MemoryStorage(),
    );
    expect(result).toMatchObject({ outcome: 'aep-authentication-required' });
    expect(fetch.mock.calls.map(([input]) => requestUrl(input))).toEqual([
      'https://seller.test/.well-known/aep',
      'https://seller.test/openapi.json',
    ]);
  });
  it('blocks inspection when credentials cannot be read without sending or granting credentials', async () => {
    const client = inflow();
    vi.spyOn(client.user, 'retrieve').mockRejectedValue(new SecureStorageError('vault_locked', 'The vault is locked.'));
    const fetch = vi.fn<typeof globalThis.fetch>((input) => {
      const url = requestUrl(input);
      if (url.endsWith('/.well-known/aep'))
        return Promise.resolve(
          Response.json(API_KEY_INSPECT_DOCUMENT, {
            headers: { 'content-type': 'application/aep+json' },
          }),
        );
      if (url.endsWith('/openapi.json')) return Promise.resolve(Response.json(API_KEY_OPENAPI_DOCUMENT));
      throw new Error(`Unexpected request: ${url}`);
    });
    const probe = createAepAwareInspectProbe({
      authStorage: new MemoryStorage(),
      context: context(),
      fetch,
      inflow: client,
      timeout: 30,
    });
    await expect(probe('https://seller.test/resource', { method: 'GET', headers: {} })).rejects.toMatchObject({
      blocked: { source: 'openapi', serviceDid: 'did:web:seller.test' },
    });
    expect(fetch.mock.calls.map(([input]) => requestUrl(input))).toEqual([
      'https://seller.test/.well-known/aep',
      'https://seller.test/openapi.json',
    ]);
  });

  it('rejects a challenge whose Service DID differs from same-origin Inspect before reading credentials', async () => {
    const authStorage = new MemoryStorage();
    const readState = vi.spyOn(authStorage, 'getAepState');
    const requests: Request[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>((input, init) => {
      const request = new Request(input, init);
      requests.push(request);
      const path = new URL(request.url).pathname;
      if (path === '/.well-known/aep')
        return Promise.resolve(
          Response.json(API_KEY_INSPECT_DOCUMENT, { headers: { 'content-type': 'application/aep+json' } }),
        );
      if (path === '/openapi.json') return Promise.resolve(Response.json({ openapi: '3.1.0', paths: {} }));
      return Promise.resolve(
        new Response(null, {
          status: 401,
          headers: {
            'WWW-Authenticate': 'AEP service_did="did:web:another.test", inspect="https://seller.test/.well-known/aep"',
          },
        }),
      );
    });
    const probe = createAepAwareInspectProbe({ authStorage, context: context(), fetch, inflow: inflow(), timeout: 30 });
    await expect(probe('https://seller.test/resource', { method: 'GET', headers: {} })).rejects.toThrow(
      'Service DID did not match Inspect',
    );
    expect(readState).not.toHaveBeenCalled();
    expect(requests.filter((request) => new URL(request.url).pathname === '/resource')).toHaveLength(1);
    expect(
      requests.every((request) => !request.headers.has('AEP-Authorization') && !request.headers.has('x-aep-api-key')),
    ).toBe(true);
  });

  describe.each([
    ['MPP', runMppInspectPipeline],
    ['x402', runInspectPipeline],
  ] as const)('%s challenge origins', (_protocol, runPipeline) => {
    it.each([
      ['different host', 'https://resource.test', 'https://seller.test', false],
      ['different port', 'https://seller.test:8443', 'https://seller.test', false],
      ['different scheme', 'http://localhost', 'https://localhost', false],
      ['same origin', 'https://seller.test', 'https://seller.test', true],
      ['equivalent origin', 'https://seller.test', 'https://SELLER.test:443', true],
    ] as const)('handles a challenge with %s', async (_case, resourceOrigin, inspectOrigin, accepted) => {
      const serviceDid = `did:web:${new URL(inspectOrigin).host.replace(':', '%3A')}`;
      const authStorage = new MemoryStorage();
      const storage = new AepStorage(authStorage, {
        platformOrigin: 'https://platform.example',
        userId: 'user-1',
      });
      await storage.credentials().saveCredential({
        credential: {
          api_key: 'stored-api-key',
          credential_id: 'cred-origin',
          expires_at: '2999-01-01T00:00:00.000Z',
          header: 'x-aep-api-key',
          scopes: [],
        },
        credentialId: 'cred-origin',
        expiresAt: '2999-01-01T00:00:00.000Z',
        grantType: 'api-key',
        issuedAt: '2026-01-01T00:00:00.000Z',
        serviceDid,
      });
      const readState = vi.spyOn(authStorage, 'getAepState');
      const receivedCredentials: Array<string | null> = [];
      const inspectedOrigins: string[] = [];
      const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation((input, init) => {
        const url = new URL(requestUrl(input));
        if (url.pathname === '/.well-known/aep') {
          inspectedOrigins.push(url.origin);
          if (url.origin !== new URL(inspectOrigin).origin) return Promise.resolve(new Response(null, { status: 404 }));
          return Promise.resolve(
            Response.json(
              { ...API_KEY_INSPECT_DOCUMENT, service: { did: serviceDid } },
              { headers: { 'content-type': 'application/aep+json' } },
            ),
          );
        }
        if (url.pathname === '/openapi.json') return Promise.resolve(Response.json({ openapi: '3.1.0', paths: {} }));
        expect(url.toString()).toBe(`${resourceOrigin}/resource`);
        const credential = new Headers(init?.headers).get('x-aep-api-key');
        receivedCredentials.push(credential);
        if (credential !== null) return Promise.resolve(new Response('available'));
        return Promise.resolve(
          new Response(null, {
            status: 401,
            headers: {
              'WWW-Authenticate': `AEP service_did="${serviceDid}", inspect="${inspectOrigin}/.well-known/aep"`,
            },
          }),
        );
      });
      const probe = createAepAwareInspectProbe({
        authStorage,
        context: context(),
        fetch,
        inflow: inflow(),
        timeout: 30,
      });
      const events: unknown[] = [];

      await runPipeline(
        { probe, probeOptions: { method: 'GET', headers: {} }, url: `${resourceOrigin}/resource` },
        (event) => events.push(event),
      );

      if (accepted) {
        expect(events).toEqual([expect.objectContaining({ type: 'no-payment' })]);
        expect(receivedCredentials).toEqual([null, 'stored-api-key']);
      } else {
        expect(events).toEqual([
          expect.objectContaining({ type: 'errored', message: 'AEP challenge Inspect URI changed origin.' }),
        ]);
        expect(receivedCredentials).toEqual([null]);
        expect(inspectedOrigins).toEqual([resourceOrigin]);
        expect(readState).not.toHaveBeenCalled();
      }
    });
  });

  it('passes through ordinary seller responses without AEP state', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = requestUrl(input);
      if (url === 'https://seller.test/.well-known/aep')
        return Promise.resolve(new Response('missing', { status: 404 }));
      expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
      return Promise.resolve(new Response('free', { headers: { 'content-type': 'text/plain' }, status: 200 }));
    });
    const probe = createAepAwareInspectProbe({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      timeout: 30,
    });

    const result = await probe('https://seller.test/resource', { data: '{}', method: 'POST', headers: {} });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(result.status).toBe(200);
    expect(result.contentType).toBe('text/plain');
    expect(Buffer.from(result.bytes).toString('utf8')).toBe('free');
  });

  it('returns a blocked inspection error when an AEP challenge has no reusable stored credential', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = requestUrl(input);
      if (url === 'https://seller.test/.well-known/aep') {
        return Promise.resolve(
          Response.json(INSPECT_DOCUMENT, { headers: { 'content-type': 'application/aep+json' } }),
        );
      }
      if (url === 'https://seller.test/openapi.json') {
        return Promise.resolve(Response.json({ openapi: '3.1.0', paths: {} }));
      }
      return Promise.resolve(
        new Response('aep required', {
          headers: {
            'WWW-Authenticate':
              'AEP service_did="did:web:seller.test", inspect="https://seller.test/.well-known/aep", reason="auth"',
          },
          status: 401,
        }),
      );
    });
    const probe = createAepAwareInspectProbe({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      timeout: 30,
    });

    await expect(probe('https://seller.test/resource', { method: 'GET', headers: {} })).rejects.toMatchObject({
      blocked: {
        method: 'GET',
        url: 'https://seller.test/resource',
        source: 'challenge',
        serviceDid: 'did:web:seller.test',
        serviceUrl: 'https://seller.test',
      },
    });
  });

  it.each([true, false])('uses a stored AEP credential to reveal payment terms (public cache: %s)', async (cache) => {
    const backing = new MemoryStorage();
    const authStorage = cache
      ? backing
      : new Proxy(backing, {
          has: (target, key) => key !== 'getDiscoveryDocuments' && Reflect.has(target, key),
        });
    const aepStorage = new AepStorage(authStorage, {
      platformOrigin: 'https://platform.example',
      userId: 'user-1',
    });
    await aepStorage.credentials().saveCredential({
      credential: {
        access_token: 'stored-token',
        credential_id: 'cred-1',
        expires_at: '2999-01-01T00:00:00.000Z',
        scopes: [],
        token_type: 'Bearer',
      },
      credentialId: 'cred-1',
      expiresAt: '2999-01-01T00:00:00.000Z',
      grantType: 'oauth-bearer',
      issuedAt: '2026-01-01T00:00:00.000Z',
      serviceDid: 'did:web:seller.test',
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = requestUrl(input);
      if (url === 'https://seller.test/.well-known/aep') {
        return Promise.resolve(
          Response.json(OAUTH_INSPECT_DOCUMENT, { headers: { 'content-type': 'application/aep+json' } }),
        );
      }
      if (url === 'https://seller.test/openapi.json') {
        return Promise.resolve(
          Response.json(
            { ...OAUTH_OPENAPI_DOCUMENT, paths: { '/resource': { post: {} } } },
            { headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      expect(new Headers(init?.headers).get('AEP-Authorization')).toBe('Bearer stored-token');
      expect(init?.body).toBe('{"query":"test"}');
      return Promise.resolve(new Response('payment required', { status: 402 }));
    });
    const probe = createAepAwareInspectProbe({
      authStorage,
      context: context(),
      inflow: inflow(),
      timeout: 30,
    });

    const result = await probe('https://seller.test/resource', {
      method: 'POST',
      headers: { 'X-Test': 'yes' },
      data: '{"query":"test"}',
    });

    expect(result.status).toBe(402);
    expect(fetchSpy.mock.calls.map(([input]) => requestUrl(input))).toEqual([
      'https://seller.test/.well-known/aep',
      'https://seller.test/openapi.json',
      ...(cache ? [] : ['https://seller.test/.well-known/aep']),
      'https://seller.test/resource',
    ]);
  });

  it('uses a stored API-key credential to reveal payment terms when OpenAPI requires AEP', async () => {
    const authStorage = new MemoryStorage();
    const aepStorage = new AepStorage(authStorage, {
      platformOrigin: 'https://platform.example',
      userId: 'user-1',
    });
    await aepStorage.credentials().saveCredential({
      credential: {
        api_key: 'stored-api-key',
        credential_id: 'cred-api-key',
        expires_at: '2999-01-01T00:00:00.000Z',
        header: 'x-aep-api-key',
        scopes: [],
      },
      credentialId: 'cred-api-key',
      expiresAt: '2999-01-01T00:00:00.000Z',
      grantType: 'api-key',
      issuedAt: '2026-01-01T00:00:00.000Z',
      serviceDid: 'did:web:seller.test',
    });
    await aepStorage.credentials().saveCredential({
      credential: {
        access_token: 'newer-but-incompatible',
        credential_id: 'cred-oauth',
        expires_at: '2999-01-01T00:00:00.000Z',
        scopes: [],
        token_type: 'Bearer',
      },
      credentialId: 'cred-oauth',
      expiresAt: '2999-01-01T00:00:00.000Z',
      grantType: 'oauth-bearer',
      issuedAt: '2026-02-01T00:00:00.000Z',
      serviceDid: 'did:web:seller.test',
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = requestUrl(input);
      if (url === 'https://seller.test/.well-known/aep') {
        return Promise.resolve(
          Response.json(API_KEY_INSPECT_DOCUMENT, { headers: { 'content-type': 'application/aep+json' } }),
        );
      }
      if (url === 'https://seller.test/openapi.json') {
        return Promise.resolve(
          Response.json(API_KEY_OPENAPI_DOCUMENT, { headers: { 'content-type': 'application/json' } }),
        );
      }
      expect(new Headers(init?.headers).get('x-aep-api-key')).toBe('stored-api-key');
      return Promise.resolve(new Response('payment required', { status: 402 }));
    });
    const probe = createAepAwareInspectProbe({
      authStorage,
      context: context(),
      inflow: inflow(),
      timeout: 30,
    });

    expect((await probe('https://seller.test/resource', { method: 'GET', headers: {} })).status).toBe(402);
  });

  it('reports a rejected stored credential as blocked AEP inspection', async () => {
    const authStorage = new MemoryStorage();
    const aepStorage = new AepStorage(authStorage, {
      platformOrigin: 'https://platform.example',
      userId: 'user-1',
    });
    await aepStorage.credentials().saveCredential({
      credential: {
        api_key: 'rejected-api-key',
        credential_id: 'cred-rejected',
        expires_at: '2999-01-01T00:00:00.000Z',
        header: 'x-aep-api-key',
        scopes: [],
      },
      credentialId: 'cred-rejected',
      expiresAt: '2999-01-01T00:00:00.000Z',
      grantType: 'api-key',
      issuedAt: '2026-01-01T00:00:00.000Z',
      serviceDid: 'did:web:seller.test',
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = requestUrl(input);
      if (url === 'https://seller.test/.well-known/aep') {
        return Promise.resolve(
          Response.json(API_KEY_INSPECT_DOCUMENT, { headers: { 'content-type': 'application/aep+json' } }),
        );
      }
      if (url === 'https://seller.test/openapi.json') {
        return Promise.resolve(
          Response.json(API_KEY_OPENAPI_DOCUMENT, { headers: { 'content-type': 'application/json' } }),
        );
      }
      return Promise.resolve(new Response('rejected', { status: 401 }));
    });
    const probe = createAepAwareInspectProbe({
      authStorage,
      context: context(),
      inflow: inflow(),
      timeout: 30,
    });

    try {
      await probe('https://seller.test/resource', { method: 'GET', headers: {} });
      expect.unreachable('Expected the rejected credential to block inspection.');
    } catch (error) {
      expect(error).toBeInstanceOf(PaymentInspectionBlockedError);
      if (!(error instanceof PaymentInspectionBlockedError)) throw error;
      expect(error.blocked.message).toContain('stored AEP credential was rejected');
      expect(error.blocked.source).toBe('openapi');
    }
  });

  it('rejects caller-supplied AEP carrier collisions before inspection', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const probe = createAepAwareInspectProbe({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      timeout: 30,
    });

    await expect(
      probe('https://seller.test/resource', { method: 'GET', headers: { 'AEP-Authorization': 'caller' } }),
    ).rejects.toMatchObject({ message: 'Header AEP-Authorization is controlled by AEP authentication.' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('CLI AEP approval resolver', () => {
  const identity: AgentServiceIdentity = {
    agentDid: 'did:web:agent.test:agents:one',
    identityKind: 'platform-hosted',
    serviceDid: 'did:web:service.test',
    signingAlgorithms: ['ES256'],
  };

  function resolverInput(
    continueSign: () => Promise<{ clientAssertion: string; status: 'completed' }>,
  ): Parameters<NonNullable<AepAgentOptions['pendingSignResolver']>>[0] {
    return {
      claims: {
        aud: 'did:web:service.test',
        exp: 1,
        iat: 1,
        iss: identity.agentDid,
        jti: 'jti-1',
        op: 'authenticate',
        sub: identity.agentDid,
      },
      continueSign,
      context: { command: 'authenticate', serviceDid: identity.serviceDid, signingAlgorithms: ['ES256'] },
      pending: { platformContext: { approval_id: 'approval-1' }, retryAfterSeconds: 0.001, status: 'pending' },
    };
  }

  it.each([false, true])(
    'cancels the active approval after a successful cancellation response (retry=%s)',
    async (retry) => {
      const cancelResponses = retry ? [503, 204] : [204];
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        if (requestUrl(input).endsWith('/cancel')) {
          const status = cancelResponses.shift();
          if (status === undefined) throw new Error('Unexpected cancellation request');
          return Promise.resolve(new Response(null, { status }));
        }
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (signal?.aborted === true) reject(new Error('Request aborted'));
          else signal?.addEventListener('abort', () => reject(new Error('Request aborted')), { once: true });
        });
      });
      const showPendingApproval = vi.fn<AuthenticationApprovalController['showPendingApproval']>(() => true);
      const clearPendingApproval = vi.fn();
      const options = createCliAepAgentOptions({
        approvalDisplay: { showPendingApproval, clearPendingApproval },
        authStorage: new MemoryStorage(),
        context: { ...context(), agent: false, formatExplicit: false },
        inflow: inflow(),
        interval: 0.001,
        timeout: 10,
      });
      const continueSign = vi.fn(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' as const }));
      const result = options.pendingSignResolver?.(resolverInput(continueSign));
      const rejected = Promise.resolve(result).catch((error: unknown) => mapAepRuntimeError(error));
      const approval = showPendingApproval.mock.calls[0]?.[0];
      if (approval === undefined) throw new Error('Approval display was not initialized');
      if (retry) {
        await expect(approval.cancel()).rejects.toThrow('Approval cancellation request failed.');
        expect(clearPendingApproval).not.toHaveBeenCalled();
      }
      await approval.cancel();
      expect(await rejected).toEqual({ code: 'APPROVAL_CANCELLED', message: 'The AEP approval was cancelled.' });
      expect(continueSign).not.toHaveBeenCalled();
      expect(clearPendingApproval).toHaveBeenCalledOnce();
      const cancellations = fetch.mock.calls.filter(([input]) => requestUrl(input).endsWith('/cancel'));
      expect(cancellations).toHaveLength(retry ? 2 : 1);
      for (const [, init] of cancellations) {
        expect(init?.method).toBe('POST');
        expect(new Headers(init?.headers).get('X-Test-Platform')).toBe('yes');
      }
      expect(approvalRendering.render).not.toHaveBeenCalled();
    },
  );

  it('passes the configured request transport to the AEP agent', () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      fetch,
      inflow: inflow(),
      timeout: 1,
    });

    expect(options.fetch).toBe(fetch);
  });

  it.each(['active', 'missing', 'failure'] as const)(
    'preserves the platform lookup for a %s identity without provisioning',
    async (state) => {
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const json = (value: unknown) =>
          Promise.resolve(Response.json(value, { headers: { 'content-type': 'application/aep+json' } }));
        if (url.origin === 'https://service.test') {
          expect(request.headers.has('X-Test-Platform')).toBe(false);
          if (url.pathname === '/.well-known/aep')
            return json({ ...API_KEY_INSPECT_DOCUMENT, service: { did: 'did:web:service.test' } });
          if (url.pathname === '/openapi.json') return Promise.resolve(Response.json(API_KEY_OPENAPI_DOCUMENT));
          if (url.pathname === '/aep/status') {
            expect(request.headers.get('authorization')).toBe('AEP test-assertion');
            return json({ status: 'active' });
          }
          if (url.pathname === '/aep/grant') {
            expect(request.method).toBe('POST');
            expect(request.headers.get('authorization')).toBe('AEP test-assertion');
            return json({
              credential_id: 'issued-key',
              api_key: 'service-key',
              header: 'x-aep-api-key',
              expires_at: '2999-01-01T00:00:00Z',
            });
          }
          expect(url.pathname).toBe('/resource');
          expect(request.headers.get('x-aep-api-key')).toBe('service-key');
          return Promise.resolve(new Response('accepted'));
        }
        if (url.pathname === '/identities/one/sign') {
          expect(request.method).toBe('POST');
          expect(request.headers.get('X-Test-Platform')).toBe('yes');
          return json({
            status: 'completed',
            client_assertion: 'test-assertion',
            agent_did: 'did:web:platform.example:agents:one',
            service_did: 'did:web:service.test',
            issued_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            jti: 'test',
          });
        }
        expect(request.method).toBe('GET');
        if (url.pathname === '/.well-known/aep-platform')
          return Promise.resolve(
            Response.json(
              {
                aep_version: '1.0',
                platform: { name: 'Platform', hosted_verification: false },
                http: { endpoint_base: '/aep' },
                identity: {
                  did_methods: ['did:web'],
                  did_url_template: 'https://platform.example/agents/{id}/did.json',
                },
                signing: { algorithms: ['ES256'], default_lifetime_seconds: '300' },
                endpoints: {
                  provision: '/provision',
                  list: '/list',
                  lifecycle: '/identities/{agent_identity_id}',
                  sign: '/identities/{agent_identity_id}/sign',
                },
              },
              { headers: { 'content-type': 'application/aep+json' } },
            ),
          );
        expect(url.pathname).toBe('/list');
        expect(request.headers.get('X-Test-Platform')).toBe('yes');
        expect(url.searchParams.get('service_did')).toBe('did:web:service.test');
        if (state === 'failure') return Promise.reject(new Error('Platform unavailable'));
        return Promise.resolve(
          Response.json(
            {
              count: state === 'missing' ? '0' : '1',
              total: state === 'missing' ? '0' : '1',
              data:
                state === 'missing'
                  ? []
                  : [
                      {
                        agent_did: 'did:web:platform.example:agents:one',
                        agent_identity_id: 'one',
                        service_did: 'did:web:service.test',
                        signing_algorithms: ['ES256'],
                        status: 'active',
                        created_at: '2026-01-01T00:00:00Z',
                        updated_at: '2026-01-01T00:00:00Z',
                        did_document_url: 'https://platform.example/agents/one/did.json',
                        key_id: 'one',
                      },
                    ],
            },
            { headers: { 'content-type': 'application/aep+json' } },
          ),
        );
      });
      const options = createCliAepAgentOptions({
        authStorage: new MemoryStorage(),
        context: context(),
        inflow: inflow(),
        timeout: 1,
      });
      const provider = options.identityProvider;
      if (!('findIdentityByServiceDid' in provider) || typeof provider.findIdentityByServiceDid !== 'function') {
        throw new Error('Platform identity lookup is missing');
      }
      // The shared options type omits the platform-specific method checked above.
      const platform = provider as PlatformIdentityProvider;
      const result: unknown = await Promise.resolve(platform.findIdentityByServiceDid('did:web:service.test')).catch(
        (error: unknown) => error,
      );
      if (state === 'failure') expect(result).toMatchObject({ message: 'Platform unavailable' });
      else if (state === 'missing') expect(result).toBeUndefined();
      else
        expect(result).toMatchObject({
          agentDid: 'did:web:platform.example:agents:one',
          identityKind: 'platform-hosted',
          serviceDid: 'did:web:service.test',
        });
      expect(fetch).toHaveBeenCalledTimes(2);
      const inspected = await inspectService({ serviceUrl: 'https://service.test' });
      const recovered: unknown = await Promise.resolve(
        provider.getOrCreateIdentity({
          inspect: inspected.document,
          serviceDid: 'did:web:service.test',
          serviceUrl: 'https://service.test',
        }),
      ).catch((error: unknown) => error);
      if (state === 'missing') expect(mapAepRuntimeError(recovered)).toMatchObject({ code: 'AEP_NOT_ENROLLED' });
      else if (state === 'failure') expect(recovered).toMatchObject({ message: 'Platform unavailable' });
      else expect(recovered).toEqual(result);
      if (state === 'active') {
        const input = { agentOptions: options, url: 'https://service.test/resource', grantType: 'api-key' };
        expect(await runAepFetch(input)).toMatchObject({
          status: 200,
          authentication: { outcome: 'authenticated', operation: 'grant' },
        });
        expect(await runAepFetch(input)).toMatchObject({
          status: 200,
          authentication: { outcome: 'authenticated', credentialId: 'issued-key' },
        });
        expect(await options.identityStore?.findByServiceDid('did:web:service.test')).toMatchObject({
          agentDid: 'did:web:platform.example:agents:one',
        });
        const paths = fetch.mock.calls.map(([input]) => new URL(requestUrl(input)).pathname);
        expect(paths.filter((path) => path === '/aep/grant')).toHaveLength(1);
        expect(paths).not.toContain('/aep/enroll');
        expect(paths).not.toContain('/provision');
      }
    },
  );

  it.each([undefined, 0.001])(
    'continues signing once Platform approval is approved (interval: %s)',
    async (interval) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ status: 'APPROVED' }));
      const options = createCliAepAgentOptions({
        authStorage: new MemoryStorage(),
        context: context(),
        inflow: inflow(),
        ...(interval === undefined ? {} : { interval }),
        trace: { markAuthenticated: vi.fn() },
        timeout: 1,
      });

      const result = await options.pendingSignResolver?.(
        resolverInput(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' })),
      );

      expect(result).toEqual({ clientAssertion: 'jwt', status: 'completed' });
      expect(globalThis.fetch).toHaveBeenCalledWith(
        new URL('/v1/approvals/approval-1', 'https://platform.example'),
        expect.objectContaining({
          headers: { 'X-Test-Platform': 'yes' },
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      );
    },
  );

  it('waits for signing completion even when approval is already approved', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(Response.json({ status: 'APPROVED' })));
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      interval: 0.001,
      timeout: 1,
    });
    const continueSign = vi
      .fn<Parameters<typeof resolverInput>[0]>()
      .mockResolvedValue({ clientAssertion: 'jwt', status: 'completed' });
    const input = resolverInput(continueSign);
    const retrySign = vi
      .fn<typeof input.continueSign>()
      .mockResolvedValueOnce(input.pending)
      .mockImplementationOnce(continueSign);
    await expect(options.pendingSignResolver?.({ ...input, continueSign: retrySign })).resolves.toEqual({
      clientAssertion: 'jwt',
      status: 'completed',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(retrySign).toHaveBeenCalledTimes(2);
    expect(continueSign).toHaveBeenCalledOnce();
  });

  it('lets an outer human payment view own the pending approval display', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ status: 'APPROVED' }));
    const showPendingApproval = vi.fn(() => true);
    const clearPendingApproval = vi.fn();
    const options = createCliAepAgentOptions({
      approvalDisplay: { clearPendingApproval, showPendingApproval },
      authStorage: new MemoryStorage(),
      context: {
        agent: false,
        error: (error: { code: string }): never => {
          throw new Error(error.code);
        },
        formatExplicit: false,
      },
      inflow: inflow(),
      interval: 0.001,
      timeout: 1,
    });

    const result = await options.pendingSignResolver?.(
      resolverInput(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' })),
    );

    expect(result).toEqual({ clientAssertion: 'jwt', status: 'completed' });
    expect(showPendingApproval).toHaveBeenCalledWith({
      approvalId: 'approval-1',
      approvalUrl: 'https://platform.example/approvals/approval-1/view/',
      cancel: expect.any(Function) as () => Promise<void>,
    });
    expect(clearPendingApproval).toHaveBeenCalledOnce();
  });

  it.each(['APPROVED', 'DECLINED', 'ERROR'])(
    'clears and unmounts its own human approval view after %s',
    async (status) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        status === 'ERROR' ? new Response('unavailable', { status: 503 }) : Response.json({ status }),
      );
      const options = createCliAepAgentOptions({
        authStorage: new MemoryStorage(),
        context: { ...context(), agent: false, formatExplicit: false },
        inflow: inflow(),
        interval: 0.001,
        timeout: 1,
      });
      const continueSign = vi.fn(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' as const }));
      const result = options.pendingSignResolver?.(resolverInput(continueSign));
      if (status === 'APPROVED') {
        await expect(result).resolves.toEqual({ clientAssertion: 'jwt', status: 'completed' });
        expect(continueSign).toHaveBeenCalledOnce();
      } else {
        await expect(result).rejects.toBeInstanceOf(Error);
        expect(continueSign).not.toHaveBeenCalled();
      }
      expect(approvalRendering.render).toHaveBeenCalledOnce();
      expect(approvalRendering.clear).toHaveBeenCalledOnce();
      expect(approvalRendering.unmount).toHaveBeenCalledOnce();
      expect(approvalRendering.clear.mock.invocationCallOrder[0]).toBeLessThan(
        approvalRendering.unmount.mock.invocationCallOrder[0] ?? 0,
      );
    },
  );

  it.each([undefined, []])('omits an absent or empty scope selection from grant context: %s', (requestedScopes) => {
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      timeout: 1,
    });
    expect(
      options.platformContextProvider?.({
        command: 'grant',
        grantType: 'api-key',
        identity,
        ...(requestedScopes === undefined ? {} : { requestedScopes }),
        serviceDid: identity.serviceDid,
      }),
    ).toEqual({ grant_type: 'api-key' });
  });

  it('maps declined approval to the stable AEP denial error', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ status: 'DECLINED' }));
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      interval: 0.001,
      timeout: 1,
    });

    let caught: unknown;
    try {
      await options.pendingSignResolver?.(
        resolverInput(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' })),
      );
    } catch (error) {
      caught = error;
    }

    expect(mapAepRuntimeError(caught)).toEqual({
      code: 'AEP_APPROVAL_DENIED',
      message: 'The InFlow approval was declined.',
    });
  });

  it.each([
    { status: 'DECLINED', httpStatus: 200, code: 'AEP_APPROVAL_DENIED' },
    { status: 'CANCELLED', httpStatus: 200, code: 'APPROVAL_CANCELLED' },
    { status: 'PENDING', httpStatus: 503, code: 'AEP_APPROVAL_SERVER_ERROR' },
    { status: 'PENDING', httpStatus: 200, code: 'AEP_APPROVAL_TIMEOUT' },
  ])('maps $code after the real SDK wraps the runtime approval error', async ({ status, httpStatus, code }) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(Response.json({ status }, { status: httpStatus })),
    );
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      interval: 0.001,
      timeout: code === 'AEP_APPROVAL_TIMEOUT' ? 0.02 : 2,
    });
    const signer = vi.fn(() =>
      Promise.resolve({
        status: 'pending' as const,
        platformContext: { approval_id: 'approval-1' },
        retryAfterSeconds: 1,
      }),
    );
    let caught: unknown;
    try {
      await signClientAssertion({
        agentDid: identity.agentDid,
        command: 'authenticate',
        resource: 'https://service.test/resource',
        serviceDid: identity.serviceDid,
        signer,
        ...(options.pendingSignResolver === undefined ? {} : { pendingSignResolver: options.pendingSignResolver }),
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AepPendingSignResolverError);
    expect(mapAepRuntimeError(caught)).toMatchObject({ code });
    expect(signer).toHaveBeenCalledOnce();
  });

  it('does not classify an unrelated SDK resolver failure as an approval rejection', () => {
    expect(
      mapAepRuntimeError(
        new AepPendingSignResolverError('Resolver failed.', 'resolver_failed', {
          cause: new Error('custom signer failed'),
        }),
      ),
    ).toBeUndefined();
  });

  it('maps cancelled approval to the stable cancellation error', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ status: 'CANCELLED' }));
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      interval: 0.001,
      timeout: 1,
    });

    let caught: unknown;
    try {
      await options.pendingSignResolver?.(
        resolverInput(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' })),
      );
    } catch (error) {
      caught = error;
    }

    expect(mapAepRuntimeError(caught)).toEqual({
      code: 'APPROVAL_CANCELLED',
      message: 'The AEP approval was cancelled.',
    });
  });

  it('maps approval polling exhaustion to the stable timeout error', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(Response.json({ status: 'PENDING' })));
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      interval: 0.001,
      timeout: 0.001,
    });

    let caught: unknown;
    try {
      await options.pendingSignResolver?.(
        resolverInput(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' })),
      );
    } catch (error) {
      caught = error;
    }

    expect(mapAepRuntimeError(caught)).toEqual({
      code: 'AEP_APPROVAL_TIMEOUT',
      message: 'The InFlow approval timed out and was cancelled.',
    });
  });

  it.each([204, 404, 503])('reports automatic authentication timeout cancellation: HTTP %s', async (status) => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((input) =>
        Promise.resolve(
          requestUrl(input).endsWith('/cancel') ? new Response(null, { status }) : Response.json({ status: 'PENDING' }),
        ),
      );
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      interval: 0.001,
      timeout: 0.005,
    });
    const continueSign = vi.fn(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' as const }));
    const result = await Promise.resolve(options.pendingSignResolver?.(resolverInput(continueSign))).catch(
      (error: unknown) => mapAepRuntimeError(error),
    );
    expect(result).toEqual({
      code: 'AEP_APPROVAL_TIMEOUT',
      message:
        status === 204
          ? 'The InFlow approval timed out and was cancelled.'
          : 'The InFlow approval timed out. Cancellation could not be confirmed. Check the approval in InFlow.',
    });
    expect(continueSign).not.toHaveBeenCalled();
    expect(fetch.mock.calls.filter(([input]) => requestUrl(input).endsWith('/cancel'))).toHaveLength(1);
  });

  it('aborts a stalled approval status request when the polling deadline expires', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (requestUrl(input).endsWith('/cancel')) return Promise.resolve(new Response(null, { status: 204 }));
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('request aborted')), { once: true });
      });
    });
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      interval: 1,
      timeout: 0.005,
    });

    let caught: unknown;
    try {
      await options.pendingSignResolver?.(
        resolverInput(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' })),
      );
    } catch (error) {
      caught = error;
    }

    expect(mapAepRuntimeError(caught)).toEqual({
      code: 'AEP_APPROVAL_TIMEOUT',
      message: 'The InFlow approval timed out and was cancelled.',
    });
  });

  it('builds grant platform context with requested scopes', () => {
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      timeout: 1,
    });

    expect(
      options.platformContextProvider?.({
        command: 'grant',
        grantType: 'oauth-bearer',
        identity,
        requestedScopes: ['read', 'write'],
        serviceDid: 'did:web:service.test',
      }),
    ).toEqual({ grant_type: 'oauth-bearer', requested_scopes: ['read', 'write'] });
    expect(
      options.platformContextProvider?.({
        command: 'authenticate',
        identity,
        serviceDid: 'did:web:service.test',
      }),
    ).toBeUndefined();
  });

  it('maps approval status request failures to the stable server error', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('nope', { status: 500 }));
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      interval: 0.001,
      timeout: 1,
    });

    let caught: unknown;
    try {
      await options.pendingSignResolver?.(
        resolverInput(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' })),
      );
    } catch (error) {
      caught = error;
    }

    expect(mapAepRuntimeError(caught)).toEqual({
      code: 'AEP_APPROVAL_SERVER_ERROR',
      message: 'The InFlow approval status request failed.',
      retryable: true,
    });
  });

  it('maps malformed approval status responses to the stable server error', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ state: 'APPROVED' }));
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      interval: 0.001,
      timeout: 1,
    });

    let caught: unknown;
    try {
      await options.pendingSignResolver?.(
        resolverInput(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' })),
      );
    } catch (error) {
      caught = error;
    }

    expect(mapAepRuntimeError(caught)).toMatchObject({ code: 'AEP_APPROVAL_SERVER_ERROR' });
  });

  it('rejects missing approval identifiers and invalid approval intervals', async () => {
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      interval: 0,
      timeout: 1,
    });

    await expect(
      options.pendingSignResolver?.({
        claims: {
          aud: 'did:web:service.test',
          exp: 1,
          iat: 1,
          iss: identity.agentDid,
          jti: 'jti-1',
          op: 'authenticate',
          sub: identity.agentDid,
        },
        continueSign: () => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' }),
        context: { command: 'authenticate', serviceDid: identity.serviceDid, signingAlgorithms: ['ES256'] },
        pending: { platformContext: {}, retryAfterSeconds: 1, status: 'pending' },
      }),
    ).rejects.toThrow('Platform Sign omitted the approval identifier.');
    await expect(
      options.pendingSignResolver?.(
        resolverInput(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' })),
      ),
    ).rejects.toThrow('Approval interval must be positive.');
  });

  it('maps an aborted approval wait to cancellation', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ status: 'PENDING' }));
    const controller = new AbortController();
    controller.abort();
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      interval: 0.001,
      timeout: 1,
    });

    let caught: unknown;
    try {
      await options.pendingSignResolver?.({
        ...resolverInput(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' })),
        signal: controller.signal,
      });
    } catch (error) {
      caught = error;
    }

    expect(mapAepRuntimeError(caught)).toMatchObject({ code: 'APPROVAL_CANCELLED' });
  });

  it('maps an abort while sleeping between approval polls to cancellation', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ status: 'PENDING' }));
    const controller = new AbortController();
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      interval: 0.1,
      timeout: 1,
    });
    setTimeout(() => controller.abort(), 0);

    let caught: unknown;
    try {
      await options.pendingSignResolver?.({
        ...resolverInput(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' })),
        signal: controller.signal,
      });
    } catch (error) {
      caught = error;
    }

    expect(mapAepRuntimeError(caught)).toMatchObject({ code: 'APPROVAL_CANCELLED' });
  });

  it('aborts a stalled approval status request when the caller cancels', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (requestUrl(input).endsWith('/cancel')) return Promise.resolve(new Response(null, { status: 204 }));
      return new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted === true) {
          reject(new Error('request aborted'));
          return;
        }
        init?.signal?.addEventListener('abort', () => reject(new Error('request aborted')), { once: true });
      });
    });
    const controller = new AbortController();
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      interval: 1,
      timeout: 1,
    });
    const pending = options.pendingSignResolver?.({
      ...resolverInput(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' })),
      signal: controller.signal,
    });

    controller.abort();

    let caught: unknown;
    try {
      await pending;
    } catch (error) {
      caught = error;
    }
    expect(mapAepRuntimeError(caught)).toMatchObject({ code: 'APPROVAL_CANCELLED' });
  });

  it('keeps the approval polling delay referenced while a command is waiting', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ status: 'PENDING' }));
    const controller = new AbortController();
    const originalSetTimeout = globalThis.setTimeout;
    let resolveTimer!: (timer: NodeJS.Timeout) => void;
    const timerScheduled = new Promise<NodeJS.Timeout>((resolve) => {
      resolveTimer = resolve;
    });
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback: () => void, milliseconds?: number) => {
      const timer = originalSetTimeout(callback, milliseconds);
      if (milliseconds === 10_000) resolveTimer(timer);
      return timer;
    });
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: inflow(),
      interval: 10,
      timeout: 30,
    });

    const result = options.pendingSignResolver?.({
      ...resolverInput(() => Promise.resolve({ clientAssertion: 'jwt', status: 'completed' })),
      signal: controller.signal,
    });
    const timer = await timerScheduled;

    expect(timer.hasRef()).toBe(true);
    controller.abort();
    await expect(result).rejects.toBeDefined();
  });

  it.each(['not_recognized', 'agent_identity_not_found'])('maps %s to enrollment guidance', (code) => {
    expect(
      mapAepRuntimeError(
        new AepCommandError('not recognized', 401, {
          code,
          status: 401,
          title: 'Not recognized',
          type: `urn:aep:error:${code}`,
        }),
      ),
    ).toEqual({
      code: 'AEP_NOT_ENROLLED',
      message: 'Not enrolled with this Service. Use `inflow aep enroll <service>` first.',
    });
  });
});

describe('CLI AEP persisted stores', () => {
  it.each([
    ['vault_not_initialized', 'VAULT_NOT_INITIALIZED'],
    ['secure_storage_secret_missing', 'secure_storage_secret_missing'],
    ['vault_locked', 'VAULT_LOCKED'],
    ['secure_storage_unavailable', 'secure_storage_unavailable'],
  ] as const)('preserves actionable storage errors: %s', (storageCode, code) => {
    expect(mapAepRuntimeError(new SecureStorageError(storageCode, 'Storage unavailable'))).toEqual({
      code,
      message: 'Storage unavailable',
    });
  });
  const credential: AgentCredentialRecord = {
    credential: {
      access_token: 'token',
      credential_id: 'cred-1',
      expires_at: '2999-01-01T00:00:00.000Z',
      scopes: [],
      token_type: 'Bearer',
    },
    credentialId: 'cred-1',
    expiresAt: '2999-01-01T00:00:00.000Z',
    grantType: 'oauth-bearer',
    issuedAt: '2026-01-01T00:00:00.000Z',
    serviceDid: 'did:web:service.test',
  };
  const identity: AgentServiceIdentity = {
    agentDid: 'did:web:agent.test',
    identityKind: 'platform-hosted',
    serviceDid: 'did:web:service.test',
    signingAlgorithms: ['ES256'],
  };

  it('persists credentials and identities through the shared runtime stores', async () => {
    const authStorage = new MemoryStorage();
    const trace = { count: 0, markAuthenticated: vi.fn(() => (trace.count += 1)) };
    const options = createCliAepAgentOptions({
      authStorage,
      context: context(),
      inflow: inflow(),
      timeout: 30,
      trace,
    });

    await options.credentialStore?.saveCredential(credential);
    expect(await options.credentialStore?.findCredential('did:web:service.test', 'cred-1')).toMatchObject({
      credentialId: 'cred-1',
    });
    expect(await options.credentialStore?.findUsableCredential('did:web:service.test')).toMatchObject({
      credentialId: 'cred-1',
    });
    expect(await options.credentialStore?.listCredentials('did:web:service.test')).toHaveLength(1);
    await options.credentialStore?.deleteCredential('did:web:service.test', 'cred-1');
    expect(await options.credentialStore?.listCredentials('did:web:service.test')).toHaveLength(0);

    await options.identityStore?.saveIdentity(identity);
    expect(await options.identityStore?.findByServiceDid('did:web:service.test')).toMatchObject({
      agentDid: 'did:web:agent.test',
    });
    expect(trace.markAuthenticated).toHaveBeenCalled();
  });

  it('reports unavailable AEP storage through the shared runtime stores', async () => {
    const options = createCliAepAgentOptions({
      authStorage: {} as never,
      context: context(),
      inflow: inflow(),
      timeout: 30,
    });

    await expect(options.credentialStore?.listCredentials('did:web:service.test')).rejects.toThrow(
      'AEP storage is unavailable.',
    );
  });

  it('does not reuse a cache partition when the current account cannot be verified', async () => {
    const authStorage = new MemoryStorage();
    const storage = new AepStorage(authStorage, { platformOrigin: 'https://platform.example', userId: 'user-1' });
    await storage.identities().saveIdentity(identity);
    const before = authStorage.getAepState();
    const client = inflow();
    vi.spyOn(client.user, 'retrieve').mockRejectedValue(new Error('Service unavailable'));
    await expect(aepCachePartition(authStorage, client)).resolves.toBeUndefined();
    expect(authStorage.getAepState()).toEqual(before);
  });

  it('persists and removes Inspect cache entries without treating public documents as authentication', async () => {
    const client = inflow();
    const retrieve = vi.spyOn(client.user, 'retrieve');
    const trace = { markAuthenticated: vi.fn() };
    const options = createCliAepAgentOptions({
      authStorage: new MemoryStorage(),
      context: context(),
      inflow: client,
      timeout: 30,
      trace,
    });
    const serviceUrl = 'https://service.test';
    const document = { ...INSPECT_DOCUMENT, service: { did: identity.serviceDid } };
    await options.inspectCache?.set(serviceUrl, {
      cachedAt: new Date().toISOString(),
      document,
      inspectUrl: new URL(`${serviceUrl}/.well-known/aep`),
      commandUrl: (command) => new URL(`/aep/${command}`, serviceUrl),
    });
    const cached = await options.inspectCache?.get(serviceUrl);
    expect(cached?.document).toEqual(document);
    expect(cached?.commandUrl('grant').toString()).toBe('https://service.test/aep/grant');
    await options.inspectCache?.delete(serviceUrl);
    expect(await options.inspectCache?.get(serviceUrl)).toBeUndefined();
    expect(trace.markAuthenticated).not.toHaveBeenCalled();
    expect(retrieve).toHaveBeenCalledOnce();
  });

  it('returns undefined for credential-only inspect headers when no stored credential exists', async () => {
    await expect(
      storedAepCredentialAuthenticationHeaders(
        {
          authStorage: new MemoryStorage(),
          context: context(),
          inflow: inflow(),
          timeout: 30,
        },
        {
          commandUrl: (command: string) => new URL(`https://service.test/aep/${command}`),
          document: {
            aep_version: '1.0',
            bindings: { supported: ['http'] },
            commands: { supported: ['inspect'] },
            core: { signing_algorithms: ['ES256'] },
            http: { endpoint_base: '/aep' },
            identity: { methods: ['did:web'] },
            service: { did: 'did:web:service.test' },
          },
          finalUrl: new URL('https://service.test/.well-known/aep'),
          inspectUrl: new URL('https://service.test/.well-known/aep'),
        },
      ),
    ).resolves.toBeUndefined();
  });

  it('selects the newest permitted credential with a stable identifier tie-break without granting', async () => {
    const authStorage = new MemoryStorage();
    const storage = new AepStorage(authStorage, { platformOrigin: 'https://platform.example', userId: 'user-1' });
    for (const [id, issuedAt] of [
      ['older', '2025-01-01T00:00:00.000Z'],
      ['new-a', '2026-01-01T00:00:00.000Z'],
      ['new-z', '2026-01-01T00:00:00.000Z'],
    ]) {
      if (id === undefined || issuedAt === undefined) throw new Error('Invalid test credential');
      await storage.credentials().saveCredential({
        ...credential,
        credentialId: id,
        issuedAt,
        credential: { ...credential.credential, credential_id: id, access_token: id },
      });
    }
    const document = { ...OAUTH_INSPECT_DOCUMENT, service: { did: identity.serviceDid } };
    const fetch = vi.fn<typeof globalThis.fetch>((input) => {
      expect(requestUrl(input)).toBe('https://service.test/.well-known/aep');
      return Promise.resolve(Response.json(document, { headers: { 'content-type': 'application/aep+json' } }));
    });
    const headers = await storedAepCredentialAuthenticationHeaders(
      { authStorage, context: context(), inflow: inflow(), timeout: 30, fetch },
      {
        commandUrl: (command: string) => new URL(`https://service.test/aep/${command}`),
        document,
        finalUrl: new URL('https://service.test/.well-known/aep'),
        inspectUrl: new URL('https://service.test/.well-known/aep'),
      },
    );
    expect(headers).toEqual({ 'AEP-Authorization': 'Bearer new-z' });
    expect(fetch).toHaveBeenCalledOnce();
  });
});
