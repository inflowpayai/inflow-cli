import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decode, encode, parseChallengeHeader, renderChallengeHeader } from '@inflowpayai/mpp';
import type { SellerRequestInput, SellerRequestResult } from '@inflowpayai/inflow-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LinkCli } from '../../../../src/commands/mpp/link-cli.js';
import { LinkPayments, linkState, supportsLinkCharge } from '../../../../src/commands/mpp/link-payment.js';

const url = 'https://seller.example/paid';
const id = 'lsrq_test';
const token = 'spt_secret';
const terms = { networkId: 'profile_test_seller', amount: 100, currency: 'usd' };
const snapshot = {
  id,
  status: 'approved',
  network_id: terms.networkId,
  amount: 100,
  currency: 'usd',
  credential_type: 'shared_payment_token' as const,
};
const input = { method: 'POST', data: '{"private":true}', headers: { 'X-Api-Key': 'original-secret' } };
const output = { showBody: true };

it.each([
  ['created', 'pending'],
  ['pending_approval', 'pending'],
  ['approved', 'ready'],
  ['expired', 'expired'],
  ['denied', 'failed'],
  ['canceled', 'failed'],
  ['submitted', 'failed'],
  ['future_status', 'failed'],
])('maps Link %s to MPP %s without reporting settlement', (status, state) => {
  const result = linkState({ ...snapshot, status });
  expect(result).toMatchObject({ state });
  expect(result).not.toHaveProperty('outcome', 'paid');
});

it.each([
  ['auto_resume', 'https://app.link.com/verify', null, 'pending', true],
  ['auto_resume', 'https://example.invalid/verify', null, 'pending', false],
  ['auto_resume', null, null, 'pending', false],
  ['auto_resume', 'https://app.link.com/verify', '2000-01-01T00:00:00Z', 'failed', false],
  ['create_new_spend_request', null, null, 'failed', false],
])('maps Link action %s without approving or replacing the request', (resolution, url, expiry, state, hasUrl) => {
  const result = linkState({
    ...snapshot,
    status: 'requires_action',
    status_details: { requires_action: { next_action: { resolution, action_url: url, expires_at: expiry } } },
  });
  expect(result).toMatchObject({ state, outcome: 'verification-required' });
  expect('verification_url' in result).toBe(hasUrl);
});

function challenge(
  amount = '100',
  profile = terms.networkId,
  paymentMethodTypes = ['card', 'link'],
  descriptions: { header?: string; request?: unknown; livemode?: boolean } = {},
  currency = 'usd',
  realm = 'seller.example',
) {
  return renderChallengeHeader({
    id: 'challenge',
    method: 'stripe',
    intent: 'charge',
    realm,
    ...(descriptions.header === undefined ? {} : { description: descriptions.header }),
    request: encode({
      amount,
      currency,
      description: descriptions.request,
      methodDetails: {
        networkId: profile,
        paymentMethodTypes,
        ...(descriptions.livemode === undefined ? {} : { livemode: descriptions.livemode }),
      },
    }),
  });
}

function response(status: number, headers: Record<string, string>, body = ''): SellerRequestResult {
  return { status, headers: new Headers(headers), contentType: undefined, bytes: Buffer.from(body) };
}

function receipt(challengeId = 'challenge') {
  return encode({
    method: 'stripe',
    status: 'success',
    challengeId,
    reference: 'pi_test',
    timestamp: '2026-01-01T00:00:00Z',
  });
}

