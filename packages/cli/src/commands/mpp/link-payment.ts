import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  decode,
  decodeReceipt,
  encode,
  parseChallengeHeaders,
  readMppPaymentAmount,
  type MppChallenge,
} from '@inflowpayai/mpp';
import {
  sanitizeDeep,
  sanitizeText,
  buildBodyAttachment,
  vaultFilePaths,
  type BodyAttachment,
  type InflowEnvironment,
  type SellerProbeOptions,
  type SellerRequestTransport,
} from '@inflowpayai/inflow-core';
import { z } from 'incur';
import { LinkCli, LinkCliError, isLinkProfile, matchesLinkProfile, type LinkRequest } from './link-cli.js';

const chargeTerms = z.object({
  amount: z.string().regex(/^[1-9]\d*$/),
  currency: z.string().regex(/^[a-z]{3}$/),
  description: z.unknown().optional(),
  methodDetails: z.object({
    networkId: z.string(),
    livemode: z.boolean().optional(),
    paymentMethodTypes: z.array(z.string()),
  }),
});
const attempt = z.object({
  environment: z.enum(['production', 'sandbox']),
  binding: z.string(),
  networkId: z.string(),
  amount: z.number(),
  currency: z.string(),
});

type Attempt = z.infer<typeof attempt>;
type ChargeTerms = Pick<Attempt, 'networkId' | 'amount' | 'currency'>;

export function linkState(request: LinkRequest) {
  const { id, status, status_details: details } = request;
  const base = { provider: 'link', spend_request_id: id };
  if (status === 'created' || status === 'pending_approval') return { ...base, state: 'pending' as const };
  if (status === 'approved') return { ...base, state: 'ready' as const };
  if (status === 'expired') return { ...base, state: 'expired' as const };
  const next =
    status === 'requires_action'
      ? details?.requires_action?.next_action
      : status === 'failed'
        ? details?.failed?.next_action
        : undefined;
  if (next) {
    const url = next.action_url == null ? undefined : URL.parse(next.action_url);
    const validTime = next.expires_at == null || Date.parse(next.expires_at) > Date.now();
    const actionUrl =
      url?.origin === 'https://app.link.com' && !url.username && !url.password && validTime
        ? next.action_url
        : undefined;
    const canResume = status === 'requires_action' && next.resolution === 'auto_resume' && validTime;
    return {
      ...base,
      state: canResume ? ('pending' as const) : ('failed' as const),
      outcome: 'verification-required' as const,
      ...(actionUrl !== undefined ? { verification_url: actionUrl } : {}),
      message: canResume
        ? 'Complete the requested verification in Link, then resume this same payment.'
        : 'Review the request in Link before taking any further action. Do not automatically start another payment.',
      reason: status,
    };
  }
  return {
    ...base,
    state: 'failed' as const,
    reason: ['denied', 'canceled', 'failed', 'requires_action', 'submitted'].includes(status) ? status : 'unknown',
  };
}

function linkTarget(url: string): URL {
  const normalized = new URL(url);
  if (normalized.protocol !== 'https:' || normalized.username || normalized.password || normalized.hash) {
    throw new LinkCliError(
      'LINK_INVALID_TARGET',
      'Link payments require an HTTPS seller URL without userinfo or a fragment.',
    );
  }
  return normalized;
}

function binding(url: string, options: SellerProbeOptions, environment: InflowEnvironment): string {
  const normalized = linkTarget(url);
  if (
    environment === 'sandbox' &&
    ['app.inflowpay.ai', 'api.inflowpay.ai'].includes(normalized.hostname.replace(/\.$/, ''))
  ) {
    throw new LinkCliError(
      'LINK_TEST_PRODUCTION_TARGET',
      'Stripe Link test payments cannot target an InFlow production host.',
    );
  }
  // Do not persist the URL, request body, or user-supplied headers.
  return createHash('sha256')
    .update(
      JSON.stringify([
        normalized.href,
        options.method.toUpperCase(),
        [...new Headers(options.headers)].sort(),
        options.data ?? null,
      ]),
    )
    .digest('hex');
}

