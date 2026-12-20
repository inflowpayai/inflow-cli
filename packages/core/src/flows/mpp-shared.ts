import { INTENT_CHARGE, INTENT_SUBSCRIPTION, METHOD_INFLOW, METHOD_TEMPO, type MppChallenge } from '@inflowpayai/mpp';
import type { SellerProbeOptions } from '@inflowpayai/x402-buyer/probe';
import { decodeChallengeRequest, summarizeChallenge } from './mpp-decode.js';

/** Error code emitted when a seller returns 402 but carries no `WWW-Authenticate: Payment` challenge header. */
export const INVALID_402_CODE = 'INVALID_402';

/** Error code emitted when none of the seller's parsed challenges can be fulfilled by the InFlow buyer. */
export const NO_INFLOW_MATCH_CODE = 'NO_INFLOW_MATCH';

export const NO_INFLOW_MATCH_MESSAGE =
  "Seller's 402 carries no MPP challenge with an InFlow-supported method and credential header; the InFlow buyer cannot fulfil it.";

/** Error code emitted when the `--currency` filter narrows the `inflow` challenge set to empty. */
export const NO_FILTERED_MATCH_CODE = 'NO_FILTERED_MATCH';

/** Error code emitted when the seller rejects the resubmitted `Authorization: Payment` credential (non-2xx replay). */
export const PAYMENT_NOT_ACCEPTED_CODE = 'PAYMENT_NOT_ACCEPTED';

/** Error code emitted when the seller responds with neither 2xx nor 402 to the initial probe. */
export const UNEXPECTED_PROBE_STATUS_CODE = 'UNEXPECTED_PROBE_STATUS';

/** True when `status` is a 2xx HTTP status. */
export function isSuccessStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

/** @internal */
export function supportsMppCredentialHeader(header: unknown): boolean {
  return header === undefined || (typeof header === 'string' && header.toLowerCase() === 'payment-authorization');
}

export function filterPayableChallenges(challenges: readonly MppChallenge[]): MppChallenge[] {
  return challenges.filter(isPayableChallenge);
}

export function isTempoProof(challenge: MppChallenge): boolean {
  if (challenge.method !== METHOD_TEMPO || challenge.intent !== INTENT_CHARGE) return false;
  const amount = decodeChallengeRequest(challenge)?.['amount'];
  return typeof amount === 'string' && /^0+$/.test(amount);
}

export function isPayableChallenge(challenge: MppChallenge): boolean {
  return (
    !isTempoProof(challenge) &&
    supportsMppCredentialHeader(challenge.header) &&
    SUPPORTED_ACCEPT_PAYMENT_CAPABILITIES.some(
      ({ method, intent }) => challenge.method === method && challenge.intent === intent,
    )
  );
}

const ACCEPT_PAYMENT_HEADER_NAME = 'accept-payment';
const CARD_CHARGE = { method: 'card', intent: INTENT_CHARGE } as const;
const INFLOW_AND_TEMPO_CAPABILITIES = [
  { method: METHOD_INFLOW, intent: INTENT_CHARGE },
  { method: METHOD_INFLOW, intent: INTENT_SUBSCRIPTION },
  { method: METHOD_TEMPO, intent: INTENT_CHARGE },
] as const;
const SUPPORTED_ACCEPT_PAYMENT_CAPABILITIES = [...INFLOW_AND_TEMPO_CAPABILITIES, CARD_CHARGE];

function formatAcceptPaymentCapability(capability: { method: string; intent: string }): string {
  return `${capability.method}/${capability.intent}`;
}

export const DEFAULT_ACCEPT_PAYMENT_HEADER =
  SUPPORTED_ACCEPT_PAYMENT_CAPABILITIES.map(formatAcceptPaymentCapability).join(', ');

function normalizeCallerAcceptPaymentHeader(headers: Record<string, string>): Record<string, string> | undefined {
  const entries = Object.entries(headers);
  const acceptPaymentEntries = entries.filter(([name]) => name.toLowerCase() === ACCEPT_PAYMENT_HEADER_NAME);
  const selected = acceptPaymentEntries.at(-1);
  if (selected === undefined) return undefined;

  const normalized = Object.fromEntries(entries.filter(([name]) => name.toLowerCase() !== ACCEPT_PAYMENT_HEADER_NAME));
  normalized[selected[0]] = selected[1];
  return normalized;
}

