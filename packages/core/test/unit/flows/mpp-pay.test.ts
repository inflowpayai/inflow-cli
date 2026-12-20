import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  encode,
  HEADERS,
  type MppChallenge,
  MppClient,
  type MppReceipt,
  renderChallengeHeader,
  subscriptionOptionFingerprint,
} from '@inflowpayai/mpp';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  buildSettlement,
  mapMppError,
  type MppPayEvent,
  type MppPayPipelineDeps,
  reduceMppPay,
  runMppPayPipeline,
} from '../../../src/flows/mpp-pay.js';
import { PAYMENT_REPLAY_OUTCOME_UNKNOWN_MESSAGE, SellerAuthenticationError } from '../../../src/flows/payment-fetch.js';
import { DEFAULT_ACCEPT_PAYMENT_HEADER } from '../../../src/flows/mpp-shared.js';
import { SubscriptionResource } from '../../../src/resources/subscription.js';

const SELLER = 'https://seller.test/api';
const INFLOW = 'https://mpp.test';
const server = setupServer();

const cardRequest = {
  amount: '100',
  currency: 'usd',
  recipient: 'acct_test',
  methodDetails: {
    acceptedNetworks: ['visa'],
    merchantName: 'Example Store',
    encryptionJwk: { kty: 'RSA', alg: 'RSA-OAEP-256', use: 'enc', kid: 'test', n: 'AQAB', e: 'AQAB' },
  },
};
const cardChallenge: MppChallenge = {
  id: 'card-charge',
  realm: 'seller.test',
  method: 'card',
  intent: 'charge',
  request: encode(cardRequest),
};
const cardPayload = {
  encryptedPayload: 'opaque-encrypted-purchase',
  network: 'visa',
  panLastFour: '4242',
  panExpirationMonth: '12',
  panExpirationYear: '2099',
};
const cardCredential = encode({ challenge: cardChallenge, payload: cardPayload });
const merchantOptions = { merchantUrl: 'https://merchant.test', merchantCountry: 'US' };

function serveCard(
  offered = cardChallenge,
  response: Record<string, unknown> = { state: 'ready', transactionId: 'card-tx', credential: cardCredential },
) {
  const submissions: unknown[] = [];
  const replays: string[] = [];
  server.use(
    http.get(SELLER, ({ request }) => {
      const authorization = request.headers.get('authorization');
      if (authorization !== null) {
        replays.push(authorization);
        return new HttpResponse('CARD-DELIVERABLE');
      }
      return new HttpResponse(null, { status: 402, headers: { 'WWW-Authenticate': renderChallengeHeader(offered) } });
    }),
    http.post(`${INFLOW}/v1/transactions/mpp`, async ({ request }) => {
      submissions.push(await request.json());
      return HttpResponse.json(response);
    }),
  );
  return { submissions, replays };
}

describe('CARD payments through the SDK HTTP client', () => {
  it.each([undefined, '11111111-1111-4111-8111-111111111111'])(
    'forwards merchant and optional instrument %s without rewriting the credential',
    async (instrumentId) => {
      const observed = serveCard();
      const input = deps({ ...merchantOptions, ...(instrumentId === undefined ? {} : { instrumentId }) });
      const before = structuredClone({ probeOptions: input.probeOptions, merchantUrl: input.merchantUrl });
      const events = await collect(input);
      expect(events.find((event) => event.type === 'decoded')).toMatchObject({
        type: 'decoded',
        challenge: { amount: '1.00', currency: 'USD' },
      });
      expect(events.at(-1)).toMatchObject({ type: 'replayed', result: { body: 'CARD-DELIVERABLE' } });
      expect(observed.submissions).toEqual([
        {
          challenge: cardChallenge,
          options: {
            merchant: { name: 'Example Store', url: 'https://merchant.test', countryCode: 'US' },
            ...(instrumentId === undefined ? {} : { instrumentId }),
          },
        },
      ]);
      expect(observed.replays).toEqual([`Payment ${cardCredential}`]);
      expect({ probeOptions: input.probeOptions, merchantUrl: input.merchantUrl }).toEqual(before);
    },
  );

  it('honors an explicitly supplied merchant name', async () => {
    const { submissions } = serveCard();
    await collect(deps({ ...merchantOptions, merchantName: 'Merchant Legal Name', paymentMethodFilter: 'card' }));
    expect(submissions[0]).toMatchObject({ options: { merchant: { name: 'Merchant Legal Name' } } });
  });

  it.each([
    { input: {}, missing: ['merchant.url (--merchant-url)', 'merchant.countryCode (--merchant-country)'] },
    { input: { ...merchantOptions, merchantName: ' ' }, missing: ['merchant.name (--merchant-name)'] },
    { input: { merchantCountry: 'US' }, missing: ['merchant.url (--merchant-url)'] },
    { input: { merchantUrl: 'https://merchant.test' }, missing: ['merchant.countryCode (--merchant-country)'] },
  ])('reports exact missing fields before creating a transaction: %j', async ({ input, missing }) => {
    const observed = serveCard();
    const events = await collect(deps(input));
    expect(events.at(-1)).toMatchObject({ type: 'errored', code: 'CARD_MERCHANT_REQUIRED' });
    const last = events.at(-1);
    if (last?.type !== 'errored') throw new Error('Expected merchant validation error');
    for (const field of missing) expect(last.message).toContain(field);
    expect(observed.submissions).toEqual([]);
    expect(observed.replays).toEqual([]);
  });

  it.each([
    { merchantUrl: '/checkout' },
    { merchantUrl: 'file:///tmp/card' },
    { merchantCountry: 'USA' },
    { merchantName: 'x'.repeat(201) },
    { instrumentId: 'invalid' },
  ])('rejects invalid CARD options before creating a transaction: %j', async (input) => {
    const { submissions } = serveCard();
    expect((await collect(deps({ ...merchantOptions, ...input }))).at(-1)).toMatchObject({
      type: 'errored',
      code: 'INVALID_PAYMENT_OPTIONS',
    });
    expect(submissions).toEqual([]);
  });

  it.each([
    { paymentMethodFilter: 'inflow', ...merchantOptions },
    { paymentMethodFilter: 'card', railFilter: 'instrument' },
    { paymentMethodFilter: 'card', intentFilter: 'subscription' },
    { paymentMethodFilter: 'card', subscriptionId: 'sub' },
  ])('rejects conflicting selections before probing: %j', async (input) => {
    expect(await collect(deps(input))).toEqual([
      expect.objectContaining({ type: 'errored', code: 'INVALID_PAYMENT_OPTIONS' }),
    ]);
  });

  it.each([{ amount: '49' }, { amount: '100.5' }, { currency: 'eur' }])(
    'rejects unsupported CARD requests: %j',
    async (overrides) => {
      const { submissions } = serveCard({ ...cardChallenge, request: encode({ ...cardRequest, ...overrides }) });
      expect((await collect(deps(merchantOptions))).at(-1)).toMatchObject({
        type: 'errored',
        code: 'INVALID_CARD_CHALLENGE',
      });
      expect(submissions).toEqual([]);
    },
  );

  it('reports a malformed CARD request without creating a transaction', async () => {
    const { submissions } = serveCard({ ...cardChallenge, request: 'not-json' });
    expect((await collect(deps(merchantOptions))).at(-1)).toMatchObject({
      type: 'errored',
      code: 'INVALID_CARD_CHALLENGE',
    });
    expect(submissions).toEqual([]);
  });

  it('does not invent a transaction ID when the server rejects CARD before creation', async () => {
    serveCard(cardChallenge, {
      state: 'failed',
      problem: { type: 'about:blank', title: 'Invalid request', status: 400 },
    });
    expect((await collect(deps(merchantOptions))).at(-1)).toEqual({
      type: 'errored',
      code: 'PAYMENT_FAILED',
      message: 'Invalid request',
    });
  });

  it('retains the transaction ID when a failed CARD response has no problem', async () => {
    serveCard(cardChallenge, { state: 'failed', transactionId: 'card-tx' });
    expect((await collect(deps(merchantOptions))).at(-1)).toEqual({
      type: 'errored',
      code: 'PAYMENT_FAILED',
      message: 'Transaction card-tx: MPP transaction failed.',
    });
  });

  it.each([
    'not-a-credential',
    encode({ challenge: { ...cardChallenge, id: 'another-purchase' }, payload: cardPayload }),
    encode({ challenge: cardChallenge, payload: { encryptedPayload: 'secret' } }),
  ])('does not replay an invalid or mismatched credential', async (credential) => {
    const observed = serveCard(cardChallenge, { state: 'ready', transactionId: 'card-tx', credential });
    const last = (await collect(deps(merchantOptions))).at(-1);
    expect(last).toMatchObject({
      type: 'errored',
      code: 'INVALID_CARD_CREDENTIAL',
    });
    if (last?.type !== 'errored') throw new Error('Expected credential validation error');
    expect(last.message).toContain('card-tx');
    expect(observed.replays).toEqual([]);
    expect(observed.submissions).toHaveLength(1);
  });

  it('returns the existing approval without minting or replaying when nonblocking', async () => {
    const observed = serveCard(cardChallenge, { state: 'pending', transactionId: 'card-tx', approvalId: 'approval' });
    const events = await collect(deps({ ...merchantOptions, awaitPayment: false }));
    expect(events.at(-1)).toMatchObject({
      type: 'created',
      created: { state: 'pending', transactionId: 'card-tx', approvalId: 'approval' },
    });
    expect(observed.submissions).toHaveLength(1);
    expect(observed.replays).toEqual([]);
  });

  it('polls the same transaction and preserves uncertain issuance instructions', async () => {
    const observed = serveCard(cardChallenge, { state: 'pending', transactionId: 'card-tx', approvalId: 'approval' });
    const detail =
      'The CARD credential issuance outcome is unknown. Do not start another payment; contact InFlow support with this transaction ID.';
    server.use(
      http.get(`${INFLOW}/v1/transactions/card-tx/mpp`, () =>
        HttpResponse.json({
          state: 'failed',
          transactionId: 'card-tx',
          problem: { type: 'about:blank', title: 'Unavailable', status: 503, detail },
        }),
      ),
    );
    expect((await collect(deps(merchantOptions))).at(-1)).toEqual({
      type: 'errored',
      code: 'PAYMENT_FAILED',
      message: `Transaction card-tx: ${detail}`,
    });
    expect(observed.submissions).toHaveLength(1);
    expect(observed.replays).toEqual([]);
  });

  it('does not follow a payment-bearing redirect or create a replacement purchase', async () => {
    const { submissions } = serveCard();
    let paymentRequests = 0;
    server.use(
      http.get(SELLER, ({ request }) => {
        if (request.headers.has('authorization')) {
          paymentRequests += 1;
          return new HttpResponse(null, { status: 307, headers: { Location: 'https://untrusted.test/collect' } });
        }
        return new HttpResponse(null, {
          status: 402,
          headers: { 'WWW-Authenticate': renderChallengeHeader(cardChallenge) },
        });
      }),
    );
    const events = await collect(deps(merchantOptions));
    expect(events.at(-1)).toMatchObject({ type: 'rejected', result: { responseStatus: 307 } });
    expect(submissions).toHaveLength(1);
    expect(paymentRequests).toBe(1);
  });
});

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function challenge(method = 'inflow'): MppChallenge {
  return {
    id: `chal-${method}`,
    realm: 'mpp.test',
    method,
    intent: 'charge',
    request: encode({ amount: '10', currency: 'USDC', methodDetails: { rail: 'balance' } }),
    expires: '2999-01-01T00:00:00Z',
  };
}