describe('Stripe Link payment lifecycle', () => {
  it('excludes unusable targets, malformed terms, and profiles for the other environment from default selection', () => {
    const stripe = parseChallengeHeader(challenge());
    expect(payments.supportsCharge(stripe, url, input)).toBe(true);
    expect(payments.supportsCharge(stripe, 'http://seller.example/paid', input)).toBe(false);
    expect(payments.supportsCharge({ ...stripe, request: 'invalid' }, url, input)).toBe(false);
    expect(payments.supportsCharge(parseChallengeHeader(challenge('100', 'profile_live')), url, input)).toBe(false);
  });
  let directory: string;
  let link: LinkCli;
  let spies: ReturnType<typeof mockLink>;
  let payments: LinkPayments;
  const seller = vi.fn<(request: SellerRequestInput) => Promise<SellerRequestResult>>();
  const transport = { request: seller };

  function mockLink(link: LinkCli) {
    return {
      check: vi.spyOn(link, 'check').mockResolvedValue(undefined),
      card: vi.spyOn(link, 'cardId').mockResolvedValue('pm_test'),
      create: vi.spyOn(link, 'createRequest').mockResolvedValue({ ...snapshot, status: 'created' }),
      approval: vi.spyOn(link, 'requestApproval').mockResolvedValue('https://app.link.com/approve'),
      status: vi.spyOn(link, 'status').mockResolvedValue(snapshot),
      cancel: vi.spyOn(link, 'cancel').mockResolvedValue(undefined),
      redeem: vi.spyOn(link, 'withApprovedToken').mockImplementation((_terms, redeem) => redeem(token)),
    };
  }

  beforeEach(async () => {
    seller.mockReset();
    seller.mockImplementation(() => Promise.resolve(response(402, { 'www-authenticate': challenge() })));
    directory = await mkdtemp(join(tmpdir(), 'inflow-link-test-'));
    link = new LinkCli();
    spies = mockLink(link);
    payments = new LinkPayments('sandbox', link, directory);
  });

  afterEach(async () => rm(directory, { recursive: true, force: true }));

  it.each(['sandbox', 'production'] as const)(
    'checks Stripe mode before selection and payment in %s',
    async (environment) => {
      const profile = environment === 'sandbox' ? terms.networkId : 'profile_live';
      const service = new LinkPayments(environment, link, directory);
      const offer = (livemode: boolean) => parseChallengeHeader(challenge('100', profile, ['card'], { livemode }));
      const bad = offer(environment === 'sandbox');
      expect(service.supportsCharge(bad, url, input)).toBe(false);
      expect(service.supportsCharge(offer(environment === 'production'), url, input)).toBe(true);
      await expect(service.pay(url, input, transport, { challenge: bad, cardId: 'pm_test' })).rejects.toMatchObject({
        code: 'LINK_OFFER_ENVIRONMENT_MISMATCH',
      });
      expect(spies.create).not.toHaveBeenCalled();
    },
  );

  it('skips a contradictory offer and refuses redemption if only that offer remains', async () => {
    const bad = challenge('100', terms.networkId, ['card'], { livemode: true });
    const good = challenge('100', terms.networkId, ['card'], { livemode: false });
    seller.mockResolvedValueOnce(response(402, { 'www-authenticate': bad + ', ' + good }));
    await payments.pay(url, input, transport);
    expect(spies.create).toHaveBeenCalledOnce();
    seller.mockResolvedValueOnce(response(402, { 'www-authenticate': bad }));
    await expect(payments.fetch(id, url, input, transport, output)).rejects.toMatchObject({
      code: 'LINK_OFFER_UNAVAILABLE',
    });
    expect(spies.redeem).not.toHaveBeenCalled();
  });

  it('keeps a non-secret binding and uses the same Link ID across the lifecycle', async () => {
    await expect(payments.pay(url, input, transport)).resolves.toMatchObject({
      spend_request_id: id,
      environment: 'sandbox',
      state: 'pending',
    });
    const context = spies.create.mock.calls[0]?.[0].context ?? '';
    expect(context).toContain('test payment of $1.00 USD to seller.example');
    expect(context.length).toBeGreaterThanOrEqual(100);
    expect(context).not.toContain('Seller description');
    expect(await readFile(join(directory, `${id}.json`), 'utf8')).not.toMatch(/secret|seller\.example|private|spt_/);
    await expect(payments.status(id)).resolves.toEqual({ provider: 'link', spend_request_id: id, state: 'ready' });
    await expect(payments.cancel(id)).resolves.toMatchObject({ spend_request_id: id, cancelled: true });
    expect(spies.cancel).toHaveBeenCalledWith(id);
    expect(seller.mock.calls[0]?.[0].headers['accept-payment']).toBe('stripe/charge');
  });

  it('chooses the first eligible offer and redeems its approved terms when the seller reorders offers', async () => {
    const approved = challenge();
    const other = challenge('200');
    seller
      .mockResolvedValueOnce(
        response(402, {
          'www-authenticate': [challenge('100', 'profile_live'), approved, other].join(', '),
        }),
      )
      .mockResolvedValueOnce(response(402, { 'www-authenticate': [other, approved].join(', ') }))
      .mockResolvedValueOnce(response(200, { 'payment-receipt': receipt() }, 'paid'));

    await expect(payments.pay(url, input, transport)).resolves.toMatchObject({ state: 'pending' });
    expect(spies.create).toHaveBeenCalledWith(expect.objectContaining(terms));
    await expect(payments.fetch(id, url, input, transport, output)).resolves.toMatchObject({ outcome: 'paid' });
    expect(spies.redeem).toHaveBeenCalledWith({ id, ...terms }, expect.any(Function), expect.any(Function));
    const authorization = seller.mock.calls[2]?.[0].additionalAuthenticationHeaders?.['Authorization'] ?? '';
    expect(decode(authorization.slice(8))).toMatchObject({
      challenge: { request: parseChallengeHeader(approved).request },
    });
  });

  it('creates, approves and submits a live charge from the original production request', async () => {
    const networkId = 'profile_1Live';
    const liveUrl = `${url}?key=private-query`;
    const realm = 'https://seller.example/demo/paid';
    const offer = challenge('100', networkId, ['card'], {}, 'usd', realm);
    expect(supportsLinkCharge(parseChallengeHeader(offer), liveUrl)).toBe(true);
    const live = new LinkPayments('production', link, directory);
    const approved = { ...snapshot, network_id: networkId };
    spies.create.mockResolvedValueOnce({ ...approved, status: 'created' });
    spies.status.mockResolvedValueOnce(approved);
    seller
      .mockResolvedValueOnce(
        response(402, {
          'www-authenticate': challenge(
            '100',
            networkId,
            ['card'],
            { header: 'Test widgets resource', request: 'Alternate description' },
            'usd',
            realm,
          ),
        }),
      )
      .mockResolvedValueOnce(response(402, { 'www-authenticate': offer }))
      .mockResolvedValueOnce(response(200, { 'payment-receipt': receipt() }, 'paid'));
    await expect(live.pay(liveUrl, input, transport)).resolves.toMatchObject({
      environment: 'production',
      spend_request_id: id,
      state: 'pending',
    });
    expect(spies.create).toHaveBeenCalledWith(
      expect.objectContaining({
        environment: 'production',
        networkId,
        amount: 100,
        currency: 'usd',
        context:
          'Approve a one-time payment of $1.00 USD to seller.example. Seller description: “Test widgets resource”. Your Link payment method will be charged when the seller completes the payment.',
      }),
    );
    expect(spies.approval).toHaveBeenCalledWith(id);
    await expect(live.fetch(id, liveUrl, input, transport, output)).resolves.toMatchObject({
      outcome: 'paid',
      body: 'paid',
    });
    expect(seller).toHaveBeenLastCalledWith(expect.objectContaining({ ...input, url: liveUrl }));
    const authorization = seller.mock.lastCall?.[0].additionalAuthenticationHeaders?.['Authorization'];
    expect(decode(authorization?.slice('Payment '.length) ?? '', 'test credential')).toMatchObject({
      challenge: { realm },
    });
  });

  it.each([
    ['USD without a description', 'usd', {}, '$1.00 USD', ''],
    [
      'request description',
      'usd',
      { request: '  Test\nwidgets \u202e' },
      '$1.00 USD',
      ' Seller description: “Test widgets”.',
    ],
    ['non-USD amount', 'jpy', { request: 42 }, '100 minor units of JPY', ''],
  ] as const)(
    'builds approval context for %s without changing the amount sent to Link',
    async (_label, currency, descriptions, price, description) => {
      const networkId = 'profile_1Live';
      const live = new LinkPayments('production', link, directory);
      spies.create.mockResolvedValueOnce({ ...snapshot, network_id: networkId, currency, status: 'created' });
      seller.mockResolvedValueOnce(
        response(402, { 'www-authenticate': challenge('100', networkId, ['card'], descriptions, currency) }),
      );
      await live.pay(url, input, transport);
      const args = spies.create.mock.calls[0]?.[0];
      expect(args?.amount).toBe(100);
      expect(args?.currency).toBe(currency);
      expect(args?.context).toBe(
        `Approve a one-time payment of ${price} to seller.example.${description} Your Link payment method will be charged when the seller completes the payment.`,
      );
      expect(args?.context.length).toBeGreaterThanOrEqual(100);
    },
  );

  it('refuses a cross-environment continuation before contacting Link or the seller', async () => {
    await payments.pay(url, input, transport);
    const live = new LinkPayments('production', link, directory);
    seller.mockClear();
    const mismatch = { code: 'LINK_ENVIRONMENT_MISMATCH' };
    await expect(live.status(id)).rejects.toMatchObject(mismatch);
    await expect(live.fetch(id, url, input, transport, output)).rejects.toMatchObject(mismatch);
    await expect(live.cancel(id)).rejects.toMatchObject(mismatch);
    expect(spies.status).not.toHaveBeenCalled();
    expect(spies.cancel).not.toHaveBeenCalled();
    expect(seller).not.toHaveBeenCalled();
  });

  it.each(['production', 'sandbox'] as const)('refuses an offer for the other mode in %s', async (environment) => {
    const networkId = environment === 'production' ? terms.networkId : 'profile_1Live';
    seller.mockResolvedValueOnce(response(402, { 'www-authenticate': challenge('100', networkId) }));
    await expect(new LinkPayments(environment, link, directory).pay(url, input, transport)).rejects.toMatchObject({
      code: 'LINK_OFFER_ENVIRONMENT_MISMATCH',
    });
    expect(spies.create).not.toHaveBeenCalled();
  });

  it('does not ask for approval when Link returns different terms', async () => {
    spies.create.mockResolvedValueOnce({ ...snapshot, status: 'created', amount: 200 });
    await expect(payments.pay(url, input, transport)).rejects.toMatchObject({ code: 'LINK_REQUEST_TERMS_INVALID' });
    expect(spies.approval).not.toHaveBeenCalled();
  });

  it('reports the request ID when approval could not be requested', async () => {
    spies.approval.mockRejectedValueOnce(new Error('internal error'));
    await expect(payments.pay(url, input, transport)).rejects.toThrow(`Check Link request ${id}`);
  });

  it('saves a verification state returned by creation without requesting approval again', async () => {
    const verification = {
      ...snapshot,
      status: 'requires_action',
      status_details: {
        requires_action: { next_action: { resolution: 'auto_resume', action_url: 'https://app.link.com/verify' } },
      },
    };
    spies.create.mockResolvedValueOnce(verification);
    await expect(payments.pay(url, input, transport)).resolves.toMatchObject({
      spend_request_id: id,
      state: 'pending',
      outcome: 'verification-required',
    });
    expect(spies.approval).not.toHaveBeenCalled();
    spies.status.mockResolvedValueOnce(verification);
    await expect(payments.status(id)).resolves.toMatchObject({ outcome: 'verification-required' });
  });

  it('rejects insecure targets and unknown continuations', async () => {
    await expect(payments.pay('http://seller.example/paid', input, transport)).rejects.toMatchObject({
      code: 'LINK_INVALID_TARGET',
    });
    await expect(payments.status(id)).rejects.toMatchObject({ code: 'LINK_REQUEST_NOT_FOUND' });
    await expect(payments.status('lsrq_../test')).rejects.toMatchObject({ code: 'LINK_REQUEST_INVALID' });
    expect(seller).not.toHaveBeenCalled();
  });

  it.each(['app.inflowpay.ai', 'api.inflowpay.ai', 'app.inflowpay.ai.'])(
    'rejects InFlow production host %s before contacting Link or the seller',
    async (host) => {
      await expect(payments.pay(`https://${host}/test/mpp-widgets/`, input, transport)).rejects.toMatchObject({
        code: 'LINK_TEST_PRODUCTION_TARGET',
      });
      expect(spies.check).not.toHaveBeenCalled();
      expect(seller).not.toHaveBeenCalled();
    },
  );

  it('does not overwrite an existing continuation if Link returns a duplicate ID', async () => {
    await payments.pay(url, input, transport);
    await expect(payments.pay(url, input, transport)).rejects.toMatchObject({ code: 'LINK_REQUEST_NOT_SAVED' });
  });

  it('refuses a seller payment header collision before creating or requesting approval', async () => {
    const authorization = { ...input, headers: { authorization: 'Bearer original' } };
    await expect(payments.pay(url, authorization, transport)).rejects.toMatchObject({ code: 'LINK_HEADER_CONFLICT' });
    expect(spies.create).not.toHaveBeenCalled();
    expect(spies.approval).not.toHaveBeenCalled();
  });

  it('allows bearer authorization when the seller selects a separate payment header, but checks again on fetch', async () => {
    const authorization = { ...input, headers: { Authorization: 'Bearer original' } };
    const separateHeader = { ...parseChallengeHeader(challenge()), header: 'Payment-Authorization' };
    expect(payments.supportsCharge(separateHeader, url, authorization)).toBe(true);
    seller.mockResolvedValueOnce(response(402, { 'www-authenticate': renderChallengeHeader(separateHeader) }));
    await expect(payments.pay(url, authorization, transport)).resolves.toMatchObject({ state: 'pending' });
    expect(spies.approval).toHaveBeenCalledOnce();
    await expect(payments.fetch(id, url, authorization, transport, output)).rejects.toMatchObject({
      code: 'LINK_HEADER_CONFLICT',
    });
    expect(spies.redeem).not.toHaveBeenCalled();
  });

  it('withholds a seller body that echoes the token', async () => {
    await payments.pay(url, input, transport);
    seller
      .mockResolvedValueOnce(response(402, { 'www-authenticate': challenge() }))
      .mockResolvedValueOnce(response(200, { 'payment-receipt': receipt() }, token));
    const result = await payments.fetch(id, url, input, transport, output);
    expect(result).toMatchObject({ outcome: 'paid' });
    expect(result).not.toHaveProperty('body');
  });

  it('reports a local output error without relabeling the payment as rejected', async () => {
    await payments.pay(url, input, transport);
    seller
      .mockResolvedValueOnce(response(402, { 'www-authenticate': challenge() }))
      .mockResolvedValueOnce(response(200, { 'payment-receipt': receipt() }, 'paid'));
    await expect(
      payments.fetch(id, url, input, transport, { showBody: false, outputFile: directory }),
    ).rejects.toMatchObject({ code: 'LINK_OUTPUT_WRITE_FAILED' });
  });

  it('submits once with the original inputs, returns the resource and never returns the token', async () => {
    await payments.pay(url, input, transport);
    seller.mockImplementation((request) =>
      Promise.resolve(
        request.additionalAuthenticationHeaders === undefined
          ? response(402, { 'www-authenticate': challenge() })
          : response(200, { 'payment-receipt': receipt() }, '{"paid":true}'),
      ),
    );
    const outcomes = await Promise.allSettled([
      payments.fetch(id, url, input, transport, output),
      payments.fetch(id, url, input, transport, output),
    ]);
    const locked: unknown = expect.objectContaining({ code: 'LINK_SUBMISSION_LOCKED' });
    expect(outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: 'fulfilled',
          value: {
            provider: 'link',
            spend_request_id: id,
            protocol: 'mpp',
            outcome: 'paid',
            response_status: 200,
            receipt: { method: 'stripe', status: 'success' },
            body: '{"paid":true}',
          },
        }),
        expect.objectContaining({
          status: 'rejected',
          reason: locked,
        }),
      ]),
    );
    const submissions = seller.mock.calls
      .map(([call]) => call)
      .filter((call) => call.additionalAuthenticationHeaders !== undefined);
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({ ...input, url });
    const authorization = submissions[0]?.additionalAuthenticationHeaders?.['Authorization'] ?? '';
    expect(decode(authorization.slice(8))).toMatchObject({ payload: { spt: token } });
    expect(JSON.stringify(outcomes)).not.toContain(token);
  });

  it('refuses mismatched requests and seller terms before retrieving the token', async () => {
    await payments.pay(url, input, transport);
    await expect(payments.fetch(id, url, { ...input, data: 'changed' }, transport, output)).rejects.toMatchObject({
      code: 'LINK_REQUEST_MISMATCH',
    });
    seller.mockResolvedValueOnce(response(402, { 'www-authenticate': challenge('200') }));
    await expect(payments.fetch(id, url, input, transport, output)).rejects.toMatchObject({
      code: 'LINK_TERMS_CHANGED',
    });
    expect(spies.redeem).not.toHaveBeenCalled();
  });

  it('does not redeem a pending request; an unverified receipt leaves the submission locked', async () => {
    await payments.pay(url, input, transport);
    spies.status.mockResolvedValueOnce({ ...snapshot, status: 'pending_approval' });
    await expect(payments.fetch(id, url, input, transport, output)).resolves.toMatchObject({
      state: 'pending',
    });
    expect(spies.redeem).not.toHaveBeenCalled();
    seller
      .mockResolvedValueOnce(response(402, { 'www-authenticate': challenge() }))
      .mockResolvedValueOnce(response(200, { 'payment-receipt': receipt('different') }));
    await expect(payments.fetch(id, url, input, transport, output)).rejects.toMatchObject({
      code: 'LINK_SUBMISSION_OUTCOME_UNKNOWN',
    });
    await expect(payments.fetch(id, url, input, transport, output)).rejects.toMatchObject({
      code: 'LINK_SUBMISSION_LOCKED',
    });
  });

  it.each([challenge('100', terms.networkId, ['link']), 'bogus'])(
    'does not create a request without a supported test offer',
    async (header) => {
      seller.mockResolvedValueOnce(response(402, { 'www-authenticate': header }));
      await expect(payments.pay(url, input, transport)).rejects.toMatchObject({ code: 'LINK_OFFER_UNAVAILABLE' });
      expect(spies.create).not.toHaveBeenCalled();
    },
  );
});
