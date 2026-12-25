import type { ImageCharacterPrompt } from '@/autoTag/protocol';
import type { ComfyImageResult } from '@/backends/comfyui';
import type { Orientation } from '@/backends/size';
import { randomUuid } from '@/randomUuid';
import { getContext } from '@/st/context';
import type { LatentApiSettings } from '@/state/settings';

/**
 * 「Latent 原生 API」出图后端(latent.moe 的 /api/generate,MOSS-Image)。
 * 与旧 latent 渠道(NAI 协议,走 backends/nai.ts 的 flatten)无关。
 *
 * 流程(按 2026-12 接口文档):
 * 1. POST /api/generate → 202 + 整份任务对象(id、status:"queued"…)
 * 2. GET /api/generate/{id} 轮询,status 依次 queued / leased → running → succeeded;成功时 artworkId 有值
 * 3. GET /api/media/{artworkId}(不带 size)→ 原图;size=preview 是有损 webp
 *
 * 请求仍经酒馆转发(/proxy/<地址>),前提是酒馆 config.yaml 里 enableCorsProxy: true;
 * 上游文档现已声明端点会返回 Access-Control-Allow-Origin: *,但保留转发不改变既有部署行为。
 */

export class LatentApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'LatentApiError';
    this.status = status;
  }
}

/**
 * 提示词超过接口上限。与普通故障分开:卡片据此把这一张标成「跳过」并继续下一张,
 * 而不是把整条自动出图流程按失败处理。
 */
export class LatentPromptTooLongError extends LatentApiError {
  readonly length: number;
  readonly limit: number;
  constructor(length: number, limit: number) {
    super(`提示词 ${length} 字符,超过接口上限(${limit} 字符),请在编辑弹窗里删减`);
    this.name = 'LatentPromptTooLongError';
    this.length = length;
    this.limit = limit;
  }
}

/**
 * 接口的提示词上限。2026-12 文档:prompt 1–2000 字符。
 * 超一点(10% 以内)截断发送,超太多跳过。
 */
export const LATENT_API_PROMPT_LIMIT = 2000;
/** 超上限不超过这个比例(10%)时,截断到上限发送;超过则跳过。 */
export const LATENT_API_PROMPT_TRUNCATE_SLACK_RATIO = 0.1;

/**
 * 在 limit 内按分隔符边界截断,尽量不切半截 tag:
 * 优先句末 ". ",其次 tag 逗号 ", ",再换行;边界太靠前(不足一半)才硬切到 limit。
 * 截断后去掉尾部标点与空白。
 */
export function truncateLatentPrompt(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const head = text.slice(0, limit);
  const boundary = Math.max(
    head.lastIndexOf('. '),
    head.lastIndexOf(', '),
    head.lastIndexOf('\n'),
  );
  const cut = boundary > limit * 0.5 ? boundary : limit;
  return head.slice(0, cut).replace(/[\s,.;、。]+$/, '');
}
/** 显示与随图记录用的模型名(接口不让选模型,固定是这一个)。 */
export const LATENT_API_MODEL = 'MOSS-Image';
const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 10 * 60 * 1000;
/** 仍在跑的任务状态;其余(除 succeeded)一律当失败。 */
const PENDING_STATUSES = new Set(['queued', 'leased', 'running']);
const PROXY_PREFIX = '/proxy/';
/** NAI 专用的角色互动前缀;旧 NAI tag 换到本渠道时去掉,MOSS 不认它们。 */
const NAI_INTERACTION_PREFIX = /\b(?:source|target|mutual)#/gi;

/** 任务对象里本模块用得到的字段(实测返回远不止这些)。 */
interface LatentJob {
  id?: string;
  status?: string;
  artworkId?: string | null;
  errorCode?: string | null;
  width?: number;
  height?: number;
  seed?: number;
}

