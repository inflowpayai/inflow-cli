import type { AuthStorage } from '@inflowpayai/inflow-core';
import { Inflow, MemoryStorage } from '@inflowpayai/inflow-core';
import { encode, type MppChallenge, type MppClient, renderChallengeHeader } from '@inflowpayai/mpp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { __testing } from '../../../../src/commands/mpp/index.js';
import { fetchOptions, payOptions } from '../../../../src/commands/mpp/schema.js';
import { LinkPayments } from '../../../../src/commands/mpp/link-payment.js';

const { runPayCommand, runFetchCommand, runStatusCommand, runCancelCommand, runSupportedCommand, runInspectCommand } =
  __testing;

const SELLER = 'https://seller.test/api';

function challenge(method = 'inflow'): MppChallenge {
  return {
    id: `chal-${method}`,
    realm: 'mpp.test',
    method,
    intent: 'charge',
    request: encode({ amount: '10', currency: 'USDC', methodDetails: { rail: 'balance' } }),
  };
}

function challenge402(method = 'inflow'): Response {
  return new Response(null, { status: 402, headers: { 'WWW-Authenticate': renderChallengeHeader(challenge(method)) } });
}

function makeClient(overrides: Partial<MppClient> = {}): MppClient {
  return {
    createTransaction: vi.fn(),
    getTransaction: vi.fn(),
    getConfig: vi.fn(),
    getSupported: vi.fn(),
    ...overrides,
  } as unknown as MppClient;
}

function authed(client: MppClient): { inflow: Inflow; storage: AuthStorage } {
  const storage = new MemoryStorage({
    access_token: 'a',
    refresh_token: 'r',
    token_type: 'Bearer',
    expires_in: 3600,
    expires_at: Date.now() + 3600 * 1000,
  });
  const inflow = new Inflow({ authStorage: storage, environment: 'sandbox', cliClientId: 'test' });
  vi.spyOn(Object.getPrototypeOf(inflow.capabilities) as { has: () => Promise<boolean> }, 'has').mockResolvedValue(
    false,
  );
  (inflow.mpp as unknown as { cachedClient: Promise<MppClient> }).cachedClient = Promise.resolve(client);
  (inflow.mpp as unknown as { cachedMethod: { cancelApproval: () => Promise<void> } }).cachedMethod = {
    cancelApproval: vi.fn(() => Promise.resolve(undefined)),
  };
  return { inflow, storage };
}

function ttyCtx<A, O>(args: A, options: O) {
  return {
    agent: false,
    formatExplicit: false,
    args,
    options,
    error: vi.fn((err: { code: string; message: string }): never => {
      throw new Error(`c.error: ${err.code}`);
    }),
  };
}

async function drain<T>(gen: AsyncGenerator<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const v of gen) out.push(v);
  return out;
}

afterEach(() => vi.restoreAllMocks());