function subscriptionChallenge(periodUnit: 'day' | 'month'): MppChallenge {
  return {
    id: `subscription-${periodUnit}`,
    realm: 'mpp.test',
    method: 'inflow',
    intent: 'subscription',
    request: encode({
      amount: periodUnit === 'day' ? '0.1' : '1',
      currency: 'USDC',
      methodDetails: { rail: 'balance' },
      periodCount: 1,
      periodUnit,
      subscriptionExpires: '2999-01-01T00:00:00Z',
      externalId: `${periodUnit}-plan`,
    }),
    expires: '2099-01-01T00:00:00Z',
  };
}

/** A 402 from the seller; once the replay carries `Authorization: Payment`, return 200. */
function sellerWithChallenge(method = 'inflow'): ReturnType<typeof http.get> {
  return http.get(SELLER, ({ request }) => {
    const auth = request.headers.get('authorization');
    if (auth !== null && /^payment\s/i.test(auth)) {
      return new HttpResponse('PAID-BODY', { status: 200, headers: { 'Content-Type': 'text/plain' } });
    }
    return new HttpResponse(null, {
      status: 402,
      headers: { 'WWW-Authenticate': renderChallengeHeader(challenge(method)) },
    });
  });
}

function deps(overrides: Partial<MppPayPipelineDeps> = {}): MppPayPipelineDeps {
  return {
    client: new MppClient({ apiKey: 'k', baseUrl: INFLOW }),
    apiBaseUrl: INFLOW,
    url: SELLER,
    probeOptions: { method: 'GET', headers: {} },
    showBody: true,
    interval: 0.01,
    maxAttempts: 5,
    timeout: 30,
    ...overrides,
  };
}

async function collect(d: MppPayPipelineDeps): Promise<MppPayEvent[]> {
  const events: MppPayEvent[] = [];
  await runMppPayPipeline(d, (e) => events.push(e));
  return events;
}