export interface LatentApiGenerateValues {
  prompt: string;
  nl: string;
  characters: ImageCharacterPrompt[];
  seed: number;
  size: Orientation;
}

export interface LatentApiImageOutput {
  result: ComfyImageResult;
  /** 实际发出的整串提示词。 */
  prompt: string;
  /** 任务返回的实际出图尺寸。 */
  width: number;
  height: number;
}

function proxied(conn: Pick<LatentApiSettings, 'url'>, path: string): string {
  return `${PROXY_PREFIX}${conn.url.trim().replace(/\/+$/, '')}${path}`;
}

/** 请求头:Key + 酒馆的 CSRF 令牌(转发路由在酒馆自己的服务器上)。 */
function headers(conn: Pick<LatentApiSettings, 'key'>, extra: Record<string, string> = {}): Record<string, string> {
  const csrf = getContext()?.getRequestHeaders?.()['X-CSRF-Token'];
  return { Authorization: `Bearer ${conn.key.trim()}`, ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...extra };
}

/** 站点报错体是 {"error":"…"};酒馆转发报错不是 JSON。 */
async function readError(resp: Response): Promise<string> {
  const text = (await resp.text().catch(() => '')).trim();
  try {
    const json = JSON.parse(text) as { error?: unknown };
    if (typeof json?.error === 'string') return json.error;
  } catch {
    /* 非 JSON:多半是酒馆转发自己的报错页 */
  }
  return text.slice(0, 200);
}

async function httpError(resp: Response, label: string): Promise<LatentApiError> {
  const detail = await readError(resp);
  if (resp.status === 401) return new LatentApiError(`${label}:API Key 错误或无效`, 401);
  if (resp.status === 429) {
    return new LatentApiError(
      detail === 'quota_exhausted'
        ? `${label}:本周生成额度已用完(quota_exhausted),请等额度重置后再试`
        : `${label}:请求过于频繁(429),请稍后再试`,
      429,
    );
  }
  if (resp.status === 503 && detail === 'queue_full') {
    return new LatentApiError(`${label}:站点队列已满(queue_full),请稍后再试`, 503);
  }
  if (resp.status === 409 && detail === 'too_many_active') {
    return new LatentApiError(`${label}:已有一个出图任务在进行(too_many_active),请等它完成`, 409);
  }
  return new LatentApiError(`${label} (${resp.status})${detail ? `:${detail}` : ''}`, resp.status);
}

/** 去掉旧 NAI 互动前缀与空逗号,保留标签原词。 */
function cleanTag(tag: string): string {
  return tag
    .replace(NAI_INTERACTION_PREFIX, '')
    .replace(/\s*,\s*(?=,|$)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** 画风句补句末标点;已有中英文句末标点则不动。 */
function withSentenceEnd(text: string): string {
  return /[。.!！?？]$/.test(text) ? text : `${text}。`;
}

/**
 * 组装发给 MOSS-Image 的提示词:画风前缀 + 自然语言主体 + 英文标签补充。
 * 不再使用 Anima 的 `Scene:… Char1:… Description:…` 包装:MOSS 文档没有这套结构,
 * 它读完整句子,也可把 Danbooru 标签混在句子里。size 不进串,它走 resolution。
 *
 * - 自然语言部分取 Base nl,若旧数据带角色 nl 也接在后面;
 * - 标签部分取 Base tag 与各角色 tag,去掉 NAI 互动前缀并按小写去重,供模型锚定身份与细节;
 * - 关闭自然语言时没有 nl,最终就是「画风句 + 标签串」。
 */
export function latentApiPrompt(
  conn: Pick<LatentApiSettings, 'positivePrefix'>,
  values: Pick<LatentApiGenerateValues, 'prompt' | 'nl' | 'characters'>,
): string {
  const style = conn.positivePrefix.trim();
  const naturalParts: string[] = [];
  if (values.nl.trim()) naturalParts.push(values.nl.trim());
  for (const character of values.characters) {
    const nl = character.nl?.trim();
    if (nl) naturalParts.push(nl);
  }
  const natural = naturalParts.join(' ');

  const seen = new Set<string>();
  const tags: string[] = [];
  const addTags = (raw: string) => {
    for (const part of cleanTag(raw).split(',')) {
      const tag = part.trim();
      if (!tag) continue;
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      tags.push(tag);
    }
  };
  addTags(values.prompt);
  for (const character of values.characters) addTags(character.tag);
  const tagText = tags.join(', ');

  if (natural) {
    const head = style ? withSentenceEnd(style) : '';
    return `${head}${natural}${tagText ? ` ${tagText}` : ''}`.trim();
  }
  if (!style) return tagText;
  return `${withSentenceEnd(style)}${tagText ? ` ${tagText}` : ''}`.trim();
}

/** 发请求;网络层失败(酒馆没起、转发没开导致连接被拒)给人话。 */
async function send(url: string, init: RequestInit, label: string): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new LatentApiError(`${label}:请求没有发出去,请确认酒馆正在运行且已开启 enableCorsProxy`);
  }
}

