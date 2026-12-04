export const WORDS_PER_CREDIT = 1000;

// Integer arithmetic on the multiplier: ceil(11 * 1.1) would be ceil(12.100000000000001).
// Note on both ledger rows of an admin-started free job (grant +N, reserve -N): they net to 0, so stats leave them out.
export const FREE_JOB_NOTE = 'Free summary started by an administrator';
export const notFreeJob = { OR: [{ note: null }, { note: { not: FREE_JOB_NOTE } }] };

export function creditsForJob(words: number, multiplier: number): number {
  return Math.max(1, Math.ceil((creditsFor(words) * Math.round(multiplier * 100)) / 100));
}

export function creditsFor(words: number): number {
  return Math.max(1, Math.ceil(words / WORDS_PER_CREDIT));
}
