import type { PaymentRequirements } from '@inflowpayai/x402';
import { AepInspectError, type AepOpenApiOperationPolicy, type InspectServiceResult } from '@aep-foundation/agent';
import type { ServiceInspection } from '@offering-protocol/agent';
import { fromFoundationRequirements } from '@inflowpayai/x402-buyer';
import { sellerProbe, type SellerProbeOptions, type SellerProbeResult } from '@inflowpayai/x402-buyer/probe';
import type { DecodedChallenge } from './mpp-decode.js';
import { inspectMppChallenges, parseMppHeaderFromProbe, type MppInspectPipelineDeps } from './mpp-inspect.js';
import { resolveAcceptPaymentProbeOptions } from './mpp-shared.js';
import { orderX402Offers, rankPaymentOffers, type RankedPaymentOffer } from './payment-offer-order.js';
import { excludeUnsupportedAccepts, isSuccessStatus, UNEXPECTED_PROBE_STATUS_CODE } from './x402-shared.js';
import { parseX402HeaderFromProbe } from './x402-inspect.js';

/**
 * Per-protocol view of a single 402 response, for the protocol-agnostic `inflow inspect`. Both sections are derived
 * from **one** `sellerProbe` call — MPP and x402 challenges ride the same 402, so there is exactly one HTTP request.
 *
 * Use `mpp inspect` or `x402 inspect` for protocol-specific filters and detail.
 */
export type MppSection =
  /** No `WWW-Authenticate: Payment` header on the 402. */
  | { kind: 'absent' }
  /** Header present with at least one supported MPP challenge. */
  | {
      kind: 'challenges';
      realm: string;
      challenges: readonly DecodedChallenge[];
      advertisedChallenges?: readonly DecodedChallenge[];
    }
  /** Header present with only unsupported MPP challenges. */
  | {
      kind: 'none-inflow';
      methods: readonly string[];
      realm?: string;
      advertisedChallenges?: readonly DecodedChallenge[];
    }
  /** Header present but the codec rejected it. */
  | { kind: 'error'; code: string; message: string };

export type X402Section =
  /** No `PAYMENT-REQUIRED` header on the 402. */
  | { kind: 'absent' }
  /** Header present and decoded. `accepts` excludes Permit2 offers and may be empty. */
  | {
      kind: 'accepts';
      resource: string;
      x402Version: number;
      accepts: readonly PaymentRequirements[];
      warning?: string;
      extensions?: Record<string, unknown>;
    }
  /** Header present but the codec rejected it. */
  | { kind: 'error'; code: string; message: string };

export type AepInspectSource = 'openapi' | 'challenge' | 'anonymous_probe' | 'not_checked';

export type AepSection =
  | { kind: 'absent'; openApiPolicy?: AepOpenApiOperationPolicy; source: 'anonymous_probe' | 'not_checked' }
  | {
      kind: 'discovered';
      inspect: InspectServiceResult;
      source: 'anonymous_probe';
    }
  | {
      kind: 'blocked';
      inspect: InspectServiceResult;
      message: string;
      policy: AepOpenApiOperationPolicy;
      source: 'openapi';
    }
  | { kind: 'openapi'; inspect: InspectServiceResult; policy: AepOpenApiOperationPolicy }
  | {
      kind: 'service';
      inspect: InspectServiceResult;
      openApiPolicy?: AepOpenApiOperationPolicy;
      reason?: string;
      source: 'challenge';
    }
  | {
      kind: 'error';
      code: string;
      message: string;
      openApiPolicy?: AepOpenApiOperationPolicy;
      reason?: string;
      source: 'challenge';
    };

export type OdpSection =
  | { kind: 'absent' }
  | { kind: 'service'; inspect: ServiceInspection }
  | { kind: 'error'; code: string; message: string };

/** Result when the seller responded 402: both protocol sections decoded from the same response. */
export interface CombinedInspectResult {
  outcome: 'inspected';
  url: string;
  method: string;
  status?: number;
  odp: OdpSection;
  aep: AepSection;
  mpp: MppSection;
  x402: X402Section;
}