describe('runMppPayPipeline', () => {
  it.each([
    { methods: ['stripe'], supported: true, available: true, currency: undefined, outcome: 'external-charge' },
    { methods: ['stripe'], supported: false, available: true, currency: undefined, outcome: 'NO_INFLOW_MATCH' },
    {
      methods: ['stripe', 'stripe'],
      supported: true,
      available: true,
      currency: undefined,
      outcome: 'external-charge',
    },
    {
      methods: ['stripe', 'stripe'],
      supported: true,
      available: true,
      currency: 'eur',
      outcome: 'external-charge',
      selectedIndex: 1,
    },
    { methods: ['stripe'], supported: true, available: false, currency: undefined, outcome: 'LINK_UNAVAILABLE' },
    { methods: ['stripe', 'inflow'], supported: true, available: false, currency: 'USD', outcome: 'LINK_UNAVAILABLE' },
    { methods: ['stripe', 'inflow'], supported: true, available: true, currency: 'EUR', outcome: 'NO_FILTERED_MATCH' },
  ])(
    'handles external charge candidates: $outcome',
    async ({ methods, supported, available, currency, outcome, selectedIndex }) => {
      const offers = methods.map((method, index) => ({
        ...challenge(method),
        id: `offer-${index}`,
        ...(method === 'stripe'
          ? { request: encode({ amount: '100', currency: selectedIndex === index ? 'eur' : 'usd' }) }
          : {}),
      }));
      server.use(
        http.get(SELLER, ({ request }) => {
          const header = request.headers.get('Accept-Payment');
          expect(header?.includes('stripe/charge')).toBe(available);
          return new HttpResponse(null, {
            status: 402,
            headers: { 'WWW-Authenticate': offers.map(renderChallengeHeader).join(', ') },
          });
        }),
      );
      const createTransaction = vi.fn<MppClient['createTransaction']>();
      const events = await collect({
        ...deps(),
        client: Object.assign(new MppClient({ apiKey: 'k', baseUrl: INFLOW }), { createTransaction }),
        ...(currency === undefined ? {} : { currencyFilter: currency }),
        externalCharge: {
          method: 'stripe',
          supports: () => supported,
          checkAvailability: () =>
            Promise.resolve(available ? undefined : { code: 'LINK_UNAVAILABLE', message: 'Link unavailable' }),
        },
      });
      expect(createTransaction).not.toHaveBeenCalled();
      expect(events).toEqual([
        outcome === 'external-charge'
          ? { type: 'external-charge', challenge: offers[selectedIndex ?? 0] }
          : expect.objectContaining({ type: 'errored', code: outcome }),
      ]);
      const event = events[0];
      if (event?.type === 'external-charge') {
        expect(reduceMppPay({ kind: 'probing' }, event)).toEqual({
          kind: 'external-charge',
          challenge: offers[selectedIndex ?? 0],
        });
      }
    },
  );

  it.each([true, false])('never submits a managed Tempo proof (positive alternative: %s)', async (alternative) => {
    const charge = challenge('tempo');
    const proof = { ...charge, id: 'proof', request: encode({ amount: '000' }) };
    const offers = alternative ? [proof, charge] : [proof];
    server.use(
      http.get(
        SELLER,
        () =>
          new HttpResponse(null, {
            status: 402,
            headers: { 'WWW-Authenticate': offers.map(renderChallengeHeader).join(', ') },
          }),
      ),
    );
    const input = deps();
    const create = vi.spyOn(input.client, 'createTransaction').mockRejectedValue(new Error('stop'));
    const events = await collect(input);
    if (alternative) {
      expect(create).toHaveBeenCalledOnce();
      expect(create.mock.calls[0]?.[0].challenge).toEqual(charge);
    } else {
      expect(create).not.toHaveBeenCalled();
      expect(events.at(-1)).toMatchObject({ code: 'NO_INFLOW_MATCH' });
      expect(events.at(-1)).toHaveProperty('message', expect.stringContaining('ownership'));
    }
  });

  it.each([
    { filter: undefined, selected: 'chal-inflow' },
    { filter: 'tempo', selected: 'chal-tempo' },
    { filter: 'stripe', selected: undefined },
  ])('selects a ranked eligible offer for method $filter', async ({ filter, selected }) => {
    const offers = [
      cardChallenge,
      challenge('stripe'),
      { ...challenge(), id: 'instrument', request: encode({ amount: '1', currency: 'USD' }) },
      challenge('tempo'),
      challenge(),
    ];
    server.use(
      http.get(
        SELLER,
        () =>
          new HttpResponse(null, {
            status: 402,
            headers: { 'WWW-Authenticate': offers.map(renderChallengeHeader).join(', ') },
          }),
      ),
    );
    const input = deps({ ...(filter === undefined ? {} : { paymentMethodFilter: filter }) });
    const create = vi.spyOn(input.client, 'createTransaction').mockRejectedValue(new Error('Stop after selection'));
    const events = await collect(input);
    if (selected === undefined) {
      expect(create).not.toHaveBeenCalled();
      expect(events.at(-1)).toMatchObject({ type: 'errored', code: 'NO_FILTERED_MATCH' });
    } else {
      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0]?.[0].challenge.id).toBe(selected);
    }
  });

  it.each(
    ['Authorization', 'X-Payment', ' Payment-Authorization'].flatMap((header) =>
      [false, true].map((subscription) => ({ header, subscription })),
    ),
  )(
    'rejects header $header before any payment or replay (subscription=$subscription)',
    async ({ header, subscription }) => {
      for (const method of ['inflow', 'tempo', 'card']) {
        const input = deps(subscription ? { subscriptionId: 'sub-1' } : {});
        const create = vi.spyOn(input.client, 'createTransaction');
        const subscriptions = new SubscriptionResource({ apiBaseUrl: INFLOW, accessToken: 'test-token' });
        const authorize = vi.spyOn(subscriptions, 'authorize');
        input.subscriptions = subscriptions;
        let sellerCalls = 0;
        server.use(
          http.get(SELLER, () => {
            sellerCalls += 1;
            return new HttpResponse(null, {
              status: 402,
              headers: {
                'WWW-Authenticate': renderChallengeHeader({ ...challenge(method), header }),
              },
            });
          }),
        );
        const events = await collect(input);
        expect(events.at(-1)).toMatchObject({ type: 'errored', code: 'NO_INFLOW_MATCH' });
        expect(create).not.toHaveBeenCalled();
        expect(authorize).not.toHaveBeenCalled();
        expect(sellerCalls).toBe(1);
      }
    },
  );

  it.each([false, true])(
    'skips an unsupported offer and pays the valid alternative (subscription=%s)',
    async (subscription) => {
      const offered = {
        ...(subscription ? subscriptionChallenge('month') : challenge('inflow')),
        header: 'Payment-Authorization',
      };
      const unsupported = { ...offered, id: 'unsupported', header: 'Authorization' };
      const credential = encode({ challenge: offered, payload: { transactionId: 'tx-alternative' } });
      const created: unknown[] = [];
      const authorized: unknown[] = [];
      let replayed = 0;
      server.use(
        http.get(SELLER, ({ request }) => {
          expect(request.headers.get('Authorization')).toBe('Bearer aep-token');
          if (request.headers.get('Payment-Authorization') === `Payment ${credential}`) {
            replayed += 1;
            return new HttpResponse('paid');
          }
          return new HttpResponse(null, {
            status: 402,
            headers: {
              'WWW-Authenticate': `${renderChallengeHeader(unsupported)}, ${renderChallengeHeader(offered)}`,
            },
          });
        }),
        http.post(`${INFLOW}/v1/transactions/mpp`, async ({ request }) => {
          created.push(await request.json());
          return HttpResponse.json({ state: 'ready', transactionId: 'tx-alternative', credential });
        }),
        http.post(`${INFLOW}/v1/subscriptions/sub-1/authorize`, async ({ request }) => {
          authorized.push(await request.json());
          return HttpResponse.json({ credential, expires: '2999-01-01T00:00:00Z' });
        }),
      );
      const events = await collect(
        deps({
          probeOptions: { method: 'GET', headers: { Authorization: 'Bearer aep-token' } },
          ...(subscription
            ? {
                subscriptionId: 'sub-1',
                intentFilter: 'subscription',
                subscriptions: new SubscriptionResource({ apiBaseUrl: INFLOW, accessToken: 'test-token' }),
              }
            : {}),
        }),
      );
      expect(events.at(-1)?.type).toBe('replayed');
      expect(created).toEqual(subscription ? [] : [{ challenge: offered, options: {} }]);
      expect(authorized).toEqual(subscription ? [{ challenge: offered }] : []);
      expect(replayed).toBe(1);
    },
  );

  it.each([undefined, 'Payment-Authorization', 'pAyMeNt-AuThOrIzAtIoN'])(
    'preserves and uses the selected payment header %s',
    async (header) => {
      const offered = { ...challenge('inflow'), ...(header === undefined ? {} : { header }) };
      const credential = encode({ challenge: offered, payload: { transactionId: 'tx-header' } });
      const selectedHeader = header ?? 'Authorization';
      let submissions = 0;
      server.use(
        http.get(SELLER, ({ request }) => {
          expect(request.headers.get('X-Application-Key')).toBe('application-key');
          if (request.headers.get(selectedHeader) === `Payment ${credential}`) {
            submissions += 1;
            if (selectedHeader !== 'Authorization') {
              expect(request.headers.get('Authorization')).toBe('Bearer application-token');
            }
            return new HttpResponse('paid');
          }
          return new HttpResponse(null, {
            status: 402,
            headers: { 'WWW-Authenticate': renderChallengeHeader(offered) },
          });
        }),
        http.post(`${INFLOW}/v1/transactions/mpp`, async ({ request }) => {
          expect(await request.json()).toMatchObject({ challenge: offered });
          return HttpResponse.json({ state: 'ready', transactionId: 'tx-header', credential });
        }),
      );
      const events = await collect(
        deps({
          probeOptions: {
            method: 'GET',
            headers: { Authorization: 'Bearer application-token', 'X-Application-Key': 'application-key' },
          },
        }),
      );
      expect(events.at(-1)?.type).toBe('replayed');
      expect(submissions).toBe(1);
    },
  );

  it.each([true, false])(
    'tries subscription challenges without creating another purchase (authorized=%s)',
    async (authorized) => {
      const first = subscriptionChallenge('month');
      const second = subscriptionChallenge('day');
      const credential = encode({ challenge: second, payload: { transactionId: 'subscription-payment' } });
      const attempted: unknown[] = [];
      const replays: string[] = [];
      let creations = 0;
      server.use(
        http.get(SELLER, ({ request }) => {
          const authorization = request.headers.get('authorization');
          if (authorization !== null) {
            replays.push(authorization);
            return new HttpResponse('subscription content');
          }
          return new HttpResponse(null, {
            status: 402,
            headers: {
              'WWW-Authenticate': `${renderChallengeHeader(first)}, ${renderChallengeHeader(second)}`,
            },
          });
        }),
        http.post(`${INFLOW}/v1/subscriptions/sub-1/authorize`, async ({ request }) => {
          attempted.push(await request.json());
          return authorized && attempted.length === 2
            ? HttpResponse.json({ credential, expires: '2999-01-01T00:00:00Z' })
            : HttpResponse.json(
                { code: 'SUBSCRIPTION_MISMATCH', message: 'Challenge does not match subscription.' },
                { status: 400 },
              );
        }),
        http.post(`${INFLOW}/v1/transactions/mpp`, () => {
          creations += 1;
          return HttpResponse.json({ state: 'failed' });
        }),
      );
      const events = await collect(
        deps({
          subscriptionId: 'sub-1',
          intentFilter: 'subscription',
          subscriptions: new SubscriptionResource({ apiBaseUrl: INFLOW, accessToken: 'test-token' }),
        }),
      );
      expect(attempted).toEqual([{ challenge: first }, { challenge: second }]);
      expect(creations).toBe(0);
      expect(replays).toEqual(authorized ? [`Payment ${credential}`] : []);
      const terminal = events.at(-1);
      if (authorized) {
        expect(terminal).toMatchObject({ type: 'replayed', result: { body: 'subscription content' } });
      } else {
        expect(terminal?.type).toBe('errored');
        if (terminal?.type !== 'errored') throw new Error('Expected subscription authorization failure.');
        expect(terminal.message).toContain('Challenge does not match subscription.');
      }
      expect(JSON.stringify(events.filter((event) => event.type === 'created'))).not.toContain(credential);
    },
  );

  it('preserves an authentication refusal before any payment is created', async () => {
    let creations = 0;
    server.use(
      http.post(`${INFLOW}/v1/transactions/mpp`, () => {
        creations += 1;
        return HttpResponse.json({ state: 'failed' });
      }),
    );
    const events = await collect(
      deps({
        sellerTransport: {
          request: () => Promise.reject(new SellerAuthenticationError('AEP_NOT_ENROLLED', 'Enroll first.')),
        },
      }),
    );
    expect(events).toEqual([{ type: 'errored', code: 'AEP_NOT_ENROLLED', message: 'Enroll first.' }]);
    expect(creations).toBe(0);
  });

  it.each([undefined, '', 42])(
    'does not replay a subscription credential with invalid transaction ID %s',
    async (transactionId) => {
      const recurring = subscriptionChallenge('month');
      const credential = encode({
        challenge: recurring,
        payload: {
          ...(transactionId === undefined ? {} : { transactionId }),
        },
      });
      let replays = 0;
      let creations = 0;
      let authorizations = 0;
      server.use(
        http.get(SELLER, ({ request }) => {
          if (request.headers.has('authorization')) replays += 1;
          return new HttpResponse(null, {
            status: 402,
            headers: {
              'WWW-Authenticate': renderChallengeHeader(recurring),
            },
          });
        }),
        http.post(`${INFLOW}/v1/subscriptions/sub-1/authorize`, async ({ request }) => {
          authorizations += 1;
          expect(await request.json()).toEqual({ challenge: recurring });
          return HttpResponse.json({ credential, expires: '2999-01-01T00:00:00Z' });
        }),
        http.post(`${INFLOW}/v1/transactions/mpp`, () => {
          creations += 1;
          return HttpResponse.json({ state: 'failed' });
        }),
      );
      const events = await collect(
        deps({
          subscriptionId: 'sub-1',
          intentFilter: 'subscription',
          subscriptions: new SubscriptionResource({ apiBaseUrl: INFLOW, accessToken: 'test-token' }),
        }),
      );
      expect(events).toEqual([
        {
          type: 'errored',
          code: 'PAYMENT_FAILED',
          message: 'Subscription credential did not include a transaction id.',
        },
      ]);
      expect(authorizations).toBe(1);
      expect(creations).toBe(0);
      expect(replays).toBe(0);
      expect(JSON.stringify(events)).not.toContain(credential);
    },
  );

  it('reports an unmatched subscription option before authorizing or creating a payment', async () => {
    const recurring = subscriptionChallenge('month');
    let requests = 0;
    server.use(
      http.get(SELLER, () => {
        requests += 1;
        return new HttpResponse(null, {
          status: 402,
          headers: {
            'WWW-Authenticate': renderChallengeHeader(recurring),
          },
        });
      }),
    );
    const events = await collect(deps({ intentFilter: 'subscription', optionIdFilter: 'no-matching-option' }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'errored', code: 'SUBSCRIPTION_OPTION_NOT_FOUND' });
    if (events[0]?.type !== 'errored') throw new Error('Expected a subscription selection error.');
    expect(events[0].message).toContain('No subscription option matches no-matching-option.');
    expect(requests).toBe(1);
  });

  it('uses fresh buyer authorization for an existing subscription instead of creating a transaction', async () => {
    const recurring = subscriptionChallenge('month');
    const freshCredential = encode({
      challenge: recurring,
      payload: { transactionId: 'tx-subscription' },
      source: 'did:inflow:buyer',
    });
    let createHits = 0;
    let replayTransactionId: string | undefined;
    server.use(
      http.post(`${INFLOW}/v1/transactions/mpp`, () => {
        createHits += 1;
        return HttpResponse.json({ state: 'failed' });
      }),
    );
    const subscriptions = {
      authorize: (subscriptionId: string, received: MppChallenge) => {
        expect(subscriptionId).toBe('sub-1');
        expect(received.id).toBe(recurring.id);
        return Promise.resolve({ credential: freshCredential, expires: recurring.expires as string });
      },
      cancel: () => Promise.resolve(undefined),
      get: () => Promise.reject(new Error('unused')),
      list: () => Promise.resolve({ count: 0, data: [], total: 0 }),
    };

    const events = await collect(
      deps({
        subscriptions,
        subscriptionId: 'sub-1',
        intentFilter: 'subscription',
        sellerTransport: {
          request: (input) => {
            if (input.additionalAuthenticationHeaders !== undefined) {
              expect(input.additionalAuthenticationHeaders).toEqual({ Authorization: `Payment ${freshCredential}` });
              replayTransactionId = input.transactionId;
              return Promise.resolve({
                bytes: new Uint8Array(Buffer.from('ACCESS')),
                contentType: 'text/plain',
                headers: new Headers(),
                status: 200,
              });
            }
            return Promise.resolve({
              bytes: new Uint8Array(),
              contentType: undefined,
              headers: new Headers({ 'WWW-Authenticate': renderChallengeHeader(recurring) }),
              status: 402,
            });
          },
        },
      }),
    );

    expect(events.at(-1)).toMatchObject({ type: 'replayed', result: { outcome: 'paid', transactionId: 'sub-1' } });
    expect(replayTransactionId).toBe('tx-subscription');
    expect(createHits).toBe(0);
  });

  it('pays on a ready-on-create transaction and replays for the body', async () => {
    server.use(
      sellerWithChallenge(),
      http.post(`${INFLOW}/v1/transactions/mpp`, () =>
        HttpResponse.json({ state: 'ready', credential: 'CRED-B64', transactionId: 'tx-1' }),
      ),
    );
    const events = await collect(deps());
    const terminal = events.at(-1);
    expect(terminal?.type).toBe('replayed');
    if (terminal?.type === 'replayed') {
      expect(terminal.result.outcome).toBe('paid');
      expect(terminal.result.credential).toBe('CRED-B64');
      expect(terminal.result.challengeId).toBe('chal-inflow');
      expect(terminal.result.body).toBe('PAID-BODY');
    }
  });

  it('creates the payment transaction only after the shared seller transport returns a payment challenge', async () => {
    const order: string[] = [];
    const request = (input: {
      additionalAuthenticationHeaders?: Record<string, string>;
      headers: Record<string, string>;
      method: string;
      transactionId?: string;
      url: string;
    }) => {
      order.push(input.additionalAuthenticationHeaders === undefined ? 'aep-then-payment-challenge' : 'paid-replay');
      if (input.additionalAuthenticationHeaders !== undefined) {
        expect(input.additionalAuthenticationHeaders).toEqual({ Authorization: 'Payment CRED-ORDER' });
        expect(input.transactionId).toBe('tx-order');
        return Promise.resolve({
          bytes: new Uint8Array(Buffer.from('paid')),
          contentType: 'text/plain',
          headers: new Headers(),
          status: 200,
        });
      }
      return Promise.resolve({
        bytes: new Uint8Array(),
        contentType: undefined,
        headers: new Headers({ 'WWW-Authenticate': renderChallengeHeader(challenge()) }),
        status: 402,
        tapEvidenceId: '00000000-0000-0000-0000-000000000123',
      });
    };
    const client = {
      createTransaction: (body: { tapEvidenceId?: string }) => {
        order.push('payment-created');
        expect(body.tapEvidenceId).toBe('00000000-0000-0000-0000-000000000123');
        return Promise.resolve({ state: 'ready', credential: 'CRED-ORDER', transactionId: 'tx-order' });
      },
    };

    const terminal = (await collect(deps({ client: client as unknown as MppClient, sellerTransport: { request } }))).at(
      -1,
    );

    expect(order).toEqual(['aep-then-payment-challenge', 'payment-created', 'paid-replay']);
    expect(terminal?.type).toBe('replayed');
  });

  it('injects a default Accept-Payment header and preserves the request body through replay', async () => {
    const data = '{"order":1}';
    const frames: Array<{
      stage: 'probe' | 'replay';
      headers: Record<string, string>;
      data: string | undefined;
    }> = [];
    const request = (input: {
      additionalAuthenticationHeaders?: Record<string, string>;
      data?: string;
      headers: Record<string, string>;
      method: string;
      url: string;
    }) => {
      frames.push({
        stage: input.additionalAuthenticationHeaders === undefined ? 'probe' : 'replay',
        headers: input.headers,
        data: input.data,
      });
      if (input.additionalAuthenticationHeaders !== undefined) {
        expect(input.additionalAuthenticationHeaders).toEqual({ Authorization: 'Payment CRED-ORDER' });
        return Promise.resolve({
          bytes: new Uint8Array(Buffer.from('paid')),
          contentType: 'text/plain',
          headers: new Headers(),
          status: 200,
        });
      }
      return Promise.resolve({
        bytes: new Uint8Array(),
        contentType: undefined,
        headers: new Headers({ 'WWW-Authenticate': renderChallengeHeader(challenge()) }),
        status: 402,
      });
    };
    const client = {
      createTransaction: () => {
        return Promise.resolve({ state: 'ready', credential: 'CRED-ORDER', transactionId: 'tx-order' });
      },
    };

    const terminal = (
      await collect(
        deps({
          client: client as unknown as MppClient,
          probeOptions: { method: 'POST', headers: {}, data },
          sellerTransport: { request },
        }),
      )
    ).at(-1);

    expect(frames.map((frame) => frame.stage)).toEqual(['probe', 'replay']);
    expect(frames.map((frame) => frame.data)).toEqual([data, data]);
    expect(frames[0]?.headers['Accept-Payment']).toBe(DEFAULT_ACCEPT_PAYMENT_HEADER);
    expect(frames[1]?.headers['Accept-Payment']).toBe(DEFAULT_ACCEPT_PAYMENT_HEADER);
    expect(terminal?.type).toBe('replayed');
  });

  it('uses a caller-supplied lowercase Accept-Payment header and preserves it through replay', async () => {
    const frames: Array<{ stage: 'probe' | 'replay'; headers: Record<string, string> }> = [];
    const request = (input: {
      additionalAuthenticationHeaders?: Record<string, string>;
      headers: Record<string, string>;
      method: string;
      url: string;
    }) => {
      frames.push({
        stage: input.additionalAuthenticationHeaders === undefined ? 'probe' : 'replay',
        headers: input.headers,
      });
      if (input.additionalAuthenticationHeaders !== undefined) {
        return Promise.resolve({
          bytes: new Uint8Array(Buffer.from('paid')),
          contentType: 'text/plain',
          headers: new Headers(),
          status: 200,
        });
      }
      return Promise.resolve({
        bytes: new Uint8Array(),
        contentType: undefined,
        headers: new Headers({ 'WWW-Authenticate': renderChallengeHeader(challenge()) }),
        status: 402,
      });
    };
    const client = {
      createTransaction: () => {
        return Promise.resolve({ state: 'ready', credential: 'CRED-ORDER', transactionId: 'tx-order' });
      },
    };

    const terminal = (
      await collect(
        deps({
          client: client as unknown as MppClient,
          sellerTransport: { request },
          probeOptions: { method: 'GET', headers: { 'accept-payment': 'tempo/charge' } },
        }),
      )
    ).at(-1);

    expect(frames[0]?.headers['accept-payment']).toBe('tempo/charge');
    expect(frames[1]?.headers['accept-payment']).toBe('tempo/charge');
    expect(terminal?.type).toBe('replayed');
  });

  it('narrows the injected header when a supported payment method filter is supplied', async () => {
    const frames: Array<{ stage: 'probe' | 'replay'; headers: Record<string, string> }> = [];
    const request = (input: {
      additionalAuthenticationHeaders?: Record<string, string>;
      headers: Record<string, string>;
      method: string;
      url: string;
    }) => {
      if (input.additionalAuthenticationHeaders === undefined) {
        frames.push({ stage: 'probe', headers: input.headers });
        return Promise.resolve({
          bytes: new Uint8Array(),
          contentType: undefined,
          headers: new Headers({ 'WWW-Authenticate': renderChallengeHeader(challenge()) }),
          status: 402,
        });
      }
      frames.push({ stage: 'replay', headers: input.headers });
      return Promise.resolve({
        bytes: new Uint8Array(Buffer.from('paid')),
        contentType: 'text/plain',
        headers: new Headers(),
        status: 200,
      });
    };
    const client = {
      createTransaction: () => {
        return Promise.resolve({ state: 'ready', credential: 'CRED-ORDER', transactionId: 'tx-order' });
      },
    };

    await collect(
      deps({
        client: client as unknown as MppClient,
        paymentMethodFilter: 'tempo',
        sellerTransport: { request },
      }),
    );

    expect(frames[0]?.headers['Accept-Payment']).toBe('tempo/charge');
  });

  it('pays a Tempo challenge when selected by payment method', async () => {
    let createdMethod: string | undefined;
    server.use(
      sellerWithChallenge('tempo'),
      http.post(`${INFLOW}/v1/transactions/mpp`, async ({ request }) => {
        const body = (await request.json()) as { challenge?: { method?: string } };
        createdMethod = body.challenge?.method;
        return HttpResponse.json({ state: 'ready', credential: 'CRED-TEMPO', transactionId: 'tx-tempo' });
      }),
    );
    const events = await collect(deps({ paymentMethodFilter: 'tempo' }));
    const terminal = events.at(-1);
    expect(createdMethod).toBe('tempo');
    expect(terminal?.type).toBe('replayed');
    if (terminal?.type === 'replayed') {
      expect(terminal.result.challengeId).toBe('chal-tempo');
    }
  });

  it('polls a pending transaction to ready, then pays', async () => {
    let gets = 0;
    server.use(
      sellerWithChallenge(),
      http.post(`${INFLOW}/v1/transactions/mpp`, () =>
        HttpResponse.json({ state: 'pending', transactionId: 'tx-2', approvalId: 'ap-2', retryAfterSeconds: 0 }),
      ),
      http.get(`${INFLOW}/v1/transactions/tx-2/mpp`, () => {
        gets += 1;
        if (gets < 3) return HttpResponse.json({ state: 'pending', transactionId: 'tx-2', retryAfterSeconds: 0 });
        return HttpResponse.json({ state: 'ready', credential: 'CRED-2', transactionId: 'tx-2' });
      }),
    );
    const events = await collect(deps());
    expect(events.map((e) => e.type)).toContain('created');
    expect(events.at(-1)?.type).toBe('replayed');
  });

  it('allows interactive approval waiting with interval zero and an explicit abort signal', async () => {
    const gets = vi.fn(() => HttpResponse.json({ state: 'ready', credential: 'CRED-2', transactionId: 'tx-2' }));
    server.use(
      sellerWithChallenge(),
      http.post(`${INFLOW}/v1/transactions/mpp`, () =>
        HttpResponse.json({ state: 'pending', transactionId: 'tx-2', approvalId: 'ap-2', retryAfterSeconds: 5 }),
      ),
      http.get(`${INFLOW}/v1/transactions/tx-2/mpp`, gets),
    );
    const events = await collect(deps({ interval: 0, awaitPayment: true, signal: new AbortController().signal }));
    expect(events.map((event) => event.type)).toContain('created');
    expect(events.at(-1)?.type).toBe('replayed');
    expect(gets).toHaveBeenCalledOnce();
  });

  it('stops at created for a pending transaction when awaitPayment is false (two-process)', async () => {
    server.use(
      sellerWithChallenge(),
      http.post(`${INFLOW}/v1/transactions/mpp`, () =>
        HttpResponse.json({ state: 'pending', transactionId: 'tx-3', approvalId: 'ap-3', retryAfterSeconds: 5 }),
      ),
    );
    const events = await collect(deps({ awaitPayment: false }));
    const terminal = events.at(-1);
    expect(terminal?.type).toBe('created');
    if (terminal?.type === 'created') {
      expect(terminal.created.state).toBe('pending');
      expect(terminal.created.approvalId).toBe('ap-3');
      expect(terminal.created.approvalUrl).toContain('ap-3');
    }
  });

  it('errors PAYMENT_FAILED on a failed transaction', async () => {
    server.use(
      sellerWithChallenge(),
      http.post(`${INFLOW}/v1/transactions/mpp`, () =>
        HttpResponse.json({
          state: 'failed',
          transactionId: 'tx-4',
          problem: {
            type: 'https://paymentauth.org/problems/verification-failed',
            title: 'fail',
            status: 402,
            detail: 'no funds',
          },
        }),
      ),
    );
    const terminal = (await collect(deps())).at(-1);
    expect(terminal).toEqual({ type: 'errored', code: 'PAYMENT_FAILED', message: 'no funds' });
  });

  it('short-circuits when the seller serves without payment', async () => {
    server.use(http.get(SELLER, () => new HttpResponse('FREE', { status: 200 })));
    const terminal = (await collect(deps())).at(-1);
    expect(terminal?.type).toBe('short-circuited');
    if (terminal?.type === 'short-circuited') expect(terminal.result.outcome).toBe('no-payment-required');
  });

  it('reports seller-rejected when the replay is non-2xx', async () => {
    server.use(
      http.get(SELLER, ({ request }) => {
        const auth = request.headers.get('authorization');
        if (auth !== null && /^payment\s/i.test(auth)) return new HttpResponse('nope', { status: 402 });
        return new HttpResponse(null, {
          status: 402,
          headers: { 'WWW-Authenticate': renderChallengeHeader(challenge()) },
        });
      }),
      http.post(`${INFLOW}/v1/transactions/mpp`, () =>
        HttpResponse.json({ state: 'ready', credential: 'CRED-R', transactionId: 'tx-5' }),
      ),
    );
    const terminal = (await collect(deps())).at(-1);
    expect(terminal?.type).toBe('rejected');
    if (terminal?.type === 'rejected') expect(terminal.result.outcome).toBe('seller-rejected');
  });

  it('errors NO_INFLOW_MATCH when the 402 carries only unsupported method challenges', async () => {
    server.use(sellerWithChallenge('other'));
    const terminal = (await collect(deps())).at(-1);
    expect(terminal?.type).toBe('errored');
    if (terminal?.type === 'errored') expect(terminal.code).toBe('NO_INFLOW_MATCH');
  });

  it('errors UNEXPECTED_PROBE_STATUS when the seller returns neither 2xx nor 402', async () => {
    server.use(http.get(SELLER, () => new HttpResponse('boom', { status: 500 })));
    const terminal = (await collect(deps())).at(-1);
    expect(terminal).toMatchObject({ type: 'errored', code: 'UNEXPECTED_PROBE_STATUS' });
  });

  it('errors INVALID_402 when the 402 carries no WWW-Authenticate header', async () => {
    server.use(http.get(SELLER, () => new HttpResponse(null, { status: 402 })));
    const terminal = (await collect(deps())).at(-1);
    expect(terminal).toMatchObject({ type: 'errored', code: 'INVALID_402' });
  });

  it('errors DECODE_FAILED when the 402 carries a malformed Payment challenge header', async () => {
    server.use(
      http.get(
        SELLER,
        () => new HttpResponse(null, { status: 402, headers: { 'WWW-Authenticate': 'Payment realm="mpp.test"' } }),
      ),
    );
    const terminal = (await collect(deps())).at(-1);
    expect(terminal).toMatchObject({ type: 'errored', code: 'DECODE_FAILED' });
  });

  it('pays the matching challenge when --currency selects it', async () => {
    server.use(
      sellerWithChallenge(),
      http.post(`${INFLOW}/v1/transactions/mpp`, () =>
        HttpResponse.json({ state: 'ready', credential: 'CRED-C', transactionId: 'tx-c' }),
      ),
    );
    const terminal = (await collect(deps({ currencyFilter: 'USDC' }))).at(-1);
    expect(terminal?.type).toBe('replayed');
  });

  it('errors NO_FILTERED_MATCH when --currency matches no supported MPP challenge', async () => {
    server.use(sellerWithChallenge());
    const terminal = (await collect(deps({ currencyFilter: 'EUR' }))).at(-1);
    expect(terminal).toMatchObject({ type: 'errored', code: 'NO_FILTERED_MATCH' });
  });

  it('requires an option id when multiple subscription offers remain', async () => {
    const headers = new Headers();
    headers.append('WWW-Authenticate', renderChallengeHeader(subscriptionChallenge('day')));
    headers.append('WWW-Authenticate', renderChallengeHeader(subscriptionChallenge('month')));
    const terminal = (
      await collect(
        deps({
          intentFilter: 'subscription',
          sellerTransport: {
            request: () => Promise.resolve({ bytes: new Uint8Array(), contentType: undefined, headers, status: 402 }),
          },
        }),
      )
    ).at(-1);

    expect(terminal).toMatchObject({ type: 'errored', code: 'SUBSCRIPTION_OPTION_AMBIGUOUS' });
  });

  it.each(['missing-resource', 'rejected-authorization'] as const)(
    'does not create a charge or replay when subscription authorization is unavailable: %s',
    async (scenario) => {
      const recurring = subscriptionChallenge('month');
      const request = vi.fn(() =>
        Promise.resolve({
          bytes: new Uint8Array(),
          contentType: undefined,
          headers: new Headers({ 'WWW-Authenticate': renderChallengeHeader(recurring) }),
          status: 402,
        }),
      );
      const authorize = vi.fn().mockRejectedValue('authorization unavailable');
      const subscriptions = {
        authorize,
        cancel: vi.fn(),
        get: vi.fn(),
        list: vi.fn(),
      };
      const create = vi.fn(() => HttpResponse.json({ state: 'pending', transactionId: 'unexpected' }));
      server.use(http.post(`${INFLOW}/v1/transactions/mpp`, create));

      const events = await collect(
        deps({
          intentFilter: 'subscription',
          subscriptionId: 'sub-1',
          ...(scenario === 'missing-resource' ? {} : { subscriptions }),
          sellerTransport: { request },
        }),
      );

      expect(events.at(-1)).toMatchObject({
        type: 'errored',
        message:
          scenario === 'missing-resource'
            ? 'Subscription authorization resource is unavailable.'
            : 'No challenge matches this subscription.',
      });
      expect(create).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledOnce();
      expect(authorize).toHaveBeenCalledTimes(scenario === 'missing-resource' ? 0 : 1);
    },
  );

  it('selects the current subscription challenge matching the stable option id', async () => {
    const daily = subscriptionChallenge('day');
    const monthly = subscriptionChallenge('month');
    const headers = new Headers();
    headers.append('WWW-Authenticate', renderChallengeHeader(daily));
    headers.append('WWW-Authenticate', renderChallengeHeader(monthly));
    let selectedId: string | undefined;
    const client = {
      createTransaction: ({ challenge: selected }: { challenge: MppChallenge }) => {
        selectedId = selected.id;
        return Promise.resolve({ state: 'pending', transactionId: 'tx-selected' });
      },
    };
    const optionId = subscriptionOptionFingerprint(monthly)?.optionId;
    if (optionId === undefined) throw new Error('Expected a subscription option ID.');

    await collect(
      deps({
        client: client as unknown as MppClient,
        intentFilter: 'subscription',
        optionIdFilter: optionId,
        awaitPayment: false,
        sellerTransport: {
          request: () => Promise.resolve({ bytes: new Uint8Array(), contentType: undefined, headers, status: 402 }),
        },
      }),
    );

    expect(selectedId).toBe('subscription-month');
  });

  it('treats duplicate subscription terms as one option and selects the first challenge', async () => {
    const first = subscriptionChallenge('month');
    const duplicate = { ...first, id: 'subscription-month-duplicate' };
    const headers = new Headers();
    headers.append('WWW-Authenticate', renderChallengeHeader(first));
    headers.append('WWW-Authenticate', renderChallengeHeader(duplicate));
    let selectedId: string | undefined;
    const client = {
      createTransaction: ({ challenge: selected }: { challenge: MppChallenge }) => {
        selectedId = selected.id;
        return Promise.resolve({ state: 'pending', transactionId: 'tx-selected' });
      },
    };

    const terminal = (
      await collect(
        deps({
          client: client as unknown as MppClient,
          intentFilter: 'subscription',
          awaitPayment: false,
          sellerTransport: {
            request: () => Promise.resolve({ bytes: new Uint8Array(), contentType: undefined, headers, status: 402 }),
          },
        }),
      )
    ).at(-1);

    expect(selectedId).toBe(first.id);
    expect(terminal).not.toMatchObject({ type: 'errored', code: 'SUBSCRIPTION_OPTION_AMBIGUOUS' });
  });

  it('maps a thrown createTransaction error into a PAYMENT_FAILED frame', async () => {
    server.use(
      sellerWithChallenge(),
      http.post(`${INFLOW}/v1/transactions/mpp`, () => new HttpResponse('nope', { status: 500 })),
    );
    const terminal = (await collect(deps())).at(-1);
    expect(terminal).toMatchObject({ type: 'errored', code: 'PAYMENT_FAILED' });
  });

  it('reports an unknown outcome when the credential-bearing replay transport fails', async () => {
    const requests: Array<{
      additionalAuthenticationHeaders?: Record<string, string>;
      headers: Record<string, string>;
      transactionId?: string;
    }> = [];
    server.use(
      http.post(`${INFLOW}/v1/transactions/mpp`, () =>
        HttpResponse.json({ state: 'ready', credential: 'CRED-UNKNOWN', transactionId: 'tx-unknown' }),
      ),
    );
    const terminal = (
      await collect(
        deps({
          probeOptions: { method: 'GET', headers: { Authorization: 'Bearer caller', 'X-Test': 'yes' } },
          sellerTransport: {
            request: (input) => {
              requests.push(input);
              if (requests.length === 1) {
                return Promise.resolve({
                  bytes: new Uint8Array(),
                  contentType: undefined,
                  headers: new Headers({ 'WWW-Authenticate': renderChallengeHeader(challenge()) }),
                  status: 402,
                });
              }
              return Promise.reject(new Error('connection reset'));
            },
          },
        }),
      )
    ).at(-1);

    expect(terminal).toEqual({
      type: 'errored',
      code: 'PAYMENT_REPLAY_OUTCOME_UNKNOWN',
      message: PAYMENT_REPLAY_OUTCOME_UNKNOWN_MESSAGE,
    });
    expect(requests[1]).toMatchObject({
      additionalAuthenticationHeaders: { Authorization: 'Payment CRED-UNKNOWN' },
      headers: { 'X-Test': 'yes' },
      transactionId: 'tx-unknown',
    });
  });

  it('preserves seller authentication failures during the credential-bearing replay', async () => {
    let requestCount = 0;
    server.use(
      http.post(`${INFLOW}/v1/transactions/mpp`, () =>
        HttpResponse.json({ state: 'ready', credential: 'CRED-AUTH', transactionId: 'tx-auth' }),
      ),
    );
    const terminal = (
      await collect(
        deps({
          sellerTransport: {
            request: () => {
              requestCount += 1;
              if (requestCount === 1) {
                return Promise.resolve({
                  bytes: new Uint8Array(),
                  contentType: undefined,
                  headers: new Headers({ 'WWW-Authenticate': renderChallengeHeader(challenge()) }),
                  status: 402,
                });
              }
              return Promise.reject(new SellerAuthenticationError('AEP_APPROVAL_DENIED', 'The approval was denied.'));
            },
          },
        }),
      )
    ).at(-1);

    expect(terminal).toEqual({
      type: 'errored',
      code: 'AEP_APPROVAL_DENIED',
      message: 'The approval was denied.',
    });
  });

  it('reports a local output-file failure as PAYMENT_FAILED after a successful seller replay', async () => {
    const missingDirectory = await mkdtemp(join(tmpdir(), 'missing-mpp-output-'));
    await rm(missingDirectory, { recursive: true });
    server.use(
      sellerWithChallenge(),
      http.post(`${INFLOW}/v1/transactions/mpp`, () =>
        HttpResponse.json({ state: 'ready', credential: 'CRED-OUTPUT' }),
      ),
    );
    const terminal = (await collect(deps({ outputFile: join(missingDirectory, 'response.txt') }))).at(-1);

    expect(terminal).toMatchObject({ type: 'errored', code: 'PAYMENT_FAILED' });
  });

  it('errors PAYMENT_FAILED when a pending transaction carries no transactionId to poll', async () => {
    server.use(
      sellerWithChallenge(),
      http.post(`${INFLOW}/v1/transactions/mpp`, () => HttpResponse.json({ state: 'pending' })),
    );
    const terminal = (await collect(deps())).at(-1);
    expect(terminal).toMatchObject({ type: 'errored', code: 'PAYMENT_FAILED' });
  });

  it('errors POLLING_TIMEOUT when a pending transaction never reaches ready', async () => {
    server.use(
      sellerWithChallenge(),
      http.post(`${INFLOW}/v1/transactions/mpp`, () =>
        HttpResponse.json({ state: 'pending', transactionId: 'tx-to', retryAfterSeconds: 0 }),
      ),
      http.get(`${INFLOW}/v1/transactions/tx-to/mpp`, () =>
        HttpResponse.json({ state: 'pending', transactionId: 'tx-to', retryAfterSeconds: 0 }),
      ),
    );
    const terminal = (await collect(deps({ maxAttempts: 2 }))).at(-1);
    expect(terminal).toMatchObject({ type: 'errored', code: 'POLLING_TIMEOUT' });
  });

  it.each(['pending', 'ready'] as const)('runs approval timeout cleanup only while waiting: %s', async (state) => {
    const onApprovalTimeout = vi.fn(() => Promise.resolve('Cancellation outcome'));
    server.use(
      sellerWithChallenge(),
      http.post(`${INFLOW}/v1/transactions/mpp`, () =>
        HttpResponse.json({ state: 'pending', transactionId: 'tx-cleanup', approvalId: 'ap-cleanup' }),
      ),
      http.get(`${INFLOW}/v1/transactions/tx-cleanup/mpp`, () =>
        HttpResponse.json({ state, transactionId: 'tx-cleanup', ...(state === 'ready' ? { credential: 'CRED' } : {}) }),
      ),
    );
    const events = await collect(deps({ maxAttempts: 1, onApprovalTimeout }));
    if (state === 'pending') {
      expect(onApprovalTimeout).toHaveBeenCalledOnce();
      expect(onApprovalTimeout).toHaveBeenCalledWith('ap-cleanup');
      expect(events.at(-1)).toMatchObject({
        type: 'errored',
        code: 'POLLING_TIMEOUT',
        message: 'Cancellation outcome',
      });
    } else {
      expect(onApprovalTimeout).not.toHaveBeenCalled();
      expect(events.at(-1)).toMatchObject({ type: 'replayed' });
    }
  });

  it('errors PAYMENT_EXPIRED when the created transaction is already expired', async () => {
    server.use(
      sellerWithChallenge(),
      http.post(`${INFLOW}/v1/transactions/mpp`, () => HttpResponse.json({ state: 'expired', transactionId: 'tx-x' })),
    );
    const terminal = (await collect(deps())).at(-1);
    expect(terminal).toMatchObject({ type: 'errored', code: 'PAYMENT_EXPIRED' });
  });

  it('errors PAYMENT_FAILED when a ready transaction arrives without a credential', async () => {
    server.use(
      sellerWithChallenge(),
      http.post(`${INFLOW}/v1/transactions/mpp`, () => HttpResponse.json({ state: 'ready', transactionId: 'tx-nc' })),
    );
    const terminal = (await collect(deps())).at(-1);
    expect(terminal).toMatchObject({ type: 'errored', code: 'PAYMENT_FAILED' });
  });

  it('surfaces a decoded settlement summary from the Payment-Receipt header on a paid response', async () => {
    const receipt: MppReceipt = {
      challengeId: 'chal-inflow',
      method: 'inflow',
      reference: 'ref-42',
      settlement: { amount: '10.5', currency: 'USDC' },
      status: 'success',
      timestamp: '2025-01-01T00:00:00Z',
    };
    server.use(
      http.get(SELLER, ({ request }) => {
        const auth = request.headers.get('authorization');
        if (auth !== null && /^payment\s/i.test(auth)) {
          return new HttpResponse('PAID-BODY', {
            status: 200,
            headers: { 'Content-Type': 'text/plain', [HEADERS.PAYMENT_RECEIPT]: encode(receipt) },
          });
        }
        return new HttpResponse(null, {
          status: 402,
          headers: { 'WWW-Authenticate': renderChallengeHeader(challenge()) },
        });
      }),
      http.post(`${INFLOW}/v1/transactions/mpp`, () =>
        HttpResponse.json({ state: 'ready', credential: 'CRED-S', transactionId: 'tx-s' }),
      ),
    );
    const terminal = (await collect(deps())).at(-1);
    expect(terminal?.type).toBe('replayed');
    if (terminal?.type === 'replayed') {
      expect(terminal.result.settled).toEqual({
        amount: '10.5',
        currency: 'USDC',
        reference: 'ref-42',
        status: 'success',
        timestamp: '2025-01-01T00:00:00Z',
      });
    }
  });
});

