import { renderCards, type Summary, type TeamsMessage } from './card.ts';

type Job = {
  versionId: string; baseVersionId: string | null; attemptId: string; partIndex: number;
  part: TeamsMessage | null;
};

function retrySeconds(value: string | null) {
  if (!value) return null;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, 2147483647) : null;
}

export async function handlePublishTeams(req: Request) {
  if (req.method !== 'POST') return new Response(null, { status: 405 });
  const secret = Deno.env.get('PUBLISH_TEAMS_SECRET');
  if (!secret || req.headers.get('x-publish-secret') !== secret) return new Response(null, { status: 403 });
  const webhook = Deno.env.get('TEAMS_WEBHOOK_URL');
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!webhook?.startsWith('https://') || !url || !key) return new Response(null, { status: 503 });
  const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const deadline = performance.now() + 43000;
  const remaining = () => Math.floor(deadline - performance.now());
  async function rpc<T>(name: string, params: object, timeout: number): Promise<T> {
    const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
      method: 'POST', headers, body: JSON.stringify(params), redirect: 'error',
      signal: AbortSignal.timeout(Math.max(1, Math.min(timeout, remaining()))),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(name);
    }
    return await response.json();
  }
  try {
    const job = await rpc<Job | null>('claim_publish_teams', {}, 15000);
    if (!job) return new Response(null, { status: 204 });
    const ids = { p_version_id: job.versionId, p_attempt_id: job.attemptId };
    const advance = (action: string, params = {}) => rpc<string>('advance_publish_teams', {
      ...ids, p_part_index: job.partIndex, p_action: action, ...params,
    }, 4000);
    let parts: TeamsMessage[] | undefined;
    if (!job.part) {
      let step = 'read';
      try {
        const data = await rpc<Summary>('read_publish_teams', {
          ...ids, p_base_version_id: job.baseVersionId,
        }, remaining() - 5000);
        step = 'render';
        parts = renderCards(data);
      } catch {
        await advance(`${step}_failed`);
        return new Response(`Teams ${step} failed`, { status: 502 });
      }
    }
    const body = JSON.stringify(job.part ?? parts![0]);
    if (remaining() < 19000) {
      await advance('pause', { p_parts: parts });
      return Response.json({ versionId: job.versionId, status: 'partial' }, { status: 202 });
    }
    // A lost acknowledgement here must never be interpreted as permission to send.
    if (await advance('post', { p_parts: parts }) !== 'sending') throw new Error('Lease lost');
    let http: number | null = null;
    let delay: number | null = null;
    try {
      const response = await fetch(webhook, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
        redirect: 'error', signal: AbortSignal.timeout(10000),
      });
      http = response.status;
      if (http === 429) delay = retrySeconds(response.headers.get('retry-after'));
      await response.body?.cancel();
    } catch {
      console.warn('Teams transport error', job.versionId, job.partIndex);
    }
    const status = await advance('result', { p_http: http, p_retry_seconds: delay });
    return Response.json({ versionId: job.versionId, partIndex: job.partIndex, status }, {
      status: status === 'accepted' ? 200 : status === 'partial' ? 202 : 502,
    });
  } catch {
    return new Response('Publish notification processing failed', { status: 502 });
  }
}
