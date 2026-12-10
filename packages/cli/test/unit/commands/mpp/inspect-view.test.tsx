import { encode, type MppChallenge, renderChallengeHeader } from '@inflowpayai/mpp';
import { PaymentInspectionBlockedError } from '@inflowpayai/inflow-core';
import { render } from 'ink-testing-library';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import React from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildBlockedFrame, buildChallengesFrame, InspectView } from '../../../../src/commands/mpp/inspect.js';
import { supportsLinkCharge } from '../../../../src/commands/mpp/link-payment.js';

const SELLER = 'https://seller.test/api';
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function challenge(): MppChallenge {
  return {
    id: 'chal-1',
    realm: 'mpp.test',
    method: 'inflow',
    intent: 'charge',
    request: encode({ amount: '10', currency: 'USDC', methodDetails: { rail: 'balance' } }),
  };
}

describe('InspectView', () => {
  it('renders CARD wire cents as dollars from the HTTP challenge', async () => {
    const offered = { ...challenge(), method: 'card', request: encode({ amount: '100', currency: 'usd' }) };
    server.use(
      http.get(
        SELLER,
        () =>
          new HttpResponse(null, {
            status: 402,
            headers: { 'WWW-Authenticate': renderChallengeHeader(offered) },
          }),
      ),
    );
    const onComplete = vi.fn();
    const view = render(
      <InspectView
        url={SELLER}
        method="GET"
        deps={{ url: SELLER, probeOptions: { method: 'GET', headers: {} } }}
        onComplete={onComplete}
      />,
    );
    try {
      await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
      expect(view.lastFrame()).toContain('1.00');
      expect(view.lastFrame()).toContain('USD');
      expect(view.lastFrame()).not.toContain('cents');
      expect(view.lastFrame()).not.toContain('usd');
    } finally {
      view.unmount();
    }
  });

  it('renders an authentication block without optional Service metadata', async () => {
    const onComplete = vi.fn();
    const view = render(
      <InspectView
        url={SELLER}
        method="GET"
        deps={{
          url: SELLER,
          probeOptions: { method: 'GET', headers: {} },
          probe: () =>
            Promise.reject(
              new PaymentInspectionBlockedError({
                method: 'GET',
                url: SELLER,
                source: 'challenge',
                message: 'Authentication required.',
              }),
            ),
        }}
        onComplete={onComplete}
      />,
    );
    try {
      await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
      expect(view.lastFrame()).toContain('Authentication required.');
      expect(view.lastFrame()).not.toContain('Service:');
      expect(view.lastFrame()).not.toContain('DID:');
    } finally {
      view.unmount();
    }
  });

  it('renders every advertised challenge when the seller offers multiple options', async () => {
    server.use(
      http.get(
        SELLER,
        () =>
          new HttpResponse(null, {
            status: 402,
            headers: {
              'WWW-Authenticate': [
                renderChallengeHeader(challenge()),
                renderChallengeHeader({
                  ...challenge(),
                  id: 'chal-2',
                  method: 'stripe',
                  realm: 'seller.test',
                  request: encode({
                    amount: '100',
                    currency: 'usd',
                    methodDetails: { networkId: 'profile_seller', paymentMethodTypes: ['card', 'link'] },
                  }),
                }),
              ].join(', '),
            },
          }),
      ),
    );
    const onComplete = vi.fn();
    const view = render(
      <InspectView
        url={SELLER}
        method="GET"
        deps={{
          url: SELLER,
          probeOptions: { method: 'GET', headers: {} },
          supportsAdditionalChallenge: (offer) => supportsLinkCharge(offer, SELLER),
        }}
        onComplete={onComplete}
      />,
    );
    try {
      await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
      expect(view.lastFrame()).toContain('2 challenges');
      expect(view.lastFrame()).toContain('USDC');
      expect(view.lastFrame()).toMatch(/stripe\s+charge[^\n]+card, link/);
      expect(view.lastFrame()).toContain('Seller accepts');
      expect(view.lastFrame()).not.toContain('CLI support');
      expect(view.lastFrame()).not.toContain('Link CLI');
      expect(view.lastFrame()).toContain('card, link');
    } finally {
      view.unmount();
    }
  });
  it('renders the challenge table for a 402', async () => {
    server.use(
      http.get(
        SELLER,
        () =>
          new HttpResponse(null, { status: 402, headers: { 'WWW-Authenticate': renderChallengeHeader(challenge()) } }),
      ),
    );
    const { lastFrame, unmount } = render(
      <InspectView
        url={SELLER}
        method="GET"
        deps={{ url: SELLER, probeOptions: { method: 'GET', headers: {} } }}
        onComplete={vi.fn()}
      />,
    );
    await new Promise((r) => setTimeout(r, 80));
    const frame = lastFrame() ?? '';
    expect(frame).toContain('USDC');
    expect(frame).toContain('charge');
    unmount();
  });

  it('renders recurring terms for a subscription challenge', async () => {
    const subscription = {
      ...challenge(),
      intent: 'subscription' as const,
      request: encode({
        amount: '10',
        currency: 'USDC',
        methodDetails: { rail: 'balance' },
        periodCount: 1,
        periodUnit: 'month',
        subscriptionExpires: '2999-12-31T00:00:00Z',
      }),
    };
    server.use(
      http.get(
        SELLER,
        () =>
          new HttpResponse(null, {
            status: 402,
            headers: { 'WWW-Authenticate': renderChallengeHeader(subscription) },
          }),
      ),
    );
    const { lastFrame, unmount } = render(
      <InspectView
        url={SELLER}
        method="GET"
        deps={{ url: SELLER, probeOptions: { method: 'GET', headers: {} } }}
        onComplete={vi.fn()}
      />,
    );
    await new Promise((r) => setTimeout(r, 80));
    const frame = lastFrame() ?? '';
    expect(frame).toContain('subscription');
    expect(frame).toContain('Subscription option 1');
    expect(frame).toContain('Billing frequency');
    expect(frame).toContain('Every month');
    expect(frame).toContain('Subscription ends');
    expect(frame).toContain('2999-12-31T00:00:00Z');
    unmount();
  });

  it('renders the no-payment branch on a 2xx probe', async () => {
    server.use(http.get(SELLER, () => new HttpResponse('hi', { status: 200 })));
    const { lastFrame, unmount } = render(
      <InspectView
        url={SELLER}
        method="GET"
        deps={{ url: SELLER, probeOptions: { method: 'GET', headers: {} } }}
        onComplete={vi.fn()}
      />,
    );
    await new Promise((r) => setTimeout(r, 80));
    const frame = lastFrame() ?? '';
    expect(frame).toContain('Payment required');
    expect(frame).toContain('Status');
    expect(frame).toContain('Response size');
    expect(frame).toContain('mpp fetch');
    expect(frame).not.toContain('mpp pay');
    unmount();
  });

  it('renders the error branch with the code and message on an unexpected status', async () => {
    server.use(http.get(SELLER, () => new HttpResponse('boom', { status: 500 })));
    const { lastFrame, unmount } = render(
      <InspectView
        url={SELLER}
        method="GET"
        deps={{ url: SELLER, probeOptions: { method: 'GET', headers: {} } }}
        onComplete={vi.fn()}
      />,
    );
    await new Promise((r) => setTimeout(r, 80));
    expect(lastFrame() ?? '').toContain('UNEXPECTED_PROBE_STATUS');
    unmount();
  });

  it('renders an AEP authentication block with Service details', async () => {
    const blocked = {
      method: 'GET',
      url: SELLER,
      source: 'openapi' as const,
      message: 'Authenticate before inspecting payment terms.',
      serviceUrl: 'https://seller.test',
      serviceDid: 'did:web:seller.test',
    };
    const { lastFrame, unmount } = render(
      <InspectView
        url={SELLER}
        method="GET"
        deps={{
          url: SELLER,
          probeOptions: { method: 'GET', headers: {} },
          probe: () => Promise.reject(new PaymentInspectionBlockedError(blocked)),
        }}
        onComplete={vi.fn()}
      />,
    );
    await new Promise((r) => setTimeout(r, 80));
    const frame = lastFrame() ?? '';
    expect(frame).toContain('AEP authentication required');
    expect(frame).toContain('https://seller.test');
    expect(frame).toContain('did:web:seller.test');
    expect(frame).toContain(blocked.message);
    unmount();
  });
});