function readCharge(challenge: MppChallenge) {
  if (
    challenge.method !== 'stripe' ||
    challenge.intent !== 'charge' ||
    (challenge.header !== undefined && challenge.header.toLowerCase() !== 'payment-authorization') ||
    (challenge.expires !== undefined && !(Date.parse(challenge.expires) > Date.now()))
  )
    throw new Error();
  const terms = chargeTerms.parse(decode<unknown>(challenge.request, 'Stripe charge request'));
  const { networkId, livemode } = terms.methodDetails;
  if (livemode !== undefined && !matchesLinkProfile(networkId, livemode ? 'production' : 'sandbox')) {
    throw new LinkCliError('LINK_OFFER_ENVIRONMENT_MISMATCH', 'The Stripe profile and livemode disagree.');
  }
  const amount = Number(terms.amount);
  if (!terms.methodDetails.paymentMethodTypes.includes('card') || !Number.isSafeInteger(amount)) throw new Error();
  return {
    networkId,
    amount,
    currency: terms.currency,
    description: typeof terms.description === 'string' ? terms.description : undefined,
  };
}

export function supportsLinkCharge(challenge: MppChallenge, url: string): boolean {
  try {
    linkTarget(url);
    const { networkId } = readCharge(challenge);
    return isLinkProfile(networkId);
  } catch {
    return false;
  }
}

function stripeOffer(challenge: MppChallenge) {
  const { description, ...terms } = readCharge(challenge);
  return { challenge, terms, description };
}

function availablePaymentHeader(challenge: MppChallenge, headers: Record<string, string>): string {
  const header = challenge.header ?? 'Authorization';
  if (new Headers(headers).has(header)) {
    throw new LinkCliError(
      'LINK_HEADER_CONFLICT',
      `The original request already sets the seller payment header (${header}).`,
    );
  }
  return header;
}

async function probeStripeOffers(transport: SellerRequestTransport, url: string, options: SellerProbeOptions) {
  const headers = new Headers(options.headers);
  if (!headers.has('Accept-Payment')) headers.set('Accept-Payment', 'stripe/charge');
  const response = await transport.request({ ...options, headers: Object.fromEntries(headers), url });
  try {
    if (response.status !== 402) throw new Error();
    const offers = parseChallengeHeaders(response.headers.get('www-authenticate') ?? '').flatMap((challenge) => {
      try {
        return [stripeOffer(challenge)];
      } catch {
        return [];
      }
    });
    if (offers.length === 0) throw new Error();
    return offers;
  } catch {
    throw new LinkCliError(
      'LINK_OFFER_UNAVAILABLE',
      'The seller must return a usable Stripe charge that accepts card funding.',
    );
  }
}

function selectStripeOffer(
  offers: readonly ReturnType<typeof stripeOffer>[],
  options: SellerProbeOptions,
  environment: InflowEnvironment,
  approved?: ChargeTerms,
) {
  const matching = offers.filter(({ terms }) =>
    approved === undefined
      ? matchesLinkProfile(terms.networkId, environment)
      : terms.networkId === approved.networkId &&
        terms.amount === approved.amount &&
        terms.currency === approved.currency,
  );
  const [first] = matching;
  if (first === undefined) {
    if (approved !== undefined) {
      throw new LinkCliError(
        'LINK_TERMS_CHANGED',
        'The seller’s Stripe terms changed after the original Link request. Do not redeem it.',
      );
    }
    throw new LinkCliError(
      'LINK_OFFER_ENVIRONMENT_MISMATCH',
      `The seller did not advertise a Stripe profile for the InFlow ${environment} environment.`,
    );
  }
  const headers = new Headers(options.headers);
  return matching.find(({ challenge }) => !headers.has(challenge.header ?? 'Authorization')) ?? first;
}

export class LinkPayments {
  constructor(
    private readonly environment: InflowEnvironment,
    private readonly link = new LinkCli(),
    private readonly directory = join(dirname(vaultFilePaths().database), 'link-payments'),
  ) {}