describe('reduceMppPay', () => {
  const noPayment = {
    outcome: 'no-payment-required' as const,
    url: 'u',
    method: 'GET',
    status: 200,
    contentType: undefined,
    bodySizeBytes: 0,
  };
  const created = {
    transactionId: 'tx-1',
    state: 'pending' as const,
    challenge: { id: 'c', realm: 'r', method: 'inflow', intent: 'charge' },
  };

  it('decoded → decoded phase', () => {
    const challenge = { id: 'c', realm: 'r', method: 'inflow', intent: 'charge' };
    expect(reduceMppPay({ kind: 'probing' }, { type: 'decoded', challenge })).toEqual({ kind: 'decoded', challenge });
  });

  it('created → created phase', () => {
    expect(reduceMppPay({ kind: 'probing' }, { type: 'created', created })).toEqual({ kind: 'created', created });
  });

  it('replayed → success phase', () => {
    const result = {
      outcome: 'paid' as const,
      url: 'u',
      method: 'GET',
      transactionId: 'tx-1',
      challengeId: 'c',
      intent: 'charge',
      credential: 'CRED',
      responseStatus: 200,
      responseContentType: undefined,
      bodySizeBytes: 3,
    };
    expect(reduceMppPay({ kind: 'probing' }, { type: 'replayed', result })).toEqual({ kind: 'success', result });
  });

  it('rejected → seller-rejected phase', () => {
    const result = {
      outcome: 'seller-rejected' as const,
      url: 'u',
      method: 'GET',
      transactionId: 'tx-1',
      challengeId: 'c',
      responseStatus: 402,
      responseContentType: undefined,
      bodySizeBytes: 0,
    };
    expect(reduceMppPay({ kind: 'probing' }, { type: 'rejected', result })).toEqual({
      kind: 'seller-rejected',
      result,
    });
  });

  it('short-circuited → no-payment-final phase', () => {
    expect(reduceMppPay({ kind: 'probing' }, { type: 'short-circuited', result: noPayment })).toEqual({
      kind: 'no-payment-final',
      result: noPayment,
    });
  });

  it('errored → error phase', () => {
    expect(reduceMppPay({ kind: 'probing' }, { type: 'errored', code: 'X', message: 'm' })).toEqual({
      kind: 'error',
      code: 'X',
      message: 'm',
    });
  });

  it('returns the prior state for an unrecognised event (default branch)', () => {
    const prior = { kind: 'probing' } as const;
    expect(reduceMppPay(prior, { type: 'bogus' } as never)).toBe(prior);
  });
});

