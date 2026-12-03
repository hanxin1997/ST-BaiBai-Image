import { requestFloorTags, requestFocusedFloorTags, requestWorldbookImage } from '@/autoTag/runner';
import { hasWorldbookImage } from '@/autoTag/worldbookImage';
import { ensureChatObserver, onChatMutation } from '@/floor/chatObserver';
import { openSegmentPicker } from '@/floor/segmentPicker';
import { isCurrentChatExcluded, settings } from '@/state/settings';
import { getContext, isAiStoryMessage } from '@/st/context';
import { hasImageTagTrace } from '@/st/imageTagRegex';

/**
 * 楼层「生成生图 tag」按钮注入。
 *
 * 每个剧情楼的 .extraMesButtons(ST 扩展按钮区,"⋯" 展开)追加三颗按钮:
 * - 调色板(bbi-tag-action):点开选段弹窗(floor/segmentPicker.ts)。选了段落只为选中段落
 *   写 tag(相邻段落一张),本楼旧 tag 与图片保留;不选段落则整楼 AI 自选。
 * - 刷新(bbi-tag-retry):**卡断/失败时的救命按钮**——不弹窗,直接对当前楼层重新请求一次
 *   tag。本楼已有 tag(含残缺标签)时先清掉重写,旧图留在卡片历史里。
 * - 书本(bbi-tag-worldbook):不请求副 API,直接读正文里的 `image###…###` 生图词出图。
 *   只在正文确实有生图词时出现;与「tag 失败自动兜底」共用同一条 runner 入口。
 *
 * 给谁不给谁**只由 st/context.ts 的 isAiStoryMessage 说话**,与自动流程、与 runner
 * 的兜底闸门是同一个谓词:AI 楼给、用户楼与 ST 真系统楼不给,而被 /hide 隐藏的普通楼
 * 照给——它仍是剧情楼,runner 也放行。
 *
 * 按钮是纯 DOM(fa 图标与 ST 原生扩展按钮同款观感),不进 Vue 树。
 * ST 重渲染会重建楼层 DOM,共用的 #chat 观察器(floor/chatObserver.ts)负责幂等对账
 * (该有的补、该撤的撤)。
 */

type ButtonKind = 'tag' | 'retry' | 'worldbook';

interface ButtonSpec {
  className: string;
  iconClass: string;
  title: string;
}

const BUTTON_SPECS: Record<ButtonKind, ButtonSpec> = {
  tag: {
    className: 'bbi-tag-action',
    iconClass: 'fa-palette',
    title: '生成生图 tag（可选段落；不选则整楼由 AI 自选）',
  },
  retry: {
    className: 'bbi-tag-retry',
    iconClass: 'fa-rotate',
    title: '重新请求生图 tag（卡断/失败时用；本楼已有 tag 时先清掉重写）',
  },
  worldbook: {
    className: 'bbi-tag-worldbook',
    iconClass: 'fa-book-open',
    title: '按世界书格式直接出图（正文里的 image###…###）',
  },
};

const ALL_KINDS: ButtonKind[] = ['tag', 'retry', 'worldbook'];

let bound = false;

function setRunning(button: HTMLElement, running: boolean, iconClass: string): void {
  button.dataset.running = running ? '1' : '';
  button.classList.toggle(iconClass, !running);
  button.classList.toggle('fa-spinner', running);
  button.classList.toggle('fa-spin', running);
}