  private file(id: string): string {
    if (!/^lsrq_[A-Za-z0-9]+$/.test(id))
      throw new LinkCliError('LINK_REQUEST_INVALID', 'Invalid Link spend request ID.');
    return join(this.directory, `${id}.json`);
  }

  private async load(id: string): Promise<Attempt> {
    const path = this.file(id);
    let saved: Attempt;
    try {
      saved = attempt.parse(JSON.parse(await readFile(path, 'utf8')));
    } catch {
      throw new LinkCliError('LINK_REQUEST_NOT_FOUND', 'No saved local Link payment matches this request ID.');
    }
    if (saved.environment !== this.environment) {
      throw new LinkCliError(
        'LINK_ENVIRONMENT_MISMATCH',
        `Switch to the InFlow ${saved.environment} environment to continue this Link payment.`,
      );
    }
    return saved;
  }

  async readyCard(): Promise<string> {
    await this.link.check();
    return this.link.cardId();
  }

  supportsCharge(challenge: MppChallenge, url: string, options: SellerProbeOptions): boolean {
    try {
      binding(url, options, this.environment);
      availablePaymentHeader(challenge, options.headers);
      return matchesLinkProfile(readCharge(challenge).networkId, this.environment);
    } catch {
      return false;
    }
  }

  async pay(
    url: string,
    options: SellerProbeOptions,
    transport: SellerRequestTransport,
    selected?: { challenge: MppChallenge; cardId: string },
  ) {
    const requestBinding = binding(url, options, this.environment);
    if (selected === undefined) await this.link.check();
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const { challenge, terms, description } =
      selected === undefined
        ? selectStripeOffer(await probeStripeOffers(transport, url, options), options, this.environment)
        : stripeOffer(selected.challenge);
    availablePaymentHeader(challenge, options.headers);
    if (!matchesLinkProfile(terms.networkId, this.environment)) {
      throw new LinkCliError(
        'LINK_OFFER_ENVIRONMENT_MISMATCH',
        `The seller did not advertise a Stripe profile for the InFlow ${this.environment} environment.`,
      );
    }
    const sellerHost = new URL(url).host;
    const { amount: dollars } = readMppPaymentAmount('stripe', {
      amount: String(terms.amount),
      currency: terms.currency,
    });
    const price =
      terms.currency === 'usd' && dollars !== undefined
        ? `$${dollars} USD`
        : `${terms.amount} minor units of ${terms.currency.toUpperCase()}`;
    const cleanDescription = (text: string | undefined) =>
      sanitizeText(text)
        .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    const sellerDescription = cleanDescription(challenge.description) || cleanDescription(description);
    const descriptionText = sellerDescription
      ? ` Seller description: “${Array.from(sellerDescription).slice(0, 200).join('')}”.`
      : '';
    const request = await this.link.createRequest({
      ...terms,
      environment: this.environment,
      paymentMethodId: selected?.cardId ?? (await this.link.cardId()),
      context:
        this.environment === 'sandbox'
          ? `Approve a one-time test payment of ${price} to ${sellerHost}.${descriptionText} This test does not authorize a live charge using your Link payment method.`
          : `Approve a one-time payment of ${price} to ${sellerHost}.${descriptionText} Your Link payment method will be charged when the seller completes the payment.`,
    });
    if (
      request.network_id !== terms.networkId ||
      request.amount !== terms.amount ||
      request.currency !== terms.currency
    ) {
      throw new LinkCliError(
        'LINK_REQUEST_TERMS_INVALID',
        `Check Link request ${request.id} before retrying. Link did not confirm the requested terms.`,
      );
    }
    try {
      await writeFile(
        this.file(request.id),
        JSON.stringify({ ...terms, environment: this.environment, binding: requestBinding }),
        {
          flag: 'wx',
          mode: 0o600,
        },
      );
    } catch {
      throw new LinkCliError(
        'LINK_REQUEST_NOT_SAVED',
        `Check Link request ${request.id} before retrying. InFlow could not save its continuation.`,
      );
    }
    if (request.status !== 'created') {
      return { ...linkState(request), environment: this.environment };
    }
    let approvalUrl: string;
    try {
      approvalUrl = await this.link.requestApproval(request.id);
    } catch {
      throw new LinkCliError(
        'LINK_APPROVAL_UNAVAILABLE',
        `Check Link request ${request.id} before retrying. An approval URL was not confirmed.`,
      );
    }
    return {
      provider: 'link',
      environment: this.environment,
      spend_request_id: request.id,
      approval_url: approvalUrl,
      state: 'pending' as const,
    };
  }

