import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import type { InflowEnvironment } from '@inflowpayai/inflow-core';
import { z } from 'incur';

const execute = promisify(execFile);
const executeOptions = { windowsHide: true, timeout: 30_000, maxBuffer: 1024 * 1024 };
const requestId = z.string().regex(/^lsrq_[A-Za-z0-9]+$/);
const approvalUrl = z.url().refine((value) => {
  const url = new URL(value);
  return url.origin === 'https://app.link.com' && url.username === '' && url.password === '';
});
const action = z.object({
  resolution: z.string().optional(),
  action_url: z.string().nullish(),
  expires_at: z.string().nullish(),
});
const request = z.object({
  id: requestId,
  status: z.string(),
  credential_type: z.literal('shared_payment_token'),
  network_id: z.string().min(1),
  amount: z.number().int().positive(),
  currency: z.string().regex(/^[a-z]{3}$/),
  status_details: z
    .object({
      requires_action: z.object({ next_action: action.nullish() }).nullish(),
      failed: z.object({ next_action: action.nullish() }).nullish(),
    })
    .nullish(),
});
export type LinkRequest = z.infer<typeof request>;
const token = z.object({ id: z.string().regex(/^spt_[A-Za-z0-9_]+$/), valid_until: z.string() });

export function isLinkProfile(networkId: string): boolean {
  return /^profile_[A-Za-z0-9_]+$/.test(networkId) && networkId !== 'profile_test_';
}

export function matchesLinkProfile(networkId: string, environment: InflowEnvironment): boolean {
  if (!isLinkProfile(networkId)) return false;
  return environment === 'sandbox'
    ? /^profile_test_[A-Za-z0-9_]+$/.test(networkId)
    : !networkId.startsWith('profile_test_');
}

export class LinkCliError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'LinkCliError';
  }
}