function resolveAcceptPaymentHeaderValue(
  filters: { paymentMethod?: string | undefined; intent?: string | undefined } = {},
  additionalChargeMethod?: string,
): string {
  const capabilities =
    additionalChargeMethod === undefined
      ? SUPPORTED_ACCEPT_PAYMENT_CAPABILITIES
      : [...INFLOW_AND_TEMPO_CAPABILITIES, { method: additionalChargeMethod, intent: INTENT_CHARGE }, CARD_CHARGE];
  const matching = capabilities.filter(
    ({ method, intent }) =>
      (filters.paymentMethod === undefined || method === filters.paymentMethod) &&
      (filters.intent === undefined || intent === filters.intent),
  );
  return matching.length === 0 ? DEFAULT_ACCEPT_PAYMENT_HEADER : matching.map(formatAcceptPaymentCapability).join(', ');
}

export function resolveAcceptPaymentProbeOptions(
  probeOptions: SellerProbeOptions,
  filters: { paymentMethod?: string | undefined; intent?: string | undefined } = {},
  additionalChargeMethod?: string,
): SellerProbeOptions {
  const callerHeaders = normalizeCallerAcceptPaymentHeader(probeOptions.headers);
  if (callerHeaders !== undefined) {
    return {
      ...probeOptions,
      // Caller values stay opaque so valid weighting and wildcard syntax can pass through unchanged.
      headers: callerHeaders,
    };
  }

  return {
    ...probeOptions,
    headers: {
      ...probeOptions.headers,
      'Accept-Payment': resolveAcceptPaymentHeaderValue(filters, additionalChargeMethod),
    },
  };
}

/**
 * Filters applied to the seller's supported MPP challenges. Each field is matched independently; `paymentMethod` and
 * `intent` match the challenge's top-level fields, `currency` and `rail` the decoded request. All fields undefined
 * returns the input unchanged.
 */
export interface ChallengeFilters {
  paymentMethod?: string;
  intent?: string;
  currency?: string;
  rail?: string;
}

/** True when any challenge filter is set. */
export function hasAnyChallengeFilter(filters: ChallengeFilters): boolean {
  return (
    filters.paymentMethod !== undefined ||
    filters.intent !== undefined ||
    filters.currency !== undefined ||
    filters.rail !== undefined
  );
}

/**
 * Narrow a list of challenges to those matching the caller's `--payment-method` / `--intent` / `--currency` / `--rail`
 * flags. Each filter is independent; all undefined returns the input unchanged. `currency` and `rail` are read from the
 * decoded request — a challenge whose request can't decode never matches a `currency`/`rail` filter.
 */
export function filterChallenges(challenges: readonly MppChallenge[], filters: ChallengeFilters): MppChallenge[] {
  if (!hasAnyChallengeFilter(filters)) return [...challenges];
  const { paymentMethod, intent, currency, rail } = filters;
  return challenges.filter((challenge) => {
    if (paymentMethod !== undefined && challenge.method !== paymentMethod) return false;
    if (intent !== undefined && challenge.intent !== intent) return false;
    if (currency !== undefined || rail !== undefined) {
      const request = decodeChallengeRequest(challenge);
      const summary = summarizeChallenge(challenge);
      if (currency !== undefined && request?.['currency'] !== currency && summary.currency !== currency) return false;
      if (rail !== undefined && summary.rail !== rail) return false;
    }
    return true;
  });
}

/**
 * Build the human-readable message for {@link NO_FILTERED_MATCH_CODE}, listing the method/intent/currency/rail tuples
 * the seller advertises so the user can correct the flag.
 */
export function buildNoFilteredMatchMessage(challenges: readonly MppChallenge[], filters: ChallengeFilters): string {
  const { paymentMethod, intent, currency, rail } = filters;
  const filterDescription = [
    paymentMethod !== undefined ? `--payment-method=${paymentMethod}` : null,
    intent !== undefined ? `--intent=${intent}` : null,
    currency !== undefined ? `--currency=${currency}` : null,
    rail !== undefined ? `--rail=${rail}` : null,
  ]
    .filter((s): s is string => s !== null)
    .join(' ');
  const available = challenges
    .map((challenge) => {
      const summary = summarizeChallenge(challenge);
      const parts = [`${challenge.method}/${challenge.intent}`];
      if (summary.currency !== undefined && summary.currency !== '') parts.push(`currency=${summary.currency}`);
      const railValue = summary.rail;
      if (railValue !== undefined && railValue !== '') parts.push(`rail=${railValue}`);
      return parts.join(' ');
    })
    .join(', ');
  return `Seller has no supported MPP challenge matching ${filterDescription}. Available: ${available || '(none)'}.`;
}
