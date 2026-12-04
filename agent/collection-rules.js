// Which collections the agent can buy and forward without extra cost for the user.

/** Returns a list of reasons to refuse the token. Empty means it is fine. */
export function collectionProblems(token) {
  if (!token) return ['not_found'];
  if (token.type !== 'NON_FUNGIBLE_UNIQUE') return ['not_nft'];
  const problems = [];
  const fees = token.custom_fees ?? {};
  if (token.deleted) problems.push('deleted');
  if (token.pause_status === 'PAUSED') problems.push('paused');
  if (token.kyc_key) problems.push('kyc');
  if (token.freeze_default) problems.push('frozen_by_default');
  if (fees.royalty_fees?.some((f) => f.fallback_fee)) problems.push('fallback_fee');
  if (fees.fixed_fees?.length) problems.push('fixed_fee');
  return problems;
}

export const PROBLEM_TEXT = {
  not_found: 'that token does not exist on Hedera mainnet',
  not_nft: 'that token is not an NFT collection',
  deleted: 'the collection was deleted',
  paused: 'transfers are paused',
  kyc: 'its creator must approve every holder (KYC)',
  frozen_by_default: 'new holders start frozen',
  fallback_fee: 'it charges a fallback royalty when an NFT is sent without a sale, so delivering it to you would cost extra',
  fixed_fee: 'it charges a fixed fee on every transfer',
};

export const royaltyPercent = (token) =>
  (token?.custom_fees?.royalty_fees ?? []).reduce((sum, f) => sum + (100 * f.amount.numerator) / f.amount.denominator, 0);