async function findWindowsExecutable(name: string): Promise<string | undefined> {
  for (const directory of (process.env['PATH'] ?? '').split(';')) {
    const path = directory.trim().replace(/^"|"$/g, '');
    if (!win32.isAbsolute(path)) continue;
    const candidate = win32.join(path, name);
    try {
      await access(candidate);
      return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}

async function executeLink(binary: string, args: string[]) {
  try {
    return await execute(binary, args, executeOptions);
  } catch (error) {
    if (
      process.platform !== 'win32' ||
      binary !== 'link-cli' ||
      !(error instanceof Error) ||
      !('code' in error) ||
      error.code !== 'ENOENT'
    ) {
      throw error;
    }
    // Invoke the npm entry point directly so seller text stays in an argument, outside cmd.exe.
    const shim = await findWindowsExecutable('link-cli.cmd');
    if (shim === undefined) throw error;
    const node = await findWindowsExecutable('node.exe');
    if (node === undefined) throw error;
    const entry = win32.join(win32.dirname(shim), 'node_modules', '@stripe', 'link-cli', 'dist', 'cli.js');
    await access(entry);
    return execute(node, [entry, ...args], executeOptions);
  }
}

export class LinkCli {
  constructor(private readonly binary = 'link-cli') {}

  private async run(args: string[]): Promise<string> {
    try {
      const { stdout } = await executeLink(this.binary, args);
      return stdout;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        throw new LinkCliError(
          'LINK_CLI_UNAVAILABLE',
          'Link CLI was not found. Install it with `npm install -g @stripe/link-cli`, then sign in with `link-cli auth login`. Learn more at https://link.com/agents.',
        );
      }
      // Child errors can contain token-bearing stdout, stderr or arguments.
      throw new LinkCliError('LINK_CLI_FAILED', 'Link CLI did not complete the request. Check Link before retrying.');
    }
  }

  private async structured<T>(args: string[], schema: z.ZodType<T>): Promise<T> {
    const raw = await this.run([...args, '--format', 'json']);
    try {
      const values: unknown = JSON.parse(raw);
      return schema.parse(values);
    } catch {
      throw new LinkCliError(
        'LINK_CLI_INVALID_RESPONSE',
        'Link CLI returned an unexpected response. Check Link before retrying.',
      );
    }
  }

  private async json<T>(args: string[], schema: z.ZodType<T>): Promise<T> {
    const [value] = await this.structured(args, z.tuple([schema]));
    return value;
  }

  async check(): Promise<void> {
    const version = (await this.run(['--version'])).trim();
    const match = /^1\.(\d+)\.(\d+)$/.exec(version);
    if (match === null || Number(match[1]) < 7 || (Number(match[1]) === 7 && Number(match[2]) < 1)) {
      throw new LinkCliError(
        'LINK_CLI_VERSION_UNSUPPORTED',
        'The installed Link CLI version is not supported. See https://link.com/agents for Link CLI setup.',
      );
    }
    const auth = await this.json(['auth', 'status'], z.object({ authenticated: z.boolean() }));
    if (!auth.authenticated) throw new LinkCliError('LINK_CLI_SIGN_IN_REQUIRED', 'Sign in with Link CLI and retry.');
  }

  async cardId(): Promise<string> {
    const result = await this.structured(
      ['payment-methods', 'list'],
      z.array(
        z.object({ id: z.string().regex(/^[A-Za-z0-9_]+$/), type: z.string(), is_default: z.boolean().optional() }),
      ),
    );
    const cards = result.filter(({ type }) => type === 'CARD');
    const card = cards.find(({ is_default }) => is_default === true) ?? cards[0];
    if (card === undefined) throw new LinkCliError('LINK_CARD_REQUIRED', 'Add an eligible card to Link before paying.');
    return card.id;
  }

  createRequest(input: {
    environment: InflowEnvironment;
    networkId: string;
    amount: number;
    currency: string;
    context: string;
    paymentMethodId: string;
  }) {
    const { environment, networkId, amount, currency, context, paymentMethodId } = input;
    if (
      !matchesLinkProfile(networkId, environment) ||
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      !/^[a-z]{3}$/.test(currency) ||
      !/^[A-Za-z0-9_]+$/.test(paymentMethodId) ||
      context.length < 100
    ) {
      throw new LinkCliError(
        'LINK_CLI_INVALID_TERMS',
        'A Stripe profile for the active environment, valid price, and approval context are required.',
      );
    }
    return this.json(
      [
        'spend-request',
        'create',
        '--credential-type',
        'shared_payment_token',
        '--network-id',
        networkId,
        '--amount',
        String(amount),
        '--currency',
        currency,
        '--payment-method-id',
        paymentMethodId,
        `--context=${context}`,
        ...(environment === 'sandbox' ? ['--test'] : []),
        '--no-request-approval',
      ],
      request,
    );
  }

  async requestApproval(id: string): Promise<string> {
    const result = await this.json(
      ['spend-request', 'request-approval', requestId.parse(id)],
      z.object({ id: z.literal(id), approval_url: approvalUrl }),
    );
    return result.approval_url;
  }

  status(id: string) {
    return this.json(['spend-request', 'retrieve', requestId.parse(id)], request.extend({ id: z.literal(id) }));
  }

  async withApprovedToken<T, U = never>(
    terms: { id: string; networkId: string; amount: number; currency: string },
    redeem: (tokenId: string) => Promise<T>,
    otherwise?: (request: LinkRequest) => U,
  ): Promise<T | U> {
    const approved = request.extend({
      id: z.literal(requestId.parse(terms.id)),
      status: z.literal('approved'),
      network_id: z.literal(terms.networkId),
      amount: z.literal(terms.amount),
      currency: z.literal(terms.currency),
      shared_payment_token: token,
    });
    const result = await this.json(
      ['spend-request', 'retrieve', terms.id, '--include', 'shared_payment_token'],
      approved.omit({ status: true, shared_payment_token: true }).extend({
        status: z.string(),
        shared_payment_token: token.nullish(),
      }),
    );
    if (result.status === 'requires_action' && otherwise !== undefined) return otherwise(result);
    const verified = approved.safeParse(result);
    if (!verified.success) {
      throw new LinkCliError(
        'LINK_CLI_INVALID_RESPONSE',
        'Link CLI returned an unexpected response. Check Link before retrying.',
      );
    }
    const expiry = Date.parse(verified.data.shared_payment_token.valid_until);
    if (!Number.isFinite(expiry) || expiry <= Date.now()) {
      throw new LinkCliError('LINK_CLI_TOKEN_EXPIRED', 'The Link payment token has expired.');
    }
    return redeem(verified.data.shared_payment_token.id);
  }

  async cancel(id: string): Promise<void> {
    await this.json(
      ['spend-request', 'cancel', requestId.parse(id)],
      z.object({ id: z.literal(id), status: z.literal('canceled') }),
    );
  }
}