  async status(id: string) {
    await this.load(id);
    const result = await this.link.status(id);
    return linkState(result);
  }

  async cancel(id: string) {
    await this.load(id);
    await this.link.cancel(id);
    return { provider: 'link', spend_request_id: id, cancelled: true };
  }

  async fetch(
    id: string,
    url: string,
    options: SellerProbeOptions,
    transport: SellerRequestTransport,
    output: { showBody: boolean; outputFile?: string | undefined },
  ) {
    const saved = await this.load(id);
    if (binding(url, options, this.environment) !== saved.binding) {
      throw new LinkCliError(
        'LINK_REQUEST_MISMATCH',
        'Supply the original seller URL, method, headers, and body for this Link payment.',
      );
    }
    const request = await this.link.status(id);
    if (request.status !== 'approved') return linkState(request);
    const { challenge, terms } = selectStripeOffer(
      await probeStripeOffers(transport, url, options),
      options,
      this.environment,
      saved,
    );
    const header = availablePaymentHeader(challenge, options.headers);
    return this.link.withApprovedToken(
      { id, ...terms },
      async (token) => {
        const credential = `Payment ${encode({ challenge, payload: { spt: token } })}`;
        try {
          // Commit the attempt before sending, including across processes. Never retry an uncertain submission.
          await writeFile(`${this.file(id)}.submitted`, '', { flag: 'wx', mode: 0o600 });
        } catch {
          throw new LinkCliError(
            'LINK_SUBMISSION_LOCKED',
            'This Link request may already have been submitted. Check its status before creating a new payment.',
          );
        }
        const verified = await (async () => {
          try {
            const response = await transport.request({
              ...options,
              url,
              additionalAuthenticationHeaders: { [header]: credential },
            });
            const receipt = decodeReceipt(response.headers.get('payment-receipt') ?? '');
            if (
              response.status < 200 ||
              response.status >= 300 ||
              receipt.method !== 'stripe' ||
              receipt.challengeId !== challenge.id
            )
              throw new Error();
            return { response, receipt };
          } catch {
            throw new LinkCliError(
              'LINK_SUBMISSION_OUTCOME_UNKNOWN',
              'The seller did not return a verified receipt. Check Link or the seller before trying another payment.',
            );
          }
        })();
        const { response, receipt } = verified;
        const bytes = Buffer.from(response.bytes);
        const attachment: BodyAttachment =
          bytes.includes(token) || bytes.includes(credential.slice(8))
            ? { bodySizeBytes: bytes.length }
            : await buildBodyAttachment(bytes, output.showBody, output.outputFile).catch(() => {
                throw new LinkCliError(
                  'LINK_OUTPUT_WRITE_FAILED',
                  'Payment succeeded but the seller response could not be saved. Do not start another payment.',
                );
              });
        return sanitizeDeep({
          provider: 'link',
          spend_request_id: id,
          protocol: 'mpp',
          outcome: 'paid' as const,
          response_status: response.status,
          receipt: { method: receipt.method, status: receipt.status },
          ...(attachment.body === undefined ? {} : { body: attachment.body }),
          ...(attachment.bodyBase64 === undefined ? {} : { body_base64: attachment.bodyBase64 }),
          ...(attachment.outputSavedTo === undefined ? {} : { output_saved_to: attachment.outputSavedTo }),
        });
      },
      linkState,
    );
  }
}