async function onActivate(button: HTMLElement, kind: ButtonKind): Promise<void> {
  if (button.dataset.running === '1') return;
  const floor = Number(button.closest('.mes')?.getAttribute('mesid'));
  const context = getContext();
  const message = Number.isInteger(floor) ? context?.chat?.[floor] : undefined;
  // 点了必须有下文:静默 return 在用户那里就是「按钮点了没反应」,连日志都没有
  if (!context || !message) {
    console.warn('[柏宝绘] 楼层按钮找不到对应消息', { mesid: button.closest('.mes')?.getAttribute('mesid') });
    toastr.warning('找不到这一楼的消息，请刷新页面后重试', '柏宝绘');
    return;
  }
  if (!settings.enabled) {
    toastr.warning('柏宝绘已停用，请先在插件设置里开启', '柏宝绘');
    return;
  }

  // 调色板要等用户在弹窗里选完才进入运行态;另外两颗点了就转圈
  if (kind === 'tag') {
    const choice = await openSegmentPicker(floor);
    if (!choice) return;
    setRunning(button, true, BUTTON_SPECS.tag.iconClass);
    try {
      if (choice.kind === 'focus') await requestFocusedFloorTags(floor, choice.selection);
      else await requestFloorTags(floor, { replace: choice.replace, note: choice.note });
    } finally {
      // 运行期间 ST 可能已重渲染移除本按钮;对脱离 DOM 的元素改 class 是安全无操作
      setRunning(button, false, BUTTON_SPECS.tag.iconClass);
    }
    return;
  }

  setRunning(button, true, BUTTON_SPECS[kind].iconClass);
  try {
    if (kind === 'retry') {
      await requestFloorTags(floor, { replace: hasImageTagTrace(message.mes ?? '') });
    } else {
      await requestWorldbookImage(floor);
    }
  } finally {
    setRunning(button, false, BUTTON_SPECS[kind].iconClass);
  }
}

function createButton(kind: ButtonKind): HTMLDivElement {
  const spec = BUTTON_SPECS[kind];
  const button = document.createElement('div');
  // mes_button 与 .extraMesButtons 里的 ST 原生扩展按钮同类(menu_button 是通用菜单按钮,样式不同)
  button.className = `mes_button fa-solid ${spec.iconClass} ${spec.className}`;
  button.title = spec.title;
  button.setAttribute('role', 'button');
  button.setAttribute('tabindex', '0');

  const activate = () => void onActivate(button, kind);
  button.addEventListener('click', activate);
  button.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activate();
    }
  });
  return button;
}

/**
 * 按钮与「谁该有按钮」对账(幂等、双向):该有的补,该撤的撤。
 *
 * 双向是必需的——只补不撤时,判据变了(排除名单里加了这个角色、/role 把楼改成系统楼)
 * 也只有等整段重渲染才生效,期间留着的按钮点了只会撞上 runner 的兜底闸门。
 * 正在跑的那颗不撤:它的 spinner 与 running 标记要留到本次请求收尾。
 */
function syncButtons(): void {
  const chat = getContext()?.chat;
  // 上下文还没就绪:什么都别做——此时「谁该有」无从判断,照着空 chat 对账会把按钮全撤掉
  if (!chat) return;
  // 排除角色:该聊天整条自动 tag 链路停用(与柏宝书同名单),手动按钮一并撤掉
  const excluded = isCurrentChatExcluded();
  for (const mesEl of document.querySelectorAll<HTMLElement>('#chat .mes')) {
    const extra = mesEl.querySelector('.extraMesButtons');
    if (!extra) continue;
    const floor = Number(mesEl.getAttribute('mesid'));
    // 判据吃 chat 里的消息对象,不吃 DOM 的 is_system 属性(见文件头注释)。
    // 顺带的好处:/hide 只翻属性、不动 DOM 树,本来就触发不了 observer,现在也无需触发。
    const story = !excluded && Number.isInteger(floor) && isAiStoryMessage(chat[floor]);
    // 书本按钮只在正文确实有世界书生图词时出现,否则点了只会弹一句「没有生图词」
    const hasWorldbook = story && hasWorldbookImage(chat[floor].mes ?? '');
    const wanted: Record<ButtonKind, boolean> = {
      tag: story,
      retry: story,
      worldbook: hasWorldbook,
    };
    for (const kind of ALL_KINDS) {
      const spec = BUTTON_SPECS[kind];
      const existing = extra.querySelector<HTMLElement>(`.${spec.className}`);
      if (wanted[kind] && !existing) extra.appendChild(createButton(kind));
      else if (!wanted[kind] && existing && existing.dataset.running !== '1') existing.remove();
    }
  }
}

/** 绑定楼层按钮注入(幂等)。#chat 在 ST 静态模板里,绑定时不存在则说明环境异常,直接放弃。 */
export function bindTagActionButtons(): boolean {
  if (bound) return true;
  // 观察器与卡片自愈共用一个(floor/chatObserver.ts):同一棵树别观察两遍,
  // 开销在浏览器收集 MutationRecord 那一侧,不在回调侧。
  if (!ensureChatObserver()) return false;
  bound = true;
  onChatMutation(syncButtons);
  syncButtons();
  return true;
}
