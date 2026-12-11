import { describe, expect, it, vi } from 'vitest';
import { LinkCli } from '../../../../src/commands/mpp/link-cli.js';

const exec = vi.hoisted(() =>
  vi.fn<(binary: string, args: string[], options: object) => Promise<{ stdout: string }>>(),
);
const access = vi.hoisted(() => vi.fn<(path: string) => Promise<void>>());
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: exec }),
}));
vi.mock('node:fs/promises', () => ({ access }));

const id = 'lsrq_example';
const context =
  'Verify a one-time payment using the InFlow CLI against a Stripe Sandbox seller, without charging a live account.';
const terms = { networkId: 'profile_test_example', amount: 100, currency: 'usd' };
const paymentMethodId = 'pm_test';
const request = {
  id,
  status: 'approved',
  network_id: terms.networkId,
  amount: 100,
  currency: 'usd',
  credential_type: 'shared_payment_token',
};
const futureToken = { id: 'spt_example', valid_until: '2999-01-01T00:00:00Z' };
const cli = new LinkCli();
const windowsNode = 'C:\\Program Files\\nodejs\\node.exe';
const windowsNpm = 'C:\\Example User\\npm';
const windowsShim = `${windowsNpm}\\link-cli.cmd`;
const windowsPath = `relative;"C:\\Program Files\\nodejs";${windowsNpm}`;

function mockWindowsLink(path: string | undefined, files: string[]) {
  vi.stubGlobal('process', {
    ...process,
    platform: 'win32',
    env: { ...process.env, PATH: path },
  });
  access.mockImplementation((file) =>
    files.includes(file) ? Promise.resolve() : Promise.reject(Object.assign(new Error('Absent'), { code: 'ENOENT' })),
  );
  exec.mockRejectedValueOnce(Object.assign(new Error('spawn link-cli ENOENT'), { code: 'ENOENT' }));
}

function reply(value: unknown) {
  exec.mockResolvedValueOnce({ stdout: JSON.stringify([value]) });
}