describe('mapMppError', () => {
  it('uses the message of a thrown Error', () => {
    expect(mapMppError(new Error('boom'))).toEqual({ code: 'PAYMENT_FAILED', message: 'boom' });
  });

  it('stringifies a non-Error throwable', () => {
    expect(mapMppError('plain')).toEqual({ code: 'PAYMENT_FAILED', message: 'plain' });
  });
});

describe('buildSettlement', () => {
  it('returns undefined when the Payment-Receipt header is absent', () => {
    expect(buildSettlement(new Headers())).toBeUndefined();
  });

  it('returns undefined when the header value is not a decodable receipt', () => {
    const headers = new Headers({ [HEADERS.PAYMENT_RECEIPT]: 'a' });
    expect(buildSettlement(headers)).toBeUndefined();
  });

  it('returns undefined when a core receipt has no settlement extension', () => {
    const headers = new Headers({
      [HEADERS.PAYMENT_RECEIPT]: encode({
        method: 'tempo',
        reference: 'ref-8',
        status: 'success',
        timestamp: '2025-02-02T00:00:00Z',
      }),
    });
    expect(buildSettlement(headers)).toBeUndefined();
  });

  it('projects the populated receipt fields into a compact settlement', () => {
    const receipt: MppReceipt = {
      challengeId: 'chal-1',
      externalId: 'seller-plan',
      method: 'inflow',
      reference: 'ref-9',
      settlement: { amount: '10.5', currency: 'USDC' },
      status: 'success',
      timestamp: '2025-02-02T00:00:00Z',
      subscriptionId: 'subscription-id',
    };
    const headers = new Headers({ [HEADERS.PAYMENT_RECEIPT]: encode(receipt) });
    expect(buildSettlement(headers)).toEqual({
      reference: 'ref-9',
      status: 'success',
      timestamp: '2025-02-02T00:00:00Z',
      amount: '10.5',
      currency: 'USDC',
      externalId: 'seller-plan',
      subscriptionId: 'subscription-id',
    });
  });

  it('preserves Tempo settlement identifiers', () => {
    const receipt: MppReceipt = {
      challengeId: 'chal-2',
      method: 'tempo',
      reference: 'ref-10',
      settlement: { amount: '1000', currency: '0x20c0000000000000000000000000000000000000' },
      status: 'success',
      timestamp: '2025-02-02T00:00:00Z',
    };
    const headers = new Headers({ [HEADERS.PAYMENT_RECEIPT]: encode(receipt) });
    expect(buildSettlement(headers)).toEqual({
      reference: 'ref-10',
      status: 'success',
      timestamp: '2025-02-02T00:00:00Z',
      amount: '1000',
      currency: '0x20c0000000000000000000000000000000000000',
    });
  });
});
