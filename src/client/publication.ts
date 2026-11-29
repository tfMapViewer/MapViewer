import { ui } from '../viewer/site-language.ts';
import { api, mine } from './api.ts';
import type { PublishedMapRecord } from '../shared/types.ts';
import type { ApiError } from './api.ts';

export interface PendingPublication {
  id: string;
  token: string;
  title: string;
  unconfirmedUntil?: number;
  previewId?: string;
  bodyHash?: string;
}

type PublicationStatus =
  | { state: 'queued' | 'running' }
  | { state: 'failed'; error: string; status: number }
  | { state: 'published'; map: PublishedMapRecord };

const prefix = 'tf3.publish.';
const requests = new Map<string, Promise<PublicationStatus>>();
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

export function pendingPublications(): PendingPublication[] {
  try {
    return Object.keys(localStorage).filter(key => key.startsWith(prefix)).flatMap(key => {
      try {
        const value = JSON.parse(localStorage.getItem(key) || 'null') as PendingPublication | null;
        return value && /^[0-9a-f]{64}$/.test(value.id) && /^[0-9a-f]{48}$/.test(value.token)
          && typeof value.title === 'string' ? [value] : [];
      } catch { return []; }
    });
  } catch { return []; }
}

export function forgetPublication(id: string): void {
  try { localStorage.removeItem(prefix + id); } catch {}
}

export async function publicationStatus(job: PendingPublication): Promise<PublicationStatus> {
  const pending = requests.get(job.id);
  if (pending) return pending;
  const request = api<PublicationStatus>('/api/publish/' + job.id, {
    headers: { Authorization: 'Bearer ' + job.token },
    signal: AbortSignal.timeout(12_000),
  }).then(status => {
    if (status.state === 'published') {
      savePublishedMap(status.map, job.previewId);
      forgetPublication(job.id);
    }
    return status;
  }).finally(() => requests.delete(job.id));
  requests.set(job.id, request);
  return request;
}

export function publicationLabel(state: 'queued' | 'running'): string {
  return state === 'running'
    ? ui('正在校验地图…', 'Validating map…')
    : ui('正在等待校验…', 'Waiting for validation…');
}

export class PublicationPendingError extends Error {}

class PublicationStorageError extends Error {
  constructor() {
    super(ui('无法保存发布凭据。请允许此站点使用本地存储后重试。',
      'Could not save publication credentials. Allow local storage for this site and try again.'));
  }
}

export function pendingPublicationFor(previewId: string): PendingPublication | undefined {
  return pendingPublications().find(job => job.previewId === previewId);
}

export async function preparePublication(
  body: Blob, title: string, previewId: string, pending: PendingPublication | undefined,
): Promise<PendingPublication | undefined> {
  if (!pending && !document.querySelector('meta[name="tf3-async-publish"]')) return undefined;
  const bodyHash = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', await body.arrayBuffer())));
  const token = hex(crypto.getRandomValues(new Uint8Array(24)));
  const id = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));
  const existing = pending ?? pendingPublicationFor(previewId);
  if (existing) {
    if (existing.bodyHash !== bodyHash) throw new PublicationPendingError(ui(
      '上次上传结果还未确认。请恢复原来的发布设置，或在「我的发布」查看。',
      'The previous upload is unconfirmed. Restore its original publish settings or check My maps.',
    ));
    return existing;
  }

  const job = { id, token, title, previewId, bodyHash, unconfirmedUntil: Date.now() + 10 * 60_000 };
  const key = prefix + job.id, value = JSON.stringify(job);
  try {
    localStorage.setItem(key, value);
    if (localStorage.getItem(key) !== value) throw new PublicationStorageError();
  } catch { throw new PublicationStorageError(); }
  return job;
}

export async function uploadPublication(
  body: Blob, job: PendingPublication | undefined, retrying: boolean, onProgress: (size: number | null) => void,
): Promise<PublishedMapRecord | PendingPublication> {
  return new Promise((resolve, reject) => {
    const upload = new XMLHttpRequest();
    upload.open('POST', '/api/maps');
    upload.setRequestHeader('Content-Type', 'application/octet-stream');
    if (job) upload.setRequestHeader('X-TF3-Publish-Token', job.token);
    upload.responseType = 'json';
    upload.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded); };
    upload.upload.onload = () => onProgress(null);
    const interrupted = () => reject(new PublicationPendingError(ui(
      '连接中断。再次点击发布可确认上次结果，也可以在「我的发布」查看。',
      'Connection interrupted. Click Publish again to check the result, or see My maps.',
    )));
    upload.onerror = upload.ontimeout = upload.onabort = interrupted;
    upload.onload = () => {
      const result = upload.response;
      if (job && upload.status === 202 && result?.id === job.id) {
        const accepted = { ...job, unconfirmedUntil: undefined };
        // The original credential was stored before sending. It remains usable
        // even if this update fails after the browser has accepted the request.
        try { localStorage.setItem(prefix + job.id, JSON.stringify(accepted)); } catch {}
        resolve(accepted);
      } else if (upload.status === 201 && result?.ownerToken) {
        try { savePublishedMap(result as PublishedMapRecord, job?.previewId); }
        catch (error) { reject(error); return; }
        if (job) forgetPublication(job.id);
        resolve(result as PublishedMapRecord);
      } else if (job && (upload.status >= 500 || upload.status === 202 || !upload.status)) {
        interrupted();
      } else {
        if (job && (upload.status === 410 || (!retrying && upload.status >= 400 && upload.status < 500))) forgetPublication(job.id);
        const message = result?.error || ui(`请求失败（${upload.status}）`, `Request failed (${upload.status})`);
        reject(Object.assign(new Error(message), { status: upload.status }) as ApiError);
      }
    };
    upload.send(body);
  });
}

function savePublishedMap(map: PublishedMapRecord, previewId?: string): void {
  const { id, title, ownerToken, createdAt } = map;
  try { mine.add({ id, title, ownerToken, createdAt, previewId }); }
  catch { throw new PublicationStorageError(); }
}

export async function awaitPublication(
  job: PendingPublication, onState: (state: 'queued' | 'running') => void, checkBeforeUpload = false,
): Promise<PublishedMapRecord | null> {
  let failures = 0, acknowledged = !checkBeforeUpload || job.unconfirmedUntil === undefined;
  for (;;) {
    let result: PublicationStatus;
    try {
      result = await publicationStatus(job);
      failures = 0;
    } catch (error) {
      if (error instanceof PublicationStorageError) throw error;
      if ((error as ApiError)?.status === 404 && !acknowledged) return null;
      if (++failures >= 4) throw new PublicationPendingError(ui(
        '暂时无法获取进度。再次点击发布可查询原任务。',
        'Could not check progress. Click Publish again to check the same submission.',
      ));
      await new Promise(resolve => setTimeout(resolve, 2500));
      continue;
    }
    if (result.state === 'published') return result.map;
    if (result.state === 'failed') {
      forgetPublication(job.id);
      throw new Error(result.error);
    }
    acknowledged = true;
    onState(result.state);
    await new Promise(resolve => setTimeout(resolve, 2500));
  }
}