async function queueJob(conn: LatentApiSettings, values: LatentApiGenerateValues, prompt: string, signal?: AbortSignal): Promise<LatentJob> {
  const negative = conn.negativePrompt.trim();
  const body = {
    prompt,
    ...(negative ? { negativePrompt: negative } : {}),
    seed: values.seed,
    resolution: values.size,
    steps: conn.steps,
    sampler: conn.sampler,
    scheduler: conn.scheduler,
  };
  const resp = await send(
    proxied(conn, '/api/generate'),
    {
      method: 'POST',
      // 每次出图一个新的 Idempotency-Key:接口靠它让「同一次请求重发」不重复排队
      headers: headers(conn, { 'Content-Type': 'application/json', 'Idempotency-Key': randomUuid() }),
      body: JSON.stringify(body),
      signal,
    },
    'Latent 排队',
  );
  if (!resp.ok) throw await httpError(resp, 'Latent 排队失败');
  return (await resp.json()) as LatentJob;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    }, { once: true });
  });
}

/** 查一次任务。5xx / 网络抖动重试一次:GET 是幂等的,一次抖动不该让整张图作废。 */
async function readJob(conn: LatentApiSettings, id: string, signal?: AbortSignal): Promise<LatentJob> {
  for (let attempt = 0; ; attempt += 1) {
    const resp = await send(proxied(conn, `/api/generate/${encodeURIComponent(id)}`), { headers: headers(conn), signal }, 'Latent 查询');
    if (resp.ok) return (await resp.json()) as LatentJob;
    if (resp.status < 500 || attempt >= 1) throw await httpError(resp, 'Latent 查询任务失败');
    await sleep(POLL_INTERVAL_MS, signal);
  }
}

/** 轮询到终态。取消只停止轮询:已排队的任务在站点上仍会跑完,图落在用户的私人作品里。 */
async function waitForJob(conn: LatentApiSettings, job: LatentJob, signal?: AbortSignal): Promise<LatentJob> {
  const id = job.id;
  if (!id) throw new LatentApiError('Latent 排队成功但没有返回任务 id');
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let current = job;
  while (PENDING_STATUSES.has(current.status ?? '')) {
    if (Date.now() > deadline) throw new LatentApiError('Latent 生成超时(10 分钟),请到站点作品页查看');
    await sleep(POLL_INTERVAL_MS, signal);
    current = await readJob(conn, id, signal);
  }
  if (current.status !== 'succeeded' || !current.artworkId) {
    throw new LatentApiError(`Latent 生成失败:${current.errorCode || current.status || '未知原因'}`);
  }
  return current;
}