describe('structured frames', () => {
  it('projects challenge details and omits absent optional fields', () => {
    expect(
      buildChallengesFrame({
        outcome: 'challenges',
        url: SELLER,
        method: 'GET',
        realm: 'mpp.test',
        challenges: [
          {
            id: 'chal-1',
            realm: 'mpp.test',
            method: 'inflow',
            intent: 'charge',
            amount: '10',
            currency: 'USDC',
            recipient: 'seller',
            rail: 'balance',
            instrumentId: 'wallet-1',
            expires: '2999-01-01T00:00:00Z',
            description: 'Widgets',
            digest: 'sha-256=:abc:',
            periodCount: 1,
            periodUnit: 'month',
            subscriptionExpires: '2999-12-31T00:00:00Z',
            externalId: 'monthly-plan',
            optionId: 'option-1',
            optionFingerprint: 'fingerprint-1',
          },
          {
            id: 'chal-2',
            realm: 'mpp.test',
            method: 'stripe',
            intent: 'charge',
            payable: false,
            paymentMethodTypes: ['link'],
          },
        ],
      }),
    ).toEqual({
      outcome: 'challenges',
      url: SELLER,
      method: 'GET',
      realm: 'mpp.test',
      challenges: [
        {
          id: 'chal-1',
          realm: 'mpp.test',
          method: 'inflow',
          intent: 'charge',
          amount: '10',
          currency: 'USDC',
          recipient: 'seller',
          rail: 'balance',
          instrument_id: 'wallet-1',
          expires: '2999-01-01T00:00:00Z',
          description: 'Widgets',
          digest: 'sha-256=:abc:',
          period_count: 1,
          period_unit: 'month',
          subscription_expires: '2999-12-31T00:00:00Z',
          external_id: 'monthly-plan',
          option_id: 'option-1',
          option_fingerprint: 'fingerprint-1',
        },
        {
          id: 'chal-2',
          realm: 'mpp.test',
          method: 'stripe',
          intent: 'charge',
          payable: false,
          payment_method_types: ['link'],
        },
      ],
    });
  });

  it('projects an authentication block with and without optional Service details', () => {
    const base = {
      method: 'GET',
      url: SELLER,
      source: 'challenge' as const,
      message: 'Authentication required.',
    };
    expect(buildBlockedFrame(base)).toEqual({
      outcome: 'aep-authentication-required',
      url: SELLER,
      method: 'GET',
      source: 'challenge',
      message: 'Authentication required.',
    });
    expect(
      buildBlockedFrame({ ...base, serviceUrl: 'https://seller.test', serviceDid: 'did:web:seller.test' }),
    ).toMatchObject({ service_url: 'https://seller.test', service_did: 'did:web:seller.test' });
  });
});

describe('buildNoPaymentFrame', () => {
  it('projects the no-payment result fields, including content_type when present', async () => {
    const { buildNoPaymentFrame } = await import('../../../../src/commands/mpp/inspect.js');
    expect(
      buildNoPaymentFrame({
        outcome: 'no-payment-required',
        url: SELLER,
        method: 'GET',
        status: 200,
        contentType: 'text/plain',
        bodySizeBytes: 4,
      }),
    ).toEqual({
      outcome: 'no-payment-required',
      url: SELLER,
      method: 'GET',
      status: 200,
      body_size_bytes: 4,
      content_type: 'text/plain',
    });
  });

  it('omits content_type when undefined', async () => {
    const { buildNoPaymentFrame } = await import('../../../../src/commands/mpp/inspect.js');
    const frame = buildNoPaymentFrame({
      outcome: 'no-payment-required',
      url: SELLER,
      method: 'GET',
      status: 204,
      contentType: undefined,
      bodySizeBytes: 0,
    });
    expect(frame['content_type']).toBeUndefined();
  });
});
