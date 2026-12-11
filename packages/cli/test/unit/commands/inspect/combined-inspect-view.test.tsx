import { encode, type MppChallenge, renderChallengeHeader } from '@inflowpayai/mpp';
import type { ServiceInspection } from '@inflowpayai/inflow-core';
import { decodePaymentRequiredHeader, encodePaymentRequiredHeader } from '@inflowpayai/x402/http';
import { render } from 'ink-testing-library';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CombinedInspectView } from '../../../../src/commands/inspect/combined-inspect-view.js';
import { supportsLinkCharge } from '../../../../src/commands/mpp/link-payment.js';

const URL = 'https://seller.test/api';

const odpInspect = {
  capabilities: {
    enrollment: [{ name: 'aep' }],
    operations: [{ authentication: 'not-required', name: 'list-offerings' }],
    payments: [
      { authentication: 'required', name: 'mpp' },
      { authentication: 'required', name: 'x402' },
    ],
    trust: [],
  },
  document: {
    description: 'Plant store',
    http: { endpoint_base: '/odp' },
    language: 'en',
    localizations: ['en'],
    mcp: [
      {
        description: 'Browse the plant catalog.',
        name: 'Storefront',
        type: 'streamable-http',
        url: '/mcp',
      },
    ],
    name: 'Indica Flowers',
    odp_version: '1.0',
    operations: [{ authentication: 'not-required', name: 'list-offerings' }],
    protocols: {
      enrollment: [{ name: 'aep' }],
      payments: [
        { authentication: 'required', name: 'mpp' },
        { authentication: 'required', name: 'x402' },
      ],
    },
  },
  finalUrl: new globalThis.URL('https://seller.test/.well-known/odp'),
  freshness: 'fetched',
  requestedUrl: new globalThis.URL('https://seller.test/.well-known/odp'),
  serviceOrigin: 'https://seller.test',
} satisfies ServiceInspection;

afterEach(() => {
  vi.restoreAllMocks();
});

function mppHeader(method = 'inflow', subscription = false, stripePaymentMethodTypes = ['card', 'link']): string {
  const request =
    method === 'tempo'
      ? {
          amount: '10000',
          currency: '0x20c0000000000000000000000000000000000000',
          methodDetails: { chainId: 42431, feePayer: false, supportedModes: ['pull'] },
          recipient: '0x61d64bdb13debd1844defecd45cf737403de9813',
        }
      : {
          amount: method === 'stripe' ? '100' : '0.10',
          currency: method === 'stripe' ? 'usd' : 'USDC',
          methodDetails:
            method === 'stripe'
              ? { networkId: 'profile_seller', paymentMethodTypes: stripePaymentMethodTypes }
              : { rail: 'balance' },
          ...(subscription ? { periodCount: 1, periodUnit: 'month', subscriptionExpires: '2999-12-31T00:00:00Z' } : {}),
        };
  const challenge: MppChallenge = {
    id: `chal-${method}`,
    realm: method === 'stripe' ? 'seller.test' : 'mpp.test',
    method,
    intent: subscription ? 'subscription' : 'charge',
    request: encode(request),
    expires: '2999-01-01T00:00:00Z',
  };
  return renderChallengeHeader(challenge);
}

function x402Header(): string {
  return encodePaymentRequiredHeader({
    x402Version: 2,
    resource: { url: URL, mimeType: 'application/json' },
    accepts: [
      {
        scheme: 'exact',
        network: 'eip155:84532',
        amount: '10000',
        payTo: '0xabc',
        maxTimeoutSeconds: 300,
        asset: '0xUSDCcontractaddress0000000000000000000000',
        extra: { name: 'USDC' },
      },
    ],
  });
}

function renderView() {
  return render(
    <CombinedInspectView
      url={URL}
      method="GET"
      deps={{
        probeOptions: { method: 'GET', headers: {} },
        url: URL,
        supportsAdditionalMppChallenge: (offer) => supportsLinkCharge(offer, URL),
      }}
      onComplete={vi.fn()}
    />,
  );
}

