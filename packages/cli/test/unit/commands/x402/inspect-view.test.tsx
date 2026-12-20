import { decodePaymentRequiredHeader, encodePaymentRequiredHeader } from '@inflowpayai/x402/http';
import { PaymentInspectionBlockedError } from '@inflowpayai/inflow-core';
import { render } from 'ink-testing-library';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InspectView } from '../../../../src/commands/x402/inspect.js';

function multiAcceptHeader(): string {
  return encodePaymentRequiredHeader({
    x402Version: 2,
    resource: { url: 'https://seller.example.com/api/widgets', mimeType: 'application/json' },
    accepts: [
      {
        scheme: 'balance',
        network: 'inflow:1',
        amount: '500',
        payTo: 'inflow:abc123',
        maxTimeoutSeconds: 60,
        asset: 'USDC',
        extra: {},
      },
      {
        scheme: 'exact',
        network: 'eip155:84532',
        amount: '500',
        payTo: '0xAbCdEfABcDef0123456789aBcDeF0123456789aB',
        maxTimeoutSeconds: 60,
        asset: 'USDC',
        extra: {
          name: 'USD Coin',
          version: '2',
          assetTransferMethod: 'eip3009',
        },
      },
    ],
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('InspectView', () => {
  it.each(['split', 'empty', 'malformed', 'no remainder'])(
    'renders %s Solana distribution safely',
    async (scenario) => {
      const document = decodePaymentRequiredHeader(multiAcceptHeader());
      const total = '9007199254740993';
      const splits =
        scenario === 'empty'
          ? []
          : scenario === 'malformed'
            ? [null]
            : [{ payTo: '11111111111111111111111111111111', amount: scenario === 'split' ? '2' : total }];
      const header = encodePaymentRequiredHeader({
        ...document,
        accepts: document.accepts.map((offer) =>
          offer.scheme === 'exact'
            ? {
                ...offer,
                network: 'solana:mainnet',
                amount: total,
                payTo: 'So11111111111111111111111111111111111111112',
                extra: { splits },
              }
            : offer,
        ),
      });
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response('', { status: 402, headers: { 'PAYMENT-REQUIRED': header } }),
      );
      const onComplete = vi.fn();
      const url = 'https://seller.test';
      const view = render(
        <InspectView
          url={url}
          method="GET"
          deps={{ url, probeOptions: { method: 'GET', headers: {} } }}
          onComplete={onComplete}
        />,
      );
      try {
        await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
        const frame = view.lastFrame();
        if (scenario === 'empty') expect(frame).not.toContain('Payment distribution');
        else if (scenario === 'split') {
          expect(frame).toContain('Payment distribution · offer 2');
          expect(frame).toMatch(/So11111111111111111111111111111111111111112\s+9007199254740991/);
          expect(frame).toMatch(/11111111111111111111111111111111\s+2/);
          expect(frame).toMatch(/Total\s+9007199254740993/);
        } else expect(frame).toContain('invalid split details');
      } finally {
        view.unmount();
      }
    },
  );
  it('renders an authentication block without optional Service metadata', async () => {
    const url = 'https://seller.test';
    const onComplete = vi.fn();
    const view = render(
      <InspectView
        url={url}
        method="GET"
        deps={{
          url,
          probeOptions: { method: 'GET', headers: {} },
          probe: () =>
            Promise.reject(
              new PaymentInspectionBlockedError({
                method: 'GET',
                url,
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
  it('labels an Instrument offer as a linked card', async () => {
    const document = decodePaymentRequiredHeader(multiAcceptHeader());
    const header = encodePaymentRequiredHeader({
      ...document,
      accepts: document.accepts.map((offer) => ({ ...offer, scheme: 'instrument', asset: 'USD' })),
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('', { status: 402, headers: { 'PAYMENT-REQUIRED': header } }),
    );
    const onComplete = vi.fn();
    const view = render(
      <InspectView
        url="https://seller.test"
        method="GET"
        deps={{ url: 'https://seller.test', probeOptions: { method: 'GET', headers: {} } }}
        onComplete={onComplete}
      />,
    );
    await vi.waitFor(() => expect(onComplete).toHaveBeenCalled());
    expect(view.lastFrame()).toContain('Linked card');
    view.unmount();
  });
  it.each(['upto', 'GatewayWalletBatched'])('explains why %s has no available offers', async (unsupported) => {
    const document = decodePaymentRequiredHeader(multiAcceptHeader());
    const header = encodePaymentRequiredHeader({
      ...document,
      accepts: document.accepts.map((offer) =>
        unsupported === 'upto' ? { ...offer, scheme: 'upto' } : { ...offer, extra: { name: unsupported } },
      ),
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('', { status: 402, headers: { 'PAYMENT-REQUIRED': header } }),
    );
    const onComplete = vi.fn();
    const view = render(
      <InspectView
        url="https://seller.test"
        method="GET"
        deps={{ url: 'https://seller.test', probeOptions: { method: 'GET', headers: {} } }}
        onComplete={onComplete}
      />,
    );
    await vi.waitFor(() => expect(onComplete).toHaveBeenCalled());
    expect(view.lastFrame()).toContain(unsupported === 'upto' ? 'Permit2 or upto payments' : 'Circle Gateway');
    expect(view.lastFrame()).toContain(unsupported === 'upto' ? 'cannot authorize' : 'not supported');
    view.unmount();
  });

  it('renders a proper-cased table with the seller header line and footer hint', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('payment required', {
        status: 402,
        headers: { 'PAYMENT-REQUIRED': multiAcceptHeader() },
      }),
    );
    const onComplete = vi.fn();
    const { lastFrame, unmount } = render(
      <InspectView
        url="https://seller.example.com/api/widgets"
        method="GET"
        deps={{
          probeOptions: { method: 'GET', headers: {} },
          url: 'https://seller.example.com/api/widgets',
        }}
        onComplete={onComplete}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const frame = lastFrame() ?? '';

    expect(frame).toContain('PAYMENT-REQUIRED');
    expect(frame).toContain('https://seller.example.com/api/widgets');
    expect(frame).toContain('x402Version 2');
    expect(frame).toContain('2 accepts');

    for (const h of ['Scheme', 'Network', 'Amount', 'Asset', 'Pay To', 'Timeout', 'Extra']) {
      expect(frame).toContain(h);
    }

    expect(frame).toContain('balance');
    expect(frame).toContain('inflow:1');
    expect(frame).toContain('exact');
    expect(frame).toContain('eip155:84532');
    expect(frame).toContain('0xAbCdEfABcDef0123456789aBcDeF0123456789aB');

    expect(frame).toContain('60s');

    expect(frame).toContain('—');
    expect(frame).toContain('name');
    expect(frame).toContain('version');
    expect(frame).toContain('assetTransferMethod');

    expect(frame).toContain('--format json');
    unmount();
  });

  it('singularises the "1 accept" header line when there is exactly one row', async () => {
    const header = encodePaymentRequiredHeader({
      x402Version: 2,
      resource: { url: 'https://seller/api', mimeType: 'application/json' },
      accepts: [
        {
          scheme: 'balance',
          network: 'inflow:1',
          amount: '500',
          payTo: 'inflow:abc',
          maxTimeoutSeconds: 60,
          asset: 'USDC',
          extra: {},
        },
      ],
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('payment required', {
        status: 402,
        headers: { 'PAYMENT-REQUIRED': header },
      }),
    );
    const { lastFrame, unmount } = render(
      <InspectView
        url="https://seller/api"
        method="GET"
        deps={{
          probeOptions: { method: 'GET', headers: {} },
          url: 'https://seller/api',
        }}
        onComplete={vi.fn()}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const frame = lastFrame() ?? '';
    expect(frame).toContain('1 accept');
    expect(frame).not.toContain('1 accepts');
    unmount();
  });

  it('renders the no-payment branch as a table with the fetch hint', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('hello world', {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      }),
    );
    const { lastFrame, unmount } = render(
      <InspectView
        url="https://seller/api"
        method="GET"
        deps={{
          probeOptions: { method: 'GET', headers: {} },
          url: 'https://seller/api',
        }}
        onComplete={vi.fn()}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const frame = lastFrame() ?? '';
    expect(frame).toContain('Payment required');
    expect(frame).toContain('Status');
    expect(frame).toContain('Content type');
    expect(frame).toContain('Response size');
    expect(frame).toContain('x402 fetch');
    expect(frame).not.toContain('x402 pay');
    unmount();
  });

  it('renders the error branch with the code + message', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('server error', { status: 503 }));
    const { lastFrame, unmount } = render(
      <InspectView
        url="https://seller/api"
        method="GET"
        deps={{
          probeOptions: { method: 'GET', headers: {} },
          url: 'https://seller/api',
        }}
        onComplete={vi.fn()}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const frame = lastFrame() ?? '';
    expect(frame).toContain('UNEXPECTED_PROBE_STATUS');
    expect(frame).toContain('503');
    unmount();
  });

  it('renders the extensions line when extensions are present', async () => {
    const header = encodePaymentRequiredHeader({
      x402Version: 2,
      resource: { url: 'https://seller/api', mimeType: 'application/json' },
      accepts: [
        {
          scheme: 'balance',
          network: 'inflow:1',
          amount: '500',
          payTo: 'inflow:abc',
          maxTimeoutSeconds: 60,
          asset: 'USDC',
          extra: {},
        },
      ],
      extensions: { 'payment-identifier': { required: true } },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('payment required', {
        status: 402,
        headers: { 'PAYMENT-REQUIRED': header },
      }),
    );
    const { lastFrame, unmount } = render(
      <InspectView
        url="https://seller/api"
        method="GET"
        deps={{
          probeOptions: { method: 'GET', headers: {} },
          url: 'https://seller/api',
        }}
        onComplete={vi.fn()}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const frame = lastFrame() ?? '';
    expect(frame).toContain('extensions: payment-identifier');
    unmount();
  });

  it('renders an AEP authentication block with Service details', async () => {
    const blocked = {
      method: 'GET',
      url: 'https://seller/api',
      source: 'challenge' as const,
      message: 'Authenticate before inspecting payment terms.',
      serviceUrl: 'https://seller',
      serviceDid: 'did:web:seller',
    };
    const { lastFrame, unmount } = render(
      <InspectView
        url={blocked.url}
        method="GET"
        deps={{
          probeOptions: { method: 'GET', headers: {} },
          url: blocked.url,
          probe: () => Promise.reject(new PaymentInspectionBlockedError(blocked)),
        }}
        onComplete={vi.fn()}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const frame = lastFrame() ?? '';
    expect(frame).toContain('AEP authentication required');
    expect(frame).toContain('https://seller');
    expect(frame).toContain('did:web:seller');
    expect(frame).toContain(blocked.message);
    unmount();
  });
});
