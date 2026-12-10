import { HEADERS, type MppChallenge, parseChallengeHeaders, readHeaderAll } from '@inflowpayai/mpp';
import { sellerProbe, type SellerProbeOptions, type SellerProbeResult } from '@inflowpayai/x402-buyer/probe';
import { type DecodedChallenge, summarizeChallenges } from './mpp-decode.js';
import { inspectionError } from './api-error.js';
import { PaymentInspectionBlockedError, type PaymentInspectionBlocked } from './payment-fetch.js';
import { orderMppCharges } from './payment-offer-order.js';
import {
  buildNoFilteredMatchMessage,
  type ChallengeFilters,
  filterChallenges,
  hasAnyChallengeFilter,
  INVALID_402_CODE,
  resolveAcceptPaymentProbeOptions,
  isSuccessStatus,
  NO_FILTERED_MATCH_CODE,
  isPayableChallenge,
  UNEXPECTED_PROBE_STATUS_CODE,
} from './mpp-shared.js';

/**
 * Result frame when the seller responds 2xx during the probe — there is no challenge to inspect, symmetric with the
 * no-payment branch of `mpp pay`. The body is never embedded; run `pay` to retrieve it.
 */
export interface MppInspectResultNoPayment {
  outcome: 'no-payment-required';
  url: string;
  method: string;
  status: number;
  contentType: string | undefined;
  bodySizeBytes: number;
}

/** Result frame when the seller responds with decoded MPP challenges. */
export interface MppInspectResultChallenges {
  outcome: 'challenges';
  url: string;
  method: string;
  realm: string;
  challenges: readonly DecodedChallenge[];
}

export type MppInspectPhase =
  | { kind: 'probing' }
  | { kind: 'challenges'; result: MppInspectResultChallenges }
  | { kind: 'no-payment'; result: MppInspectResultNoPayment }
  | { kind: 'blocked'; result: PaymentInspectionBlocked }
  | { kind: 'error'; code: string; message: string };

export type MppInspectEvent =
  | { type: 'challenges'; result: MppInspectResultChallenges }
  | { type: 'no-payment'; result: MppInspectResultNoPayment }
  | { type: 'blocked'; result: PaymentInspectionBlocked }
  | { type: 'errored'; code: string; message: string };

/**
 * Outcome of reading + decoding the `WWW-Authenticate: Payment` header(s) off a probe response, before any
 * method-support or caller filtering. Shared by {@link runMppInspectPipeline} and the combined-inspect pipeline so both
 * decode MPP challenges identically.
 *
 * - `absent` — no `WWW-Authenticate: Payment` header on the 402.
 * - `parsed` — header(s) present and decoded into raw challenges.
 * - `error` — header present but the codec rejected it (`DECODE_FAILED`).
 */
export type MppHeaderParse =
  | { kind: 'absent' }
  | { kind: 'parsed'; challenges: readonly MppChallenge[]; realm: string }
  | { kind: 'error'; code: string; message: string };

/** Read + decode the MPP challenge header(s) from a 402 probe response. Pure; performs no I/O and applies no filters. */
export function parseMppHeaderFromProbe(probe: SellerProbeResult): MppHeaderParse {
  const headerValues = readHeaderAll(probe.headers, HEADERS.WWW_AUTHENTICATE);
  if (headerValues.length === 0) return { kind: 'absent' };
  try {
    const challenges = parseChallengeHeaders(headerValues);
    const first = challenges[0];
    return first === undefined ? { kind: 'absent' } : { kind: 'parsed', challenges, realm: first.realm };
  } catch (err) {
    return { kind: 'error', code: 'DECODE_FAILED', message: err instanceof Error ? err.message : String(err) };
  }
}

export function inspectMppChallenges(
  challenges: readonly MppChallenge[],
  supportsAdditionalChallenge?: (challenge: MppChallenge) => boolean,
): DecodedChallenge[] {
  return summarizeChallenges(
    orderMppCharges(challenges),
    (challenge) => isPayableChallenge(challenge) || supportsAdditionalChallenge?.(challenge) === true,
  );
}