function renderAepView() {
  return render(
    <CombinedInspectView
      url={URL}
      method="GET"
      deps={{
        inspectAep: () =>
          Promise.resolve({
            commandUrl: (command: string) => new globalThis.URL(`https://seller.test/aep/${command}`),
            document: {
              aep_version: '1.0',
              bindings: { supported: ['http'] },
              commands: { supported: ['inspect', 'enroll', 'status'] },
              core: { signing_algorithms: ['ES256'] },
              http: { endpoint_base: '/aep' },
              identity: { methods: ['did:web'] },
              service: { did: 'did:web:service.test' },
            },
            finalUrl: new globalThis.URL('https://seller.test/.well-known/aep'),
            inspectUrl: new globalThis.URL('https://seller.test/.well-known/aep'),
          }),
        probeOptions: { method: 'GET', headers: {} },
        url: URL,
      }}
      onComplete={vi.fn()}
    />,
  );
}

function renderOpenApiAepView(authenticated = false, state: 'required' | 'public' = 'required') {
  return render(
    <CombinedInspectView
      url={URL}
      method="GET"
      deps={{
        ...(authenticated
          ? {
              authenticatedProbe: () =>
                Promise.resolve({
                  bytes: new Uint8Array(),
                  contentType: undefined,
                  headers: new Headers(),
                  status: 200,
                }),
            }
          : {}),
        inspectAep: () =>
          Promise.resolve({
            commandUrl: (command: string) => new globalThis.URL(`https://seller.test/aep/${command}`),
            document: {
              aep_version: '1.0',
              bindings: { supported: ['http'] },
              commands: { supported: ['inspect', 'status'] },
              core: { signing_algorithms: ['ES256'] },
              http: { endpoint_base: '/aep' },
              identity: { methods: ['did:web'] },
              service: { did: 'did:web:service.test' },
            },
            finalUrl: new globalThis.URL('https://seller.test/.well-known/aep'),
            inspectUrl: new globalThis.URL('https://seller.test/.well-known/aep'),
          }),
        inspectAepPolicy: () =>
          Promise.resolve({
            freshness: 'fresh',
            matchedOperation: { method: 'GET', pathTemplate: '/api' },
            methods: state === 'required' ? ['aep-jwt'] : [],
            source: 'openapi',
            state,
          }),
        probeOptions: { method: 'GET', headers: {} },
        url: URL,
      }}
      onComplete={vi.fn()}
    />,
  );
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
}