/** 取原图:不带 size 参数 = PNG 原图(实测;size=preview 是同尺寸的有损 webp)。 */
async function fetchArtwork(conn: LatentApiSettings, artworkId: string, signal?: AbortSignal): Promise<ComfyImageResult> {
  const resp = await send(proxied(conn, `/api/media/${encodeURIComponent(artworkId)}`), { headers: headers(conn), signal }, 'Latent 取图');
  if (!resp.ok) throw await httpError(resp, 'Latent 取图失败');
  const blob = await resp.blob();
  const format = (blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
  const url = URL.createObjectURL(blob);
  return {
    url,
    filename: `latent-${Date.now()}.${format}`,
    format,
    revoke() {
      URL.revokeObjectURL(url);
    },
  };
}

/**
 * 出一张图。超过提示词上限时:
 * - 超 10% 以内:按边界截断到上限发送(截掉的只是尾巴,主体保留);
 * - 超 10% 以上:报 LatentPromptTooLongError,卡片跳过这一张,不把整条流程当失败。
 */
export async function generateLatentApiImage(
  conn: LatentApiSettings,
  values: LatentApiGenerateValues,
  signal?: AbortSignal,
): Promise<LatentApiImageOutput> {
  if (!conn.key.trim()) throw new LatentApiError('请先填写 Latent API Key');
  if (!values.prompt.trim()) throw new LatentApiError('正向提示词不能为空');
  const prompt = latentApiPrompt(conn, values);
  let finalPrompt = prompt;
  if (prompt.length > LATENT_API_PROMPT_LIMIT) {
    const slack = Math.floor(LATENT_API_PROMPT_LIMIT * LATENT_API_PROMPT_TRUNCATE_SLACK_RATIO);
    if (prompt.length <= LATENT_API_PROMPT_LIMIT + slack) {
      finalPrompt = truncateLatentPrompt(prompt, LATENT_API_PROMPT_LIMIT);
      console.warn(
        `[柏宝绘] Latent 提示词 ${prompt.length} 字符,超过上限 ${LATENT_API_PROMPT_LIMIT},已截断到 ${finalPrompt.length} 字符发送`,
      );
    } else {
      throw new LatentPromptTooLongError(prompt.length, LATENT_API_PROMPT_LIMIT);
    }
  }
  const queued = await queueJob(conn, values, finalPrompt, signal);
  const done = await waitForJob(conn, queued, signal);
  const result = await fetchArtwork(conn, done.artworkId as string, signal);
  return { result, prompt: finalPrompt, width: done.width ?? 0, height: done.height ?? 0 };
}

/**
 * 测试连接。接口没有验 Key 的端点,实测:带正确 Key 查不存在的任务 → 404 {"error":"not_found"};
 * Key 不对 → 401。404 但体不是站点那个 JSON = 请求没到站点(多半是酒馆没开 enableCorsProxy)。
 */
export async function testLatentApiConnection(
  conn: Pick<LatentApiSettings, 'url' | 'key'>,
  signal?: AbortSignal,
): Promise<{ message: string }> {
  if (!conn.url.trim()) throw new LatentApiError('请先填写地址');
  if (!conn.key.trim()) throw new LatentApiError('请先填写 API Key');
  const probe = '00000000-0000-0000-0000-000000000000';
  const resp = await send(proxied(conn, `/api/generate/${probe}`), { headers: headers(conn), signal }, '测试连接');
  if (resp.status === 401) throw new LatentApiError('API Key 错误或无效', 401);
  const detail = await readError(resp);
  if (resp.status === 404 && detail === 'not_found') return { message: '连接正常,Key 有效' };
  if (resp.status === 404 || resp.status === 403) {
    throw new LatentApiError(
      `请求没有到达 Latent (${resp.status})。请在酒馆 config.yaml 里设 enableCorsProxy: true 并重启酒馆`,
      resp.status,
    );
  }
  if (resp.ok) return { message: '连接正常' };
  throw new LatentApiError(`测试连接失败 (${resp.status})${detail ? `:${detail}` : ''}`, resp.status);
}