/** Result when the seller responded 2xx — nothing to inspect. Symmetric with the per-protocol no-payment branches. */
export interface CombinedInspectNoPayment {
  outcome: 'no-payment-required';
  url: string;
  method: string;
  status: number;
  contentType: string | undefined;
  bodySizeBytes: number;
  odp: OdpSection;
  aep: AepSection;
}

export type CombinedInspectPhase =
  | { kind: 'probing' }
  | { kind: 'inspected'; result: CombinedInspectResult }
  | { kind: 'no-payment'; result: CombinedInspectNoPayment }
  | { kind: 'error'; code: string; message: string };

export type CombinedInspectEvent =
  | { type: 'inspected'; result: CombinedInspectResult }
  | { type: 'no-payment'; result: CombinedInspectNoPayment }
  | { type: 'errored'; code: string; message: string };

export function reduceCombinedInspect(state: CombinedInspectPhase, event: CombinedInspectEvent): CombinedInspectPhase {
  switch (event.type) {
    case 'inspected':
      return { kind: 'inspected', result: event.result };
    case 'no-payment':
      return { kind: 'no-payment', result: event.result };
    case 'errored':
      return { kind: 'error', code: event.code, message: event.message };
    default:
      return state;
  }
}

export interface CombinedInspectPipelineDeps {
  /** Additional MPP payment support supplied by the caller, for inspection only. */
  supportsAdditionalMppChallenge?: MppInspectPipelineDeps['supportsAdditionalChallenge'];
  inspectOdp?: (serviceUrl: string) => Promise<ServiceInspection>;
  inspectAep?: (serviceUrl: string) => Promise<InspectServiceResult>;
  inspectAepPolicy?: (
    inspect: InspectServiceResult,
    input: { method: string; url: string },
  ) => Promise<AepOpenApiOperationPolicy>;
  authenticatedProbe?: (
    inspect: InspectServiceResult,
    input: SellerProbeOptions & { url: string },
  ) => Promise<SellerProbeResult | undefined>;
  probe?: (url: string, options: SellerProbeOptions) => Promise<SellerProbeResult>;
  probeOptions: SellerProbeOptions;
  url: string;
}

async function buildOdpSection(deps: CombinedInspectPipelineDeps): Promise<OdpSection> {
  if (deps.inspectOdp === undefined) return { kind: 'absent' };
  try {
    return { kind: 'service', inspect: await deps.inspectOdp(deps.url) };
  } catch (error) {
    const status =
      typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
        ? error.status
        : undefined;
    if (status === 404 || status === 410) return { kind: 'absent' };
    const code =
      typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
        ? error.code
        : 'ODP_INSPECT_FAILED';
    return { kind: 'error', code, message: error instanceof Error ? error.message : String(error) };
  }
}

function aepChallenge(probe: SellerProbeResult): { present: boolean; reason?: string } {
  const value = probe.headers.get('www-authenticate');
  if (value === null) return { present: false };
  const match = /(?:^|,)\s*AEP(?:\s+[^,]*)?/i.exec(value);
  const reason = /(?:^|[,\s])reason="([a-z0-9_]+)"/i.exec(value)?.[1];
  return match === null ? { present: false } : { present: true, ...(reason === undefined ? {} : { reason }) };
}