describe('CombinedInspectView', () => {
  it('renders the catalog and payment requirement together after discovering an ODP Service', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 402, headers: { 'WWW-Authenticate': mppHeader() } }),
    );
    const view = render(
      <CombinedInspectView
        url={URL}
        method="GET"
        deps={{
          url: URL,
          probeOptions: { method: 'GET', headers: {} },
          inspectOdp: () => Promise.resolve(odpInspect),
        }}
        onComplete={vi.fn()}
      />,
    );
    try {
      await vi.waitFor(() => expect(view.lastFrame()).toContain('Indica Flowers'));
      expect(view.lastFrame()).toContain('USDC');
      expect(view.lastFrame()).toContain('list-offerings');
      expect(view.lastFrame()).toContain('Storefront');
    } finally {
      view.unmount();
    }
  });
  it('shows public OpenAPI policy and the live payment requirement as separate facts', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(null, {
        status: 402,
        headers: { 'WWW-Authenticate': mppHeader() },
      }),
    );
    const view = renderOpenApiAepView(false, 'public');
    try {
      await vi.waitFor(() => expect(view.lastFrame()).toContain('── MPP ──'));
      expect(view.lastFrame()).toContain('not required');
      expect(view.lastFrame()).toContain('did:web:service.test');
      expect(view.lastFrame()).toContain('USDC');
      expect(fetch).toHaveBeenCalledOnce();
      expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).has('Authorization')).toBe(false);
    } finally {
      view.unmount();
    }
  });

  it.each([{ 'WWW-Authenticate': 'Payment invalid' }, { 'PAYMENT-REQUIRED': 'invalid' }])(
    'explains malformed payment headers without showing usable payment offers: %j',
    async (headers) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 402, headers }));
      const view = renderView();
      try {
        await vi.waitFor(() => expect(view.lastFrame()).toContain('header present but undecodable'));
        expect(view.lastFrame()).toContain('Challenge could not be decoded');
        expect(view.lastFrame()).not.toContain('Payment required; unsupported method');
      } finally {
        view.unmount();
      }
    },
  );

  it('distinguishes a live authentication challenge from unavailable AEP metadata', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('', {
        status: 401,
        headers: { 'WWW-Authenticate': 'AEP reason="authentication_required"' },
      }),
    );
    const view = renderView();
    try {
      await vi.waitFor(() => expect(view.lastFrame()).toContain('AEP_INSPECT_UNAVAILABLE'));
      expect(view.lastFrame()).toContain('Detected; inspection failed');
      expect(view.lastFrame()).toContain('Authentication required');
      expect(view.lastFrame()).toContain('AEP challenge, HTTP 401');
    } finally {
      view.unmount();
    }
  });

  it('renders multiple independently payable MPP challenges and x402 offers', async () => {
    const payment = decodePaymentRequiredHeader(x402Header());
    const first = payment.accepts[0];
    if (first === undefined) throw new Error('Expected a payment offer.');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('', {
        status: 402,
        headers: {
          'WWW-Authenticate': `${mppHeader()}, ${mppHeader('tempo')}`,
          'PAYMENT-REQUIRED': encodePaymentRequiredHeader({
            ...payment,
            accepts: [first, { ...first, amount: '20000' }],
          }),
        },
      }),
    );
    const view = renderView();
    try {
      await vi.waitFor(() => expect(view.lastFrame()).toContain('2 challenges'));
      expect(view.lastFrame()).toContain('2 accepts');
      expect(view.lastFrame()).toContain('20000');
      expect(view.lastFrame()).toContain('tempo');
      expect(view.lastFrame()).toContain('inflow');
    } finally {
      view.unmount();
    }
  });

  it('renders CARD dollars from its minor-unit wire challenge', async () => {
    const card = renderChallengeHeader({
      id: 'card-price',
      realm: 'mpp.test',
      method: 'card',
      intent: 'charge',
      request: encode({ amount: '100', currency: 'usd' }),
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, {
        status: 402,
        headers: { 'WWW-Authenticate': card },
      }),
    );
    const view = renderView();
    try {
      await vi.waitFor(() => expect(view.lastFrame()).toContain('1.00'));
      expect(view.lastFrame()).toContain('USD');
      expect(view.lastFrame()).not.toContain('cents');
      expect(view.lastFrame()).not.toContain('usd');
    } finally {
      view.unmount();
    }
  });

  it.each(['upto', 'GatewayWalletBatched'])('explains filtered %s offers while retaining MPP', async (unsupported) => {
    const document = decodePaymentRequiredHeader(x402Header());
    const header = encodePaymentRequiredHeader({
      ...document,
      accepts: document.accepts.map((offer) =>
        unsupported === 'upto' ? { ...offer, scheme: 'upto' } : { ...offer, extra: { name: unsupported } },
      ),
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('', {
        status: 402,
        headers: { 'PAYMENT-REQUIRED': header, 'WWW-Authenticate': mppHeader() },
      }),
    );
    const view = renderView();
    await vi.waitFor(() =>
      expect(view.lastFrame()).toContain(unsupported === 'upto' ? 'Permit2 or upto payments' : 'Circle Gateway'),
    );
    expect(view.lastFrame()).toContain(unsupported === 'upto' ? 'cannot authorize' : 'not supported');
    expect(view.lastFrame()).toContain('── MPP ──');
    view.unmount();
  });

  it('renders definitive OpenAPI AEP policy without waiting for a resource probe', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { lastFrame, unmount } = renderOpenApiAepView();
    await settle();
    const frame = lastFrame() ?? '';
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(frame).toContain('authentication required');
    expect(frame).toContain('Resource path');
    expect(frame).toContain('/api');
    expect(frame).toContain('aep-jwt');
    expect(frame).not.toContain('Policy freshness');
    unmount();
  });

  it('summarizes OpenAPI authentication after an authenticated resource probe', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { lastFrame, unmount } = renderOpenApiAepView(true);
    await settle();
    const frame = lastFrame() ?? '';
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(frame).toContain('Authentication required');
    expect(frame).toContain('AEP OpenAPI, HTTP 200');
    expect(frame).toContain('No live challenge');
    unmount();
  });

  it('renders AEP before MPP and x402 when authentication is required', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('authentication required', {
        status: 401,
        headers: { 'WWW-Authenticate': 'AEP reason="not_recognized"' },
      }),
    );
    const { lastFrame, unmount } = renderAepView();
    await settle();
    const frame = lastFrame() ?? '';
    expect(frame).not.toContain('detected:');
    expect(frame).toContain('Service DID');
    expect(frame).toContain('did:web:service.test');
    expect(frame).not.toContain('── MPP ──');
    expect(frame).not.toContain('── x402 ──');
    unmount();
  });

  it('renders supported payment sections and triage columns', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('payment required', {
        status: 402,
        headers: { 'WWW-Authenticate': mppHeader(), 'PAYMENT-REQUIRED': x402Header() },
      }),
    );
    const { lastFrame, unmount } = renderView();
    await settle();
    const frame = lastFrame() ?? '';
    expect(frame).not.toContain('detected:');
    expect(frame).toContain('Capability summary');
    expect(frame).toContain('Catalog unavailable');
    expect(frame).not.toContain('── ODP ──');
    expect(frame).not.toContain('Payment offers');
    const sections = frame.match(/── x402 ──([\s\S]+)── MPP ──([\s\S]+)/);
    expect(sections?.[1]).toMatch(/Scheme\s+Network\s+Amount\s+Asset/);
    expect(sections?.[1]).toContain('eip155:84532');
    expect(sections?.[1]).toContain('0xUSDCcontractaddress0000000000000000000000');
    expect(sections?.[2]).toMatch(/Method\s+Intent\s+Amount\s+Currency\s+Rail/);
    expect(sections?.[2]).toContain('USDC');
    expect(frame).not.toContain('Full detail:');
    unmount();
  });

  it('renders recurring terms in the combined MPP section', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('payment required', {
        status: 402,
        headers: { 'WWW-Authenticate': mppHeader('inflow', true) },
      }),
    );
    const { lastFrame, unmount } = renderView();
    await settle();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('subscription');
    expect(frame).toContain('Subscription option 1');
    expect(frame).toContain('Billing frequency');
    expect(frame).toContain('Every month');
    expect(frame).toContain('Subscription ends');
    expect(frame).toContain('2999-12-31T00:00:00Z');
    unmount();
  });

  it('hides the absent payment detail section (x402-only)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('payment required', { status: 402, headers: { 'PAYMENT-REQUIRED': x402Header() } }),
    );
    const { lastFrame, unmount } = renderView();
    await settle();
    const frame = lastFrame() ?? '';
    expect(frame).not.toContain('detected:');
    expect(frame).not.toContain('── MPP ──');
    expect(frame).toContain('── x402 ──');
    unmount();
  });

  it('shows Tempo as an MPP challenge', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('payment required', { status: 402, headers: { 'WWW-Authenticate': mppHeader('tempo') } }),
    );
    const { lastFrame, unmount } = renderView();
    await settle();
    const frame = lastFrame() ?? '';
    expect(frame).not.toContain('detected:');
    expect(frame).toContain('tempo');
    // Raw wire amount — the CLI does not translate base units to a decimal.
    expect(frame).toContain('10000');
    unmount();
  });

  it('shows an unsupported Stripe offer in the MPP section and capability summary', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('payment required', {
        status: 402,
        headers: { 'WWW-Authenticate': mppHeader('stripe', false, ['link']) },
      }),
    );
    const { lastFrame, unmount } = renderView();
    await settle();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('Payment required; unsupported method');
    expect(frame).toMatch(/── MPP ──[^\n]+1 challenge[\s\S]+stripe\s+charge[^\n]+link/);
    unmount();
  });

  it('shows a supported Stripe-only challenge as payable', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('payment required', { status: 402, headers: { 'WWW-Authenticate': mppHeader('stripe') } }),
    );
    const { lastFrame, unmount } = renderView();
    await settle();
    const frame = lastFrame() ?? '';
    expect(frame).not.toContain('detected:');
    expect(frame).toMatch(/stripe\s+charge[^\n]+card, link/);
    expect(frame).toContain('Seller accepts');
    expect(frame).not.toContain('CLI support');
    expect(frame).not.toContain('Link CLI');
    unmount();
  });

  it('shows Stripe support and seller payment types alongside x402', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('payment required', {
        status: 402,
        headers: { 'WWW-Authenticate': mppHeader('stripe'), 'PAYMENT-REQUIRED': x402Header() },
      }),
    );
    const { lastFrame, unmount } = renderView();
    await settle();
    const frame = lastFrame() ?? '';
    expect(frame).toMatch(/── x402 ──[\s\S]+── MPP ──[\s\S]+stripe\s+charge[^\n]+card, link/);
    expect(frame).not.toContain('CLI support');
    unmount();
  });

  it('hides all absent detail sections on a 402 with neither header', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('nope', { status: 402 }));
    const { lastFrame, unmount } = renderView();
    await settle();
    const frame = lastFrame() ?? '';
    expect(frame).not.toContain('detected:');
    expect(frame).not.toContain('── ODP ──');
    expect(frame).not.toContain('── AEP ──');
    expect(frame).not.toContain('── MPP ──');
    expect(frame).not.toContain('── x402 ──');
    unmount();
  });

  it('renders the no-payment branch on a 2xx probe', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('hello', { status: 200, headers: { 'content-type': 'text/plain' } }),
    );
    const { lastFrame, unmount } = renderView();
    await settle();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('HTTP requirements');
    expect(frame).toContain('Capability summary');
    expect(frame).toContain('ODP');
    expect(frame).toContain('Service capability');
    expect(frame).toContain('Current request');
    expect(frame).toContain('Payment not required');
    expect(frame).not.toContain('── AEP ──');
    expect(frame).not.toContain('── ODP ──');
    expect(frame).not.toContain('HTTP response');
    expect(frame).not.toContain('Response size');
    expect(frame).not.toContain('Seller accepted without payment');
    unmount();
  });

  it('distinguishes ODP payment support from a public resource', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('hello', { status: 200 }));
    const { lastFrame, unmount } = render(
      <CombinedInspectView
        url={URL}
        method="GET"
        deps={{
          inspectOdp: () => Promise.resolve(odpInspect),
          probeOptions: { method: 'GET', headers: {} },
          url: URL,
        }}
        onComplete={vi.fn()}
      />,
    );
    await settle();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('MPP');
    expect(frame).toContain('x402');
    expect(frame).toContain('Supported');
    expect(frame).toContain('Payment not required');
    expect(frame).toContain('ODP, HTTP 200');
    expect(frame).toContain('MCP endpoints');
    expect(frame).toContain('https://seller.test/mcp');
    unmount();
  });

  it('renders discovered AEP metadata when OpenAPI cannot classify the resource', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('hello', { status: 200 }));
    const { lastFrame, unmount } = render(
      <CombinedInspectView
        url={URL}
        method="GET"
        deps={{
          inspectAep: () =>
            Promise.resolve({
              commandUrl: (command: string) => new globalThis.URL(`https://seller.test/aep/${command}`),
              document: {
                aep_version: '1.0',
                bindings: { supported: ['http'] },
                commands: { supported: ['inspect', 'enroll', 'status'] },
                core: { signing_algorithms: ['ES256'] },
                http: { endpoint_base: '/aep' },
                identity: { methods: ['did:web'] },
                service: { did: 'did:web:service.test' },
              },
              finalUrl: new globalThis.URL('https://seller.test/.well-known/aep'),
              inspectUrl: new globalThis.URL('https://seller.test/.well-known/aep'),
            }),
          inspectAepPolicy: () =>
            Promise.resolve({ freshness: 'fresh', methods: [], source: 'openapi', state: 'fallback' }),
          probeOptions: { method: 'GET', headers: {} },
          url: URL,
        }}
        onComplete={vi.fn()}
      />,
    );
    await settle();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('available; authentication not required for this URL');
    expect(frame).toContain('AEP, HTTP 200');
    expect(frame).toContain('did:web:service.test');
    unmount();
  });

  it('reports an ODP inspection error without hiding the resource probe result', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('hello', { status: 200 }));
    const inspectionFailure = Object.assign(new Error('invalid ODP document'), {
      code: 'validation_failed',
      status: 500,
    });
    const { lastFrame, unmount } = render(
      <CombinedInspectView
        url={URL}
        method="GET"
        deps={{
          inspectOdp: () => Promise.reject(inspectionFailure),
          probeOptions: { method: 'GET', headers: {} },
          url: URL,
        }}
        onComplete={vi.fn()}
      />,
    );
    await settle();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('inspection failed (validation_failed)');
    expect(frame).toContain('invalid ODP document');
    expect(frame).toContain('Payment not required');
    unmount();
  });

  it('renders the probe error branch with code + message', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('server error', { status: 503 }));
    const { lastFrame, unmount } = renderView();
    await settle();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('UNEXPECTED_PROBE_STATUS');
    expect(frame).toContain('503');
    unmount();
  });
});