describe('mpp TTY runners (renderInkUntilExit paths)', () => {
  it('hands the selected default Stripe charge to Link in interactive mode', async () => {
    const offer: MppChallenge = {
      ...challenge('stripe'),
      request: encode({
        amount: '100',
        currency: 'usd',
        methodDetails: { networkId: 'profile_live', paymentMethodTypes: ['card'] },
      }),
    };
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(null, { status: 402, headers: { 'WWW-Authenticate': renderChallengeHeader(offer) } }),
      );
    const createTransaction = vi.fn<MppClient['createTransaction']>();
    const { inflow, storage } = authed(makeClient({ createTransaction }));
    const link = new LinkPayments('production');
    vi.spyOn(link, 'readyCard').mockResolvedValue('pm_test');
    const pay = vi.spyOn(link, 'pay').mockResolvedValue({
      provider: 'link',
      environment: 'production',
      spend_request_id: 'lsrq_test',
      state: 'pending',
      approval_url: 'https://app.link.com/approve',
    });
    const ctx = ttyCtx({ url: SELLER }, payOptions.parse({}));
    await drain(runPayCommand(ctx, inflow, storage, 'https://app', link));
    expect(ctx.error).not.toHaveBeenCalled();
    expect(createTransaction).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
    expect(pay).toHaveBeenCalledWith(SELLER, expect.objectContaining({ method: 'GET' }), expect.anything(), {
      challenge: offer,
      cardId: 'pm_test',
    });
  });

  it.each([200, 403])('resumes an existing payment in interactive mode with seller status %s', async (status) => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(challenge402())
      .mockResolvedValueOnce(new Response('seller response', { status }));
    const getTransaction = vi.fn<MppClient['getTransaction']>().mockResolvedValue({
      transactionId: 'tx-1',
      state: 'ready',
      credential: 'CRED',
    });
    const createTransaction = vi.fn<MppClient['createTransaction']>();
    const { inflow, storage } = authed(makeClient({ getTransaction, createTransaction }));
    const ctx = ttyCtx({ transactionId: 'tx-1', resourceUrl: SELLER }, fetchOptions.parse({ interval: 0 }));
    const operation = drain(runFetchCommand(ctx, inflow, storage));
    if (status === 200) {
      expect(await operation).toEqual([]);
      expect(ctx.error).not.toHaveBeenCalled();
    } else {
      await expect(operation).rejects.toThrow('PAYMENT_NOT_ACCEPTED');
      expect(ctx.error.mock.calls[0]?.[0].message).toContain('403');
    }
    expect(getTransaction).toHaveBeenCalledOnce();
    expect(createTransaction).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe('Payment CRED');
  });

  it('shows a failed resume status request without contacting the seller', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const getTransaction = vi.fn<MppClient['getTransaction']>().mockRejectedValue(new Error('status unavailable'));
    const { inflow, storage } = authed(makeClient({ getTransaction }));
    const ctx = ttyCtx({ transactionId: 'tx-1', resourceUrl: SELLER }, fetchOptions.parse({ interval: 0 }));
    await expect(drain(runFetchCommand(ctx, inflow, storage))).rejects.toThrow('PAYMENT_FAILED');
    expect(ctx.error.mock.calls[0]?.[0].message).toBe('status unavailable');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('runPayCommand renders to completion on a successful pay and never calls c.error', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(challenge402());
    fetchSpy.mockResolvedValueOnce(new Response('PAID', { status: 200 }));
    const client = makeClient({
      createTransaction: vi.fn(() =>
        Promise.resolve({
          state: 'ready',
          credential: 'CRED',
          transactionId: 'tx-1',
        }),
      ) as MppClient['createTransaction'],
    });
    const { inflow, storage } = authed(client);
    const ctx = ttyCtx(
      { url: SELLER },
      { method: 'GET', header: [], interval: 5, maxAttempts: 0, timeout: 900, showBody: true },
    );
    await drain(runPayCommand(ctx as never, inflow, storage, 'https://app'));
    expect(ctx.error).not.toHaveBeenCalled();
  });

  it('runPayCommand calls c.error when the seller rejects the credential', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(challenge402());
    fetchSpy.mockResolvedValueOnce(challenge402());
    fetchSpy.mockResolvedValueOnce(new Response('nope', { status: 402 }));
    const client = makeClient({
      createTransaction: vi.fn(() =>
        Promise.resolve({
          state: 'ready',
          credential: 'CRED',
          transactionId: 'tx-1',
        }),
      ) as MppClient['createTransaction'],
    });
    const { inflow, storage } = authed(client);
    const ctx = ttyCtx(
      { url: SELLER },
      { method: 'GET', header: [], interval: 5, maxAttempts: 0, timeout: 900, showBody: true },
    );
    await expect(drain(runPayCommand(ctx as never, inflow, storage, 'https://app'))).rejects.toThrow(
      'c.error: PAYMENT_NOT_ACCEPTED',
    );
  });

  it('runPayCommand reports an unknown outcome when the credential-bearing replay transport fails', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(challenge402())
      .mockResolvedValueOnce(challenge402())
      .mockRejectedValueOnce(new Error('connection reset'));
    const client = makeClient({
      createTransaction: vi.fn(() =>
        Promise.resolve({
          state: 'ready',
          credential: 'CRED',
          transactionId: 'tx-1',
        }),
      ) as MppClient['createTransaction'],
    });
    const { inflow, storage } = authed(client);
    const ctx = ttyCtx(
      { url: SELLER },
      { method: 'GET', header: [], interval: 5, maxAttempts: 0, timeout: 900, showBody: true },
    );

    await expect(drain(runPayCommand(ctx as never, inflow, storage, 'https://app'))).rejects.toThrow(
      'c.error: PAYMENT_REPLAY_OUTCOME_UNKNOWN',
    );
    expect(ctx.error).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'PAYMENT_REPLAY_OUTCOME_UNKNOWN',
        message: expect.stringContaining('do not automatically replay') as string,
      }),
    );
    expect(new Headers(fetchSpy.mock.calls[2]?.[1]?.headers).get('Authorization')).toBe('Payment CRED');
  });

  it('runPayCommand calls c.error when the pipeline errors (no supported MPP challenge)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(challenge402('other'));
    const { inflow, storage } = authed(makeClient());
    const ctx = ttyCtx(
      { url: SELLER },
      { method: 'GET', header: [], interval: 5, maxAttempts: 0, timeout: 900, showBody: true },
    );
    await expect(drain(runPayCommand(ctx as never, inflow, storage, 'https://app'))).rejects.toThrow(
      'c.error: NO_INFLOW_MATCH',
    );
  });

  it('runStatusCommand renders the status view to completion', async () => {
    const client = makeClient({
      getTransaction: vi.fn(() =>
        Promise.resolve({
          transactionId: 'tx-1',
          state: 'ready',
          credential: 'CRED',
        }),
      ) as MppClient['getTransaction'],
    });
    const { inflow, storage } = authed(client);
    const ctx = ttyCtx({ transactionId: 'tx-1' }, { interval: 0, maxAttempts: 0, timeout: 900 });
    await drain(runStatusCommand(ctx as never, inflow, storage));
    expect(ctx.error).not.toHaveBeenCalled();
  });

  it('runCancelCommand renders confirmed cancellation', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const { inflow, storage } = authed(makeClient());
    const ctx = ttyCtx({ approvalId: 'ap-1' }, {});
    const out = await runCancelCommand(ctx, inflow, storage);
    expect(out).toMatchObject({ approval_id: 'ap-1', cancelled: true });
  });

  it('runCancelCommand rejects failed cancellation instead of returning success', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 503 }));
    const { inflow, storage } = authed(makeClient());
    await expect(runCancelCommand(ttyCtx({ approvalId: 'ap-1' }, {}), inflow, storage)).rejects.toThrow(
      'APPROVAL_CANCEL_FAILED',
    );
  });

  it('runSupportedCommand renders the supported view and returns undefined', async () => {
    const client = makeClient({
      getSupported: vi.fn(() =>
        Promise.resolve({
          kinds: [
            { method: 'inflow', intents: [{ intent: 'charge', rails: [{ rail: 'balance', currencies: ['USDC'] }] }] },
          ],
        }),
      ),
    });
    const { inflow, storage } = authed(client);
    const ctx = ttyCtx({}, {});
    const out = await runSupportedCommand(ctx, inflow, storage);
    expect(out).toBeUndefined();
  });

  it('runInspectCommand renders the inspect view and returns undefined on a 2xx probe', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('FREE', { status: 200 }));
    const ctx = ttyCtx({ url: SELLER }, { method: 'GET', header: [] });
    const out = await runInspectCommand(ctx);
    expect(out).toBeUndefined();
    expect(ctx.error).not.toHaveBeenCalled();
  });

  it('runInspectCommand calls c.error when the inspect view ends in an error phase', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('boom', { status: 500 }));
    const ctx = ttyCtx({ url: SELLER }, { method: 'GET', header: [] });
    await expect(runInspectCommand(ctx as never)).rejects.toThrow('c.error: UNEXPECTED_PROBE_STATUS');
  });
});