async function buildAepSection(
  probe: SellerProbeResult,
  deps: CombinedInspectPipelineDeps,
  fallback?: { inspect: InspectServiceResult; policy: AepOpenApiOperationPolicy },
): Promise<AepSection> {
  const challenge = aepChallenge(probe);
  if (!challenge.present)
    return fallback === undefined
      ? { kind: 'absent', source: 'anonymous_probe' }
      : fallback.policy.state === 'public'
        ? { kind: 'openapi', inspect: fallback.inspect, policy: fallback.policy }
        : { kind: 'discovered', inspect: fallback.inspect, source: 'anonymous_probe' };
  const reason = challenge.reason === undefined ? {} : { reason: challenge.reason };
  if (deps.inspectAep === undefined) {
    return {
      kind: 'error',
      code: 'AEP_INSPECT_UNAVAILABLE',
      message: 'AEP Inspect is unavailable.',
      ...(fallback === undefined ? {} : { openApiPolicy: fallback.policy }),
      source: 'challenge',
      ...reason,
    };
  }
  try {
    return {
      kind: 'service',
      inspect: fallback?.inspect ?? (await deps.inspectAep(deps.url)),
      ...(fallback === undefined ? {} : { openApiPolicy: fallback.policy }),
      source: 'challenge',
      ...reason,
    };
  } catch (error) {
    const identityMismatch = error instanceof AepInspectError && String(error.code) === 'service_identity_mismatch';
    return {
      kind: 'error',
      code: identityMismatch ? 'AEP_SERVICE_IDENTITY_MISMATCH' : 'AEP_INSPECT_FAILED',
      message: error instanceof Error ? error.message : String(error),
      ...(fallback === undefined ? {} : { openApiPolicy: fallback.policy }),
      source: 'challenge',
      ...reason,
    };
  }
}

async function buildOpenApiAepSection(deps: CombinedInspectPipelineDeps): Promise<{
  fallback?: { inspect: InspectServiceResult; policy: AepOpenApiOperationPolicy };
  probe?: SellerProbeResult;
  section?: AepSection;
}> {
  if (deps.inspectAep === undefined || deps.inspectAepPolicy === undefined) return {};
  try {
    const inspect = await deps.inspectAep(deps.url);
    const policy = await deps.inspectAepPolicy(inspect, { method: deps.probeOptions.method, url: deps.url });
    if (policy.state === 'fallback') return { fallback: { inspect, policy } };
    if (policy.state === 'required' && deps.authenticatedProbe !== undefined) {
      const probe = await deps.authenticatedProbe(inspect, { url: deps.url, ...deps.probeOptions });
      if (probe !== undefined) {
        return { section: { kind: 'openapi', inspect, policy }, probe };
      }
    }
    if (policy.state === 'required') {
      return {
        section: {
          kind: 'blocked',
          inspect,
          message:
            'AEP authentication is required before payment terms can be inspected. Enroll or grant first, then rerun inspect.',
          policy,
          source: 'openapi',
        },
      };
    }
    return { fallback: { inspect, policy } };
  } catch {
    return {};
  }
}

/** Decode and rank the seller's MPP offers. */
export function buildMppSection(
  probe: SellerProbeResult,
  supportsAdditionalChallenge?: MppInspectPipelineDeps['supportsAdditionalChallenge'],
): MppSection {
  const authenticate = probe.headers.get('www-authenticate');
  if (authenticate === null || !/(?:^|,)\s*Payment\s+/i.test(authenticate)) return { kind: 'absent' };
  const parse = parseMppHeaderFromProbe(probe);
  if (parse.kind === 'absent') return { kind: 'absent' };
  if (parse.kind === 'error') return { kind: 'error', code: parse.code, message: parse.message };
  const advertisedChallenges = inspectMppChallenges(parse.challenges, supportsAdditionalChallenge);
  const challenges = advertisedChallenges.filter(({ payable }) => payable === true);
  if (challenges.length === 0) {
    return {
      kind: 'none-inflow',
      methods: [...new Set(advertisedChallenges.map(({ method }) => method))].sort((a, b) => a.localeCompare(b)),
      realm: parse.realm,
      advertisedChallenges,
    };
  }
  return {
    kind: 'challenges',
    realm: parse.realm,
    challenges,
    ...(challenges.length === advertisedChallenges.length ? {} : { advertisedChallenges }),
  };
}

export function combinedPaymentOffers(mpp: MppSection, x402: X402Section): RankedPaymentOffer[] {
  const challenges =
    mpp.kind === 'challenges'
      ? (mpp.advertisedChallenges ?? mpp.challenges)
      : mpp.kind === 'none-inflow'
        ? (mpp.advertisedChallenges ?? [])
        : [];
  return rankPaymentOffers(challenges, x402.kind === 'accepts' ? x402.accepts : []);
}

