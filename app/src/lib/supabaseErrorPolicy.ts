function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '');
}

export function isMissingRpcSignatureError(error: unknown): boolean {
  return /could not find the function|schema cache|PGRST202|function .* does not exist/i.test(errorMessage(error));
}

export function isStatementTimeoutError(error: unknown): boolean {
  return /statement timeout|canceling statement due to statement timeout/i.test(errorMessage(error));
}

export function shouldUseLegacyWorkspaceWindowRpc(error: unknown): boolean {
  return isMissingRpcSignatureError(error);
}

/** An absent or malformed acknowledgement is not proof that the write failed. */
export function classifySeasonalDraftRejection(error: unknown): 'stale' | 'validation' | 'permission' | null {
  if (!error || typeof error !== 'object') return null;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code === 'PT409' || code === '40001') return 'stale';
  if (code === '42501') return 'permission';
  if (typeof code === 'string' && /^(22|23)[0-9A-Z]{3}$/.test(code)) return 'validation';
  if (code || typeof message !== 'string') return null;
  if (/(?:^|: )(?:draft (?:revision|snapshot|field preimage) changed|stale (?:seasonal )?draft revision|preview hash changed|import is not committable)\b/i.test(message)) return 'stale';
  if (/(?:^|: )(?:invalid schedule data|duplicate flight number|invalid counters|invalid check-in windows)$/i.test(message)) return 'validation';
  return null;
}