describe('Link CLI payment boundary', () => {
  it('runs the Windows npm entry point directly and preserves seller context as one argument', async () => {
    const entry = `${windowsNpm}\\node_modules\\@stripe\\link-cli\\dist\\cli.js`;
    const contextWithPunctuation = `${context} Seller description: "A & B".`;
    mockWindowsLink(windowsPath, [windowsNode, windowsShim, entry]);
    reply({ ...request, status: 'created' });
    try {
      await cli.createRequest({ ...terms, environment: 'sandbox', context: contextWithPunctuation, paymentMethodId });
      expect(exec.mock.lastCall?.[0]).toBe(windowsNode);
      expect(exec.mock.lastCall?.[1]?.slice(0, 3)).toEqual([entry, 'spend-request', 'create']);
      expect(exec.mock.lastCall?.[1]).toContain(`--context=${contextWithPunctuation}`);
      expect(exec.mock.lastCall?.[1]).toContain('--test');
    } finally {
      access.mockReset();
      vi.unstubAllGlobals();
    }
  });

  it.each([
    { missing: 'PATH', path: undefined, files: [] },
    { missing: 'the npm shim', path: windowsPath, files: [windowsNode] },
    { missing: 'Node', path: windowsPath, files: [windowsShim] },
    { missing: 'the npm entry point', path: windowsPath, files: [windowsNode, windowsShim] },
  ])('reports Link unavailable on Windows without $missing', async ({ path, files }) => {
    mockWindowsLink(path, files);
    try {
      const calls = exec.mock.calls.length;
      await expect(cli.check()).rejects.toMatchObject({ code: 'LINK_CLI_UNAVAILABLE' });
      expect(exec).toHaveBeenCalledTimes(calls + 1);
    } finally {
      access.mockReset();
      vi.unstubAllGlobals();
    }
  });

  it('detects the installed version and requires sign-in', async () => {
    exec.mockResolvedValueOnce({ stdout: '1.8.0\n' });
    reply({ authenticated: false });
    await expect(cli.check()).rejects.toMatchObject({ code: 'LINK_CLI_SIGN_IN_REQUIRED' });
    exec.mockResolvedValueOnce({ stdout: '1.8.0\n' });
    reply({ authenticated: true });
    await expect(cli.check()).resolves.toBeUndefined();
  });

  it.each(['1.7.0', '1.6.9', '2.0.0'])('rejects unsupported version %s', async (version) => {
    exec.mockResolvedValueOnce({ stdout: version });
    await expect(cli.check()).rejects.toMatchObject({ code: 'LINK_CLI_VERSION_UNSUPPORTED' });
  });

  it('uses an explicit test-mode request and asks for separate human approval', async () => {
    reply({ ...request, status: 'created' });
    const result = await cli.createRequest({ ...terms, environment: 'sandbox', context, paymentMethodId });
    expect(result.status).toBe('created');
    expect(exec.mock.lastCall?.[1]).toEqual([
      'spend-request',
      'create',
      '--credential-type',
      'shared_payment_token',
      '--network-id',
      terms.networkId,
      '--amount',
      '100',
      '--currency',
      'usd',
      '--payment-method-id',
      paymentMethodId,
      `--context=${context}`,
      '--test',
      '--no-request-approval',
      '--format',
      'json',
    ]);
    const approval = `https://app.link.com/activity/approve/${id}`;
    reply({ id, approval_url: approval });
    await expect(cli.requestApproval(id)).resolves.toBe(approval);
    reply({ id, approval_url: 'https://other.example/approve' });
    await expect(cli.requestApproval(id)).rejects.toMatchObject({ code: 'LINK_CLI_INVALID_RESPONSE' });
  });

  it('requests a live credential without test mode or automatic approval', async () => {
    const networkId = 'profile_1Live';
    reply({ ...request, status: 'created', network_id: networkId });
    await cli.createRequest({ ...terms, networkId, environment: 'production', context, paymentMethodId });
    expect(exec.mock.lastCall?.[1]).toEqual([
      'spend-request',
      'create',
      '--credential-type',
      'shared_payment_token',
      '--network-id',
      networkId,
      '--amount',
      '100',
      '--currency',
      'usd',
      '--payment-method-id',
      paymentMethodId,
      `--context=${context}`,
      '--no-request-approval',
      '--format',
      'json',
    ]);
  });

  it('refuses to create a live request for a test profile', () => {
    const calls = exec.mock.calls.length;
    expect(() => cli.createRequest({ ...terms, environment: 'production', context, paymentMethodId })).toThrow(
      'Stripe profile for the active environment',
    );
    expect(exec).toHaveBeenCalledTimes(calls);
  });

  it.each([{ networkId: 'profile_live' }, { amount: 0 }, { currency: 'USD' }, { context: 'short' }])(
    'refuses unsafe test inputs %j without running Link',
    (changes) => {
      const calls = exec.mock.calls.length;
      expect(() =>
        cli.createRequest({ ...terms, environment: 'sandbox', context, paymentMethodId, ...changes }),
      ).toThrow('Stripe profile for the active environment');
      expect(exec).toHaveBeenCalledTimes(calls);
    },
  );

  it('uses a card instead of the wallet-wide balance default', async () => {
    const funding = [
      { id: 'balance', type: 'BALANCE', is_default: true },
      { id: 'card1', type: 'CARD' },
      { id: 'card2', type: 'CARD', is_default: true },
    ];
    exec.mockResolvedValueOnce({ stdout: JSON.stringify(funding) });
    await expect(cli.cardId()).resolves.toBe('card2');
    exec.mockResolvedValueOnce({ stdout: JSON.stringify(funding.slice(0, 2)) });
    await expect(cli.cardId()).resolves.toBe('card1');
    exec.mockResolvedValueOnce({ stdout: JSON.stringify(funding.slice(0, 1)) });
    await expect(cli.cardId()).rejects.toMatchObject({ code: 'LINK_CARD_REQUIRED' });
  });

  it('does not return credential fields from status, even if the child includes them', async () => {
    reply({ ...request, shared_payment_token: futureToken });
    await expect(cli.status(id)).resolves.toEqual(request);
    expect(exec.mock.lastCall?.[1]).toEqual(['spend-request', 'retrieve', id, '--format', 'json']);
    reply({ id, status: 'canceled' });
    await expect(cli.cancel(id)).resolves.toBeUndefined();
  });

  it('passes an approved token to the local callback without returning the child output', async () => {
    reply({ ...request, shared_payment_token: futureToken });
    const redeem = vi.fn(() => Promise.resolve(200));
    await expect(cli.withApprovedToken({ id, ...terms }, redeem)).resolves.toBe(200);
    expect(redeem).toHaveBeenCalledWith(futureToken.id);
    expect(exec.mock.lastCall?.[1]).toEqual([
      'spend-request',
      'retrieve',
      id,
      '--include',
      'shared_payment_token',
      '--format',
      'json',
    ]);
  });

  it('surfaces a verification state discovered during credential retrieval without submitting', async () => {
    reply({
      ...request,
      status: 'requires_action',
      status_details: {
        requires_action: {
          next_action: { resolution: 'auto_resume', action_url: 'https://app.link.com/verify' },
        },
      },
    });
    const redeem = vi.fn(() => Promise.resolve('paid'));
    const result = await cli.withApprovedToken({ id, ...terms }, redeem, ({ status, status_details }) => ({
      status,
      status_details,
    }));
    expect(result).toMatchObject({
      status: 'requires_action',
      status_details: { requires_action: { next_action: { resolution: 'auto_resume' } } },
    });
    expect(redeem).not.toHaveBeenCalled();
  });

  it.each([{ status: 'pending_approval' }, { amount: 200 }, { network_id: 'profile_test_other' }, { currency: 'eur' }])(
    'refuses to redeem a request with mismatched approval terms %j',
    async (changes) => {
      reply({ ...request, shared_payment_token: futureToken, ...changes });
      const redeem = vi.fn();
      await expect(cli.withApprovedToken({ id, ...terms }, redeem)).rejects.toMatchObject({
        code: 'LINK_CLI_INVALID_RESPONSE',
      });
      expect(redeem).not.toHaveBeenCalled();
    },
  );

  it.each(['invalid', '2000-01-01T00:00:00Z'])('refuses an unusable token expiry %s', async (valid_until) => {
    reply({ ...request, shared_payment_token: { ...futureToken, valid_until } });
    const redeem = vi.fn();
    await expect(cli.withApprovedToken({ id, ...terms }, redeem)).rejects.toMatchObject({
      code: 'LINK_CLI_TOKEN_EXPIRED',
    });
    expect(redeem).not.toHaveBeenCalled();
  });

  it('reports missing Link and strips subprocess error data', async () => {
    exec.mockRejectedValueOnce(Object.assign(new Error('private child output'), { code: 'ENOENT' }));
    await expect(cli.check()).rejects.toMatchObject({
      code: 'LINK_CLI_UNAVAILABLE',
      message:
        'Link CLI was not found. Install it with `npm install -g @stripe/link-cli`, then sign in with `link-cli auth login`. Learn more at https://link.com/agents.',
    });
    exec.mockRejectedValueOnce(
      Object.assign(new Error('private child output'), { stdout: futureToken.id, stderr: 'secret' }),
    );
    await expect(cli.status(id)).rejects.toThrow(
      /^Link CLI did not complete the request\. Check Link before retrying\.$/,
    );
  });
});