/** Build the x402 section from a 402 probe — decode the `PAYMENT-REQUIRED` header into the buyer-facing accepts. */
export function buildX402Section(probe: SellerProbeResult): X402Section {
  const parse = parseX402HeaderFromProbe(probe);
  if (parse.kind === 'absent') return { kind: 'absent' };
  if (parse.kind === 'error') return { kind: 'error', code: parse.code, message: parse.message };
  const { decoded, warning } = excludeUnsupportedAccepts(parse.decoded);
  return {
    kind: 'accepts',
    resource: decoded.resource.url,
    x402Version: decoded.x402Version,
    accepts: orderX402Offers(fromFoundationRequirements(decoded.accepts)),
    ...(warning === undefined ? {} : { warning }),
    ...(decoded.extensions !== undefined ? { extensions: decoded.extensions } : {}),
  };
}

/**
 * One-shot probe → decode flow for the protocol-agnostic `inflow inspect`. Probes once, then decodes both MPP and x402
 * challenges off the same response. Emits exactly one terminal event via `emit`. Read-only — no auth, no payment, no
 * caller filters.
 */
export async function runCombinedInspectPipeline(
  deps: CombinedInspectPipelineDeps,
  emit: (event: CombinedInspectEvent) => void,
): Promise<void> {
  const odpPromise = buildOdpSection(deps);
  const resolvedProbeOptions = resolveAcceptPaymentProbeOptions(deps.probeOptions);
  const openApiAep = await buildOpenApiAepSection({ ...deps, probeOptions: resolvedProbeOptions });
  if (openApiAep.section !== undefined) {
    if (openApiAep.probe !== undefined) {
      emit({
        type: 'inspected',
        result: {
          outcome: 'inspected',
          url: deps.url,
          method: resolvedProbeOptions.method,
          status: openApiAep.probe.status,
          odp: await odpPromise,
          aep: openApiAep.section,
          mpp: buildMppSection(openApiAep.probe, deps.supportsAdditionalMppChallenge),
          x402: buildX402Section(openApiAep.probe),
        },
      });
      return;
    }
    emit({
      type: 'inspected',
      result: {
        outcome: 'inspected',
        url: deps.url,
        method: resolvedProbeOptions.method,
        odp: await odpPromise,
        aep: openApiAep.section,
        mpp: { kind: 'absent' },
        x402: { kind: 'absent' },
      },
    });
    return;
  }

  let probe: SellerProbeResult;
  try {
    probe = await (deps.probe ?? sellerProbe)(deps.url, resolvedProbeOptions);
  } catch (err) {
    emit({ type: 'errored', code: 'INSPECT_FAILED', message: err instanceof Error ? err.message : String(err) });
    return;
  }

  const aep = await buildAepSection(probe, deps, openApiAep.fallback);

  if (probe.status !== 402 && !(probe.status === 401 && aep.kind !== 'absent')) {
    if (!isSuccessStatus(probe.status)) {
      emit({
        type: 'errored',
        code: UNEXPECTED_PROBE_STATUS_CODE,
        message: `Seller returned status ${String(probe.status)} during probe; expected 2xx, an AEP authentication challenge, or 402.`,
      });
      return;
    }
    emit({
      type: 'no-payment',
      result: {
        outcome: 'no-payment-required',
        url: deps.url,
        method: resolvedProbeOptions.method,
        status: probe.status,
        contentType: probe.contentType,
        bodySizeBytes: probe.bytes.byteLength,
        odp: await odpPromise,
        aep,
      },
    });
    return;
  }

  emit({
    type: 'inspected',
    result: {
      outcome: 'inspected',
      url: deps.url,
      method: resolvedProbeOptions.method,
      status: probe.status,
      odp: await odpPromise,
      aep,
      mpp: buildMppSection(probe, deps.supportsAdditionalMppChallenge),
      x402: buildX402Section(probe),
    },
  });
}
