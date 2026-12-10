import type { MppChallenge } from '@inflowpayai/mpp';
import type { PaymentRequirements } from '@inflowpayai/x402';
import { type DecodedChallenge, summarizeChallenge } from './mpp-decode.js';

export const X402_SCHEME_PREFERENCE = ['balance', 'exact', 'instrument'] as const;

const OTHER_OFFER = 9;

function mppPriority({ method, intent, rail, currency }: DecodedChallenge): number {
  if (intent !== 'charge') return OTHER_OFFER;
  if (method === 'inflow') {
    const settlementRail = rail ?? inflowRail(currency);
    if (settlementRail === 'balance') return 2;
    if (settlementRail === 'instrument') return 6;
  }
  if (method === 'tempo') return 4;
  if (method === 'stripe') return 7;
  if (method === 'card') return 8;
  return OTHER_OFFER;
}

function inflowRail(currency: string | undefined): string | undefined {
  if (currency === 'USD') return 'instrument';
  if (currency === 'USDC' || currency === 'USDT' || currency === 'PYUSD') return 'balance';
  return undefined;
}

function x402Priority({ scheme }: PaymentRequirements): number {
  const index = X402_SCHEME_PREFERENCE.findIndex((preferred) => preferred === scheme);
  return index < 0 ? OTHER_OFFER : index * 2 + 1;
}

export function orderMppCharges(challenges: readonly MppChallenge[]): MppChallenge[] {
  const charges = challenges
    .filter(({ intent }) => intent === 'charge')
    .map((challenge) => ({ challenge, priority: mppPriority(summarizeChallenge(challenge)) }))
    .sort((left, right) => left.priority - right.priority)
    .map(({ challenge }) => challenge);
  let index = 0;
  // Only reorder charges; subscription selection keeps the seller's order.
  return challenges.map((challenge) => (challenge.intent === 'charge' ? (charges[index++] ?? challenge) : challenge));
}

export function orderX402Offers(offers: readonly PaymentRequirements[]): PaymentRequirements[] {
  return [...offers].sort((left, right) => x402Priority(left) - x402Priority(right));
}

export type RankedPaymentOffer =
  { protocol: 'mpp'; challenge: DecodedChallenge } | { protocol: 'x402'; accept: PaymentRequirements };

export function rankPaymentOffers(
  mpp: readonly DecodedChallenge[],
  x402: readonly PaymentRequirements[],
): RankedPaymentOffer[] {
  const offers: RankedPaymentOffer[] = [
    ...x402.map((accept) => ({ protocol: 'x402' as const, accept })),
    ...mpp.map((challenge) => ({ protocol: 'mpp' as const, challenge })),
  ];
  const priority = (offer: RankedPaymentOffer) =>
    offer.protocol === 'mpp' ? mppPriority(offer.challenge) : x402Priority(offer.accept);
  return offers.sort((left, right) => priority(left) - priority(right));
}