export function reduceMppInspect(state: MppInspectPhase, event: MppInspectEvent): MppInspectPhase {
  switch (event.type) {
    case 'challenges':
      return { kind: 'challenges', result: event.result };
    case 'no-payment':
      return { kind: 'no-payment', result: event.result };
    case 'blocked':
      return { kind: 'blocked', result: event.result };
    case 'errored':
      return { kind: 'error', code: event.code, message: event.message };
    default:
      return state;
  }
}

export interface MppInspectPipelineDeps {
  /** Additional payment support supplied by the caller, for inspection only. */
  supportsAdditionalChallenge?: (challenge: MppChallenge) => boolean;
  probeOptions: SellerProbeOptions;
  url: string;
  probe?: (url: string, options: SellerProbeOptions) => Promise<SellerProbeResult>;
  /** Caller-supplied `--payment-method` filter — matches a challenge's `method`. Empty filtered set ⇒ NO_FILTERED_MATCH. */
  paymentMethodFilter?: string;
  /** Caller-supplied `--intent` filter — matches a challenge's `intent`. */
  intentFilter?: string;
  /** Caller-supplied `--currency` filter — matches the decoded request's `currency`. */
  currencyFilter?: string;
  /** Caller-supplied `--rail` filter — matches the decoded request's settlement `rail`. */
  railFilter?: string;
}

/**
 * One-shot probe → parse flow for `mpp inspect`. Mirrors the probe branch of {@link runMppPayPipeline} but stops at the
 * decode step — no challenge selection, no fulfilment, no replay. Emits exactly one terminal event via `emit`.
 */
export async function runMppInspectPipeline(
  deps: MppInspectPipelineDeps,
  emit: (event: MppInspectEvent) => void,
): Promise<void> {
  const probeOptions = resolveAcceptPaymentProbeOptions(deps.probeOptions, {
    paymentMethod: deps.paymentMethodFilter,
    intent: deps.intentFilter,
  });
  let probe: SellerProbeResult;
  try {
    probe = await (deps.probe ?? sellerProbe)(deps.url, probeOptions);
  } catch (err) {
    if (err instanceof PaymentInspectionBlockedError) {
      emit({ type: 'blocked', result: err.blocked });
      return;
    }
    emit({ type: 'errored', ...inspectionError(err) });
    return;
  }

  if (probe.status !== 402) {
    if (!isSuccessStatus(probe.status)) {
      emit({
        type: 'errored',
        code: UNEXPECTED_PROBE_STATUS_CODE,
        message: `Seller returned status ${String(probe.status)} during probe; expected 2xx (no payment) or 402 (payment required).`,
      });
      return;
    }
    emit({
      type: 'no-payment',
      result: {
        outcome: 'no-payment-required',
        url: deps.url,
        method: probeOptions.method,
        status: probe.status,
        contentType: probe.contentType,
        bodySizeBytes: probe.bytes.byteLength,
      },
    });
    return;
  }

  const parse = parseMppHeaderFromProbe(probe);
  if (parse.kind === 'absent') {
    emit({
      type: 'errored',
      code: INVALID_402_CODE,
      message: 'Seller returned 402 but did not include a WWW-Authenticate: Payment header.',
    });
    return;
  }
  if (parse.kind === 'error') {
    emit({ type: 'errored', code: parse.code, message: parse.message });
    return;
  }

  const filters: ChallengeFilters = {
    ...(deps.paymentMethodFilter !== undefined ? { paymentMethod: deps.paymentMethodFilter } : {}),
    ...(deps.intentFilter !== undefined ? { intent: deps.intentFilter } : {}),
    ...(deps.currencyFilter !== undefined ? { currency: deps.currencyFilter } : {}),
    ...(deps.railFilter !== undefined ? { rail: deps.railFilter } : {}),
  };
  const filtered = filterChallenges(parse.challenges, filters);
  if (hasAnyChallengeFilter(filters) && filtered.length === 0) {
    emit({
      type: 'errored',
      code: NO_FILTERED_MATCH_CODE,
      message: buildNoFilteredMatchMessage(parse.challenges, filters),
    });
    return;
  }

  const realm = filtered[0]?.realm ?? '';
  emit({
    type: 'challenges',
    result: {
      outcome: 'challenges',
      url: deps.url,
      method: probeOptions.method,
      realm,
      challenges: inspectMppChallenges(filtered, deps.supportsAdditionalChallenge),
    },
  });
}
