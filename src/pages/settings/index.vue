<script setup lang="ts">
import BbiSelect from '@/components/BbiSelect.vue';
import BbiTextarea from '@/components/BbiTextarea.vue';
import Collapsible from '@/components/Collapsible.vue';
import ConfirmDialog from '@/components/ConfirmDialog.vue';
import { deleteCharLibraryWorldbook } from '@/autoTag/charLibraryWorldbook';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { fetchModels, testChannel } from '@/api/client';
import { listStPresetNames } from '@/api/presetClient';
import { resolveTagGenSelection } from '@/autoTag/presetMode';
import {
  parsePresetFile,
  readCurrentChatPreset,
  type StPresetEntry,
  type StPresetSnapshot,
} from '@/autoTag/stPreset';
import { parseWorldbookImport } from '@/autoTag/worldbookChain';
import {
  ASSIGN_MAIN_API,
  DEFAULT_COMFY_SPEC,
  DEFAULT_COMFY_THINKING,
  DEFAULT_IMGROUTER_SPEC,
  DEFAULT_IMGROUTER_THINKING,
  DEFAULT_JAILBREAK_PRESET_ENTRIES,
  DEFAULT_JAILBREAK_PROMPT,
  DEFAULT_NAI_V5_SPEC,
  DEFAULT_NAI_V5_THINKING,
  DEFAULT_LATENT_API_SPEC,
  DEFAULT_LATENT_API_THINKING,
  IMAGE_DISPLAY_SIZES,
  IMPORTED_PRESET_MAX,
  SELECTABLE_BACKENDS,
  WORLDBOOK_CHAIN_MAX_BOOKS,
  WORLDBOOK_CHAIN_MAX_IMAGES,
  WORLDBOOK_CHAIN_TAG_LIMIT_MAX,
  WORLDBOOK_CHAIN_TAG_LIMIT_MIN,
  WORLDBOOK_FORMATS,
  getTagGenChannel,
  newChannel,
  sanitizeTagName,
  settings,
  type ApiChannel,
  type AutoTagPrompts,
  type BackendId,
  type ImageDisplaySize,
  type ImportedPreset,
  type TagGenMode,
  type WorldbookChainBook,
  type WorldbookFormat,
} from '@/state/settings';
import { getContext } from '@/st/context';
import {
  ORB_SHAPES,
  THEMES,
  ui,
  type NavPosition,
  type OrbShape,
  type ThemeName,
} from '@/state/ui';
import { checkForUpdate, performUpdate, updateState } from '@/update';
import { computed, nextTick, onMounted, ref } from 'vue';

const NAV_OPTIONS: { value: NavPosition; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'top', label: '顶部' },
  { value: 'bottom', label: '底部' },
];

// 出图后端可选项:与渠道页页签、存量迁移守卫共用 settings.ts 的同一份名单(已藏掉未开放的 webui)
const BACKEND_OPTIONS = SELECTABLE_BACKENDS;

/**
 * 思考强度候选:各家取值的并集,**不是**某一家的官方列表。
 * auto 是显式选项(值为空串 = 不发送该参数),不是「留空」——
 * 用 BbiSelect 而非可输入的 BbiCombo:移动端点输入框会弹出输入法,很打扰。
 * 取值不做校验,原样发给端点(见 ApiChannel.reasoningEffort)。
 */
const REASONING_EFFORT_OPTIONS = [
  { value: '', label: 'auto' },
  { value: 'minimal', label: 'minimal' },
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
  { value: 'xhigh', label: 'xhigh' },
  { value: 'max', label: 'max' },
];

/* —— 自绘下拉(BbiSelect)的 v-model 适配:组件按 string 收发,这里收窄回具体联合类型 —— */
const themeSel = computed<string>({
  get: () => ui.theme,
  set: v => (ui.theme = v as ThemeName),
});
const navSel = computed<string>({
  get: () => ui.navPosition,
  set: v => (ui.navPosition = v as NavPosition),
});
// 楼层卡片主题不再提供设置项:卡片无边框化后恒跟随 ST 主题。
// settings.ui.cardTheme 字段与 hydrate 读取保留(旧用户已改的值继续生效,无害)。
const orbShapeSel = computed<string>({
  get: () => ui.orbShape,
  set: v => (ui.orbShape = v as OrbShape),
});
const backendSel = computed<string>({
  get: () => settings.defaultBackend,
  set: v => (settings.defaultBackend = v as BackendId),
});
const imageDisplaySel = computed<string>({
  get: () => settings.ui.imageDisplaySize,
  set: v => (settings.ui.imageDisplaySize = v as ImageDisplaySize),
});
const IMAGE_DISPLAY_OPTIONS = IMAGE_DISPLAY_SIZES.map(o => ({ value: o.value, label: o.label }));
const worldbookFormatSel = computed<string>({
  get: () => settings.autoTag.worldbookFormat,
  set: v => (settings.autoTag.worldbookFormat = v as WorldbookFormat),
});

async function onDeleteCharLibraryWorldbook(): Promise<void> {
  const name = settings.autoTag.charLibraryWorldbookName;
  if (!window.confirm(`删除世界书「${name}」？此操作不可恢复。`)) return;
  try {
    await deleteCharLibraryWorldbook();
    toastr.success('专用世界书已删除', '柏宝绘');
  } catch (error) {
    toastr.error(error instanceof Error ? error.message : String(error), '删除失败');
  }
}

/* —— 世界书链:书库只存组装请求需要的字段;导入后按书名替换,支持更新同一本 —— */
const worldbookChainBookSel = computed<string>({
  get: () => settings.worldbookChain.activeBookId || settings.worldbookChain.books[0]?.id || '',
  set: v => (settings.worldbookChain.activeBookId = v),
});
const worldbookChainBookOptions = computed(() =>
  settings.worldbookChain.books.map(book => ({ value: book.id, label: book.name })),
);
const activeWorldbookBook = computed<WorldbookChainBook | null>(
  () =>
    settings.worldbookChain.books.find(book => book.id === settings.worldbookChain.activeBookId) ??
    settings.worldbookChain.books[0] ??
    null,
);
const activeWorldbookEnabledCount = computed(
  () => activeWorldbookBook.value?.entries.filter(entry => entry.enabled).length ?? 0,
);
const worldbookChainInput = ref<HTMLInputElement | null>(null);
const confirmDeleteWorldbookOpen = ref(false);

function normalizeWorldbookChainNumbers() {
  settings.worldbookChain.maxImages = Math.min(
    WORLDBOOK_CHAIN_MAX_IMAGES,
    Math.max(1, Math.floor(Number(settings.worldbookChain.maxImages) || 1)),
  );
  settings.worldbookChain.tagLimitChars = Math.min(
    WORLDBOOK_CHAIN_TAG_LIMIT_MAX,
    Math.max(WORLDBOOK_CHAIN_TAG_LIMIT_MIN, Math.floor(Number(settings.worldbookChain.tagLimitChars) || 1)),
  );
}

function onImportWorldbookChain(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data: unknown = JSON.parse(String(reader.result ?? ''));
      const books = parseWorldbookImport(data, file.name.replace(/\.json$/i, ''));
      if (!books.length) {
        toastr.warning('没有从文件里读到可用的世界书条目', '柏宝绘');
        return;
      }
      let lastBookId = '';
      let addedBooks = 0;
      let addedEntries = 0;
      for (const book of books) {
        const existing = settings.worldbookChain.books.findIndex(item => item.name === book.name);
        if (existing >= 0) {
          settings.worldbookChain.books.splice(existing, 1, book);
        } else if (settings.worldbookChain.books.length >= WORLDBOOK_CHAIN_MAX_BOOKS) {
          toastr.warning(`最多保存 ${WORLDBOOK_CHAIN_MAX_BOOKS} 本世界书，请先删除不用的`, '柏宝绘');
          break;
        } else {
          settings.worldbookChain.books.push(book);
        }
        lastBookId = book.id;
        addedBooks += 1;
        addedEntries += book.entries.length;
      }
      if (lastBookId) settings.worldbookChain.activeBookId = lastBookId;
      toastr.success(`已导入 ${addedBooks} 本世界书，共 ${addedEntries} 条`, '柏宝绘');
    } catch (error) {
      console.error('[柏宝绘] 世界书导入失败', error);
      toastr.error(error instanceof Error ? error.message : '世界书文件格式无法识别', '柏宝绘');
    }
  };
  reader.onerror = () => toastr.error('读取文件失败', '柏宝绘');
  reader.readAsText(file);
}

function confirmDeleteWorldbook() {
  const book = activeWorldbookBook.value;
  if (!book) return;
  const index = settings.worldbookChain.books.findIndex(item => item.id === book.id);
  if (index >= 0) settings.worldbookChain.books.splice(index, 1);
  settings.worldbookChain.activeBookId = settings.worldbookChain.books[0]?.id ?? '';
  confirmDeleteWorldbookOpen.value = false;
}

/* —— 预设模式(实验):总开关默认关,关着时完全走现有独立组装链路 —— */
const TAG_GEN_MODE_OPTIONS = [
  { value: 'independent', label: '独立组装提示词' },
  { value: 'current-preset', label: '使用 ST 当前预设' },
  { value: 'named-preset', label: '使用指定预设' },
];
const stPresetNames = ref<string[]>([]);
function refreshStPresetNames(): void {
  stPresetNames.value = listStPresetNames();
  const selection = resolveTagGenSelection();
  if (selection.removedPreset) {
    toastr.warning(`指定预设「${selection.removedPreset}」已不存在，已切换为独立组装模式`, '柏宝绘');
  }
}
function stPresetOptions(saved: string) {
  const options = [
    { value: '', label: stPresetNames.value.length ? '请选择 ST 预设' : '未读取到 ST 预设' },
    ...stPresetNames.value.map(name => ({ value: name, label: name })),
  ];
  // 列表暂时读不到时仍显示已保存值;确认被删除时 resolveTagGenSelection 已回退并清空它。
  if (saved && !stPresetNames.value.includes(saved)) options.push({ value: saved, label: saved });
  return options;
}
const tagGenModeSel = computed<string>({
  get: () => settings.apiPresets.mainApi.mode,
  set: v => {
    const next = v as TagGenMode;
    settings.apiPresets.mainApi.mode = next;
    if (next !== 'named-preset') settings.apiPresets.mainApi.presetName = '';
    if (next === 'named-preset') refreshStPresetNames();
  },
});
const tagGenPresetSel = computed<string>({
  get: () => settings.apiPresets.mainApi.presetName,
  set: v => (settings.apiPresets.mainApi.presetName = v),
});
const TAG_GEN_PRESET_OPTIONS = computed(() => stPresetOptions(settings.apiPresets.mainApi.presetName));

/* —— 渠道:列表只读展示,编辑/新建都在弹窗里进行,避免一长列表平铺误触。
   渠道列表与柏宝书共享(见 state/settings.ts 的共享存储),任一端改动自动同步。 —— */
// editingId:正在编辑的「已有渠道」id;新建时为 null。仅用于「完成」时定位写回目标。
const editingId = ref<string | null>(null);
// 编辑用「草稿副本」:v-model 全改在草稿上,只有点「完成」才写回 settings(避免每敲一字就触发存盘)。
// 弹窗开关也以它为准:草稿存在 = 弹窗打开。
const editingChannel = ref<ApiChannel | null>(null);
// 预设模式配置随独立共享存储(baibai_api_preset_settings)跨柏宝插件同步;这里只在「完成」时写回。
const editingTagGenMode = ref<TagGenMode>('independent');
const editingTagGenPreset = ref('');
const editingTagGenModeSel = computed<string>({
  get: () => editingTagGenMode.value,
  set: v => {
    const next = v as TagGenMode;
    editingTagGenMode.value = next;
    // 选中使用当前/指定预设时,把思考强度切到 auto(沿用所选预设的思考强度),
    // 避免副渠道原先填的 high 等档位意外覆盖预设本身配置;用户之后仍可按需手动改。
    if (next !== 'independent' && editingChannel.value) {
      editingChannel.value.reasoningEffort = '';
    }
    if (next === 'named-preset') refreshStPresetNames();
  },
});
const CHANNEL_TAG_GEN_PRESET_OPTIONS = computed(() => stPresetOptions(editingTagGenPreset.value));
// 深拷贝渠道(纯数据,JSON 即可),切断与 settings 真身的引用
function cloneChannel(ch: ApiChannel): ApiChannel {
  return JSON.parse(JSON.stringify(ch)) as ApiChannel;
}
// 密钥默认隐藏;每次打开/关闭弹窗都复位,避免密钥意外保持明文
const showKey = ref(false);

function normalizeAutoTagNumbers(changed?: 'minImages' | 'maxImages' | Event) {
  settings.autoTag.contextMessages = Math.max(1, Math.floor(Number(settings.autoTag.contextMessages) || 1));
  let minImages = Math.max(0, Math.floor(Number(settings.autoTag.minImages) || 0));
  let maxImages = Math.max(1, Math.floor(Number(settings.autoTag.maxImages) || 1));
  // 用户抬高下限时顺带抬高上限;用户压低上限时顺带压低下限。
  // 这样正在编辑的那一格始终保留用户意图,不会出现 min > max 的瞬时脏配置。
  if (changed === 'minImages') maxImages = Math.max(maxImages, minImages);
  else minImages = Math.min(minImages, maxImages);
  settings.autoTag.minImages = minImages;
  settings.autoTag.maxImages = maxImages;
  settings.autoTag.retryCount = Math.min(5, Math.max(0, Math.floor(Number(settings.autoTag.retryCount) || 0)));
}

/* —— 自定义提示词(UI 照搬柏宝书):列表只读展示,编辑在弹窗里进行。
   空串 = 回落内置默认;是否已自定义按 trim 非空判定。 —— */
interface TagPromptMeta {
  key: keyof AutoTagPrompts;
  label: string;
  hint: string;
  builtin: string;
  macros: { token: string; desc: string }[];
}

// 规范与思维链按后端成对排列:两者必须配对使用(思维链槽位要填的字段,
// 得在同后端规范里有判据和词表),列在一起是为了改一个时能看见另一个。
// 不按当前后端过滤——过滤会让「现在用的是哪份」变成隐式状态,反而更难排查。
//
// ⚠ NAI 只列一对,存的是 naiV5Spec / naiV5Thinking(键名带 V5 是历史包袱,见 settings.ts)。
// 4.5 以下那套单串 tag 的 naiSpec / naiThinking 已随模型列表收窄一起下线,不再列出:
// 可选模型只剩 4.5/V5,那两份永远走不到,列出来只会让人以为还有第二种口径要维护。
//
// ⚠ 现在共四对:NAI / ComfyUI / ImgRouter / Latent 原生 API。
//
// 自然语言条件段(autoTag/prompt.ts 的 expandNlSections)对所有后端的规范与思维链都展开,
// 故这几份都挂上这组宏;内置的 NAI 与 Latent 原生 API 两对正是靠它一份文本兼顾开关两侧。
// Latent 原生 API 另支持强制 NSFW 条件段,只有它的两份提示词额外挂上那组宏。
const NL_SECTION_MACROS = [
  { token: '{{#nl}}', desc: '条件段开头：到 {{/nl}} 为止的内容只在开启「生成自然语言」时保留。' },
  { token: '{{^nl}}', desc: '条件段开头：到 {{/nl}} 为止的内容只在关闭「生成自然语言」时保留。' },
  { token: '{{/nl}}', desc: '条件段结尾，与 {{#nl}} 或 {{^nl}} 配对使用；不支持嵌套。' },
];

const LATENT_SECTION_MACROS = [
  ...NL_SECTION_MACROS,
  { token: '{{#forcedNsfw}}', desc: '条件段开头：到 {{/forcedNsfw}} 为止的内容只在当前 Latent 配置开启「强制 NSFW」时保留。' },
  { token: '{{^forcedNsfw}}', desc: '条件段开头：到 {{/forcedNsfw}} 为止的内容只在当前 Latent 配置关闭「强制 NSFW」时保留。' },
  { token: '{{/forcedNsfw}}', desc: '条件段结尾，与 {{#forcedNsfw}} 或 {{^forcedNsfw}} 配对使用；不支持嵌套。' },
];

const TAG_PROMPT_METAS: TagPromptMeta[] = [
  {
    key: 'jailbreak',
    label: '破限词',
    hint: '作为置顶 system 附加在自动 tag 请求里，降低副 API 拒答率。可选自定义文本，或实时跟随酒馆当前聊天补全预设并勾选其中的提示词条目。自定义留空则用内置默认（与柏宝书同款文本）。全后端通用。',
    builtin: DEFAULT_JAILBREAK_PROMPT,
    macros: [],
  },
  {
    key: 'naiV5Spec',
    label: 'NAI \u89c4\u8303',
    hint: '默认后端为 NAI 时拼进自动 tag 请求，定义 Base Prompt、原生 Character Prompts 与英文自然语言（nl 一律写英文）。内置默认照 绘境物语 的分镜体系重写：分级前置、景别净空、可见结构锁死、衣着与饰品冻结、状态继承、施受三要素与主被动防反转、内部透视靶向、人体家具承重、防崩坏。4.5 与 V5 共用这一份：char_captions 本就是 v4 时代的协议，两代写法口径相同。留空用内置默认。',
    builtin: DEFAULT_NAI_V5_SPEC,
    macros: NL_SECTION_MACROS,
  },
  {
    key: 'naiV5Thinking',
    label: 'NAI 思维链',
    hint: '默认后端为 NAI 时使用的输出前思考清单，作为 system 压在任务消息之后（解析时会自动剥掉思考块）。槽位块是「Base 块 + 每角色一块」，对应 characters[] 协议，与 ComfyUI 那份的单串形态不通用。与「NAI 规范」配套，同样按 {{#nl}}…{{/nl}} / {{^nl}}…{{/nl}} 条件段取舍。留空用内置默认。',
    builtin: DEFAULT_NAI_V5_THINKING,
    macros: NL_SECTION_MACROS,
  },
  {
    key: 'comfySpec',
    label: 'ComfyUI 规范',
    hint: '默认后端为 ComfyUI 时拼进自动 tag 请求，约束 tag / nl 的书写规范。也可用 {{#nl}}…{{/nl}} / {{^nl}}…{{/nl}} 条件段，按当前工作流的「生成自然语言」开关取舍。留空用内置默认。',
    builtin: DEFAULT_COMFY_SPEC,
    macros: [
      {
        token: '{{nl}}',
        desc: '自然语言规范；ComfyUI 面板开启「生成自然语言」时展开，关闭时置空。不写此宏时，开启开关会自动追加到末尾。',
      },
      ...NL_SECTION_MACROS,
    ],
  },
  {
    key: 'comfyThinking',
    label: 'ComfyUI 思维链',
    hint: '默认后端为 ComfyUI 时使用的输出前思考清单，作为 system 压在任务消息之后（解析时会自动剥掉思考块）。与「ComfyUI 规范」配套，同样支持 {{#nl}}…{{/nl}} / {{^nl}}…{{/nl}} 条件段。留空用内置默认。',
    builtin: DEFAULT_COMFY_THINKING,
    macros: NL_SECTION_MACROS,
  },
  {
    key: 'imgRouterSpec',
    label: 'ImgRouter 规范',
    hint: '默认后端为 ImgRouter 时拼进自动 tag 请求，约束 tag / nl 的书写规范。内置默认照 太空猫猫 的十项定语（性别人数 / 交互位置 / 眼神神态 / 外貌 / 服装状态 / 姿势 / 动作 / 面部 / 光影 / 背景世界观）重写，并写明本协议没有负面输入、种子与权重语法。可用 {{nl}} 宏或 {{#nl}}…{{/nl}} 条件段。留空用内置默认。',
    builtin: DEFAULT_IMGROUTER_SPEC,
    macros: [
      {
        token: '{{nl}}',
        desc: '自然语言规范；ImgRouter 面板开启「生成自然语言」时展开，关闭时置空。不写此宏时，开启开关会自动追加到末尾。',
      },
      ...NL_SECTION_MACROS,
    ],
  },
  {
    key: 'imgRouterThinking',
    label: 'ImgRouter 思维链',
    hint: '默认后端为 ImgRouter 时使用的输出前思考清单，作为 system 压在任务消息之后（解析时会自动剥掉思考块）。内置默认照 太空猫猫 的 <imgthink> 十项重排，再补上本插件需要的建档、服装时间线与选段判断。与「ImgRouter 规范」配套，同样支持条件段。留空用内置默认。',
    builtin: DEFAULT_IMGROUTER_THINKING,
    macros: NL_SECTION_MACROS,
  },
  {
    key: 'latentApiSpec',
    label: 'Latent 原生 API 规范',
    hint: '默认后端为 Latent 原生 API 时拼进自动 tag 请求，按 MOSS-Image 口径约束书写：内置默认照「角色变量世界书 MOSS 版 v3」重写，画面主体写完整中文自然语言，英文 Danbooru 标签作锚点；包含可开关的强制 NSFW、画风由渠道前缀注入、光影因果、材质、镜头裁剪、复杂体位顺序与表情克制规则。MOSS 不认权重、负面词与画师标签。{{#nl}}…{{/nl}} / {{^nl}}…{{/nl}} 按该渠道「生成自然语言」开关取舍；{{#forcedNsfw}}…{{/forcedNsfw}} / {{^forcedNsfw}}…{{/forcedNsfw}} 按当前配置的「强制 NSFW」开关取舍。这里是全局默认；渠道页的每套配置里可以单独覆盖（留空则回落到这一份），自定义文本照原样发送并由其中的条件段决定开关效果。',
    builtin: DEFAULT_LATENT_API_SPEC,
    macros: LATENT_SECTION_MACROS,
  },
  {
    key: 'latentApiThinking',
    label: 'Latent 原生 API 思维链',
    hint: '默认后端为 Latent 原生 API 时使用的输出前思考清单：先做事实/角色/服装时间线/出图基调/选拍判断，再逐张写画面与角色槽位，最后只核对不重写。与「Latent 原生 API 规范」配套，支持自然语言条件段与强制 NSFW 条件段。这里是全局默认；渠道页的每套配置里可以单独覆盖（留空则回落到这一份）。',
    builtin: DEFAULT_LATENT_API_THINKING,
    macros: LATENT_SECTION_MACROS,
  },
];

// 正在编辑的提示词;draft 是草稿,点「完成」才写回 settings(取消则丢弃)。
const editingTagPrompt = ref<TagPromptMeta | null>(null);
const tagPromptDraft = ref('');
const tagPromptArea = ref<InstanceType<typeof BbiTextarea> | null>(null);

/* —— 破限词来源草稿:只在编辑「破限词」时使用,与文本草稿一起在「完成」时落盘 —— */
const jailbreakModeDraft = ref<'custom' | 'stPreset'>('custom');
/** 预设来源:跟随酒馆当前预设,还是用导入的快照。 */
const jailbreakPresetSourceDraft = ref<'current' | 'imported'>('current');
/** 选中导入快照的 id(仅 imported 模式有意义)。 */
const jailbreakPresetIdDraft = ref('');
const jailbreakEntriesDraft = ref<string[]>([]);
/** 打开弹窗时的酒馆预设快照;null = 读不到(旧版酒馆/非浏览器环境)。 */
const jailbreakPreset = ref<StPresetSnapshot | null>(null);
/** 列表默认只显示可拼接/已勾选;勾上才铺全部(预设动辄上百条,全铺没法用)。 */
const showAllJailbreakEntries = ref(false);
const jailbreakPresetInput = ref<HTMLInputElement | null>(null);
const confirmDeletePresetOpen = ref(false);

/** 导入快照下拉项。 */
const importedPresetOptions = computed(() =>
  (settings.autoTag.importedPresets ?? []).map(preset => ({ value: preset.id, label: preset.name })),
);
const jailbreakImportedPreset = computed<ImportedPreset | null>(
  () =>
    (settings.autoTag.importedPresets ?? []).find(preset => preset.id === jailbreakPresetIdDraft.value) ??
    null,
);
/** 当前草稿指向的条目表:导入快照 或 酒馆实时预设。 */
const jailbreakEntries = computed<StPresetEntry[]>(() =>
  jailbreakPresetSourceDraft.value === 'imported'
    ? (jailbreakImportedPreset.value?.entries ?? [])
    : (jailbreakPreset.value?.entries ?? []),
);
/** 可拼接 = 有正文且不是占位项。占位项/空条目勾了也发不出东西。 */
function isSelectableEntry(entry: StPresetEntry): boolean {
  return !!entry.content.trim() && !entry.marker;
}
/** 酒馆会真正发送的条目:在顺序表里且启用。默认列表只铺这一批,否则上百条糊屏。 */
function isActiveEntry(entry: StPresetEntry): boolean {
  return isSelectableEntry(entry) && entry.inOrder && entry.enabled;
}
const jailbreakUsableCount = computed(
  () => jailbreakEntries.value.filter(entry => isActiveEntry(entry)).length,
);
const jailbreakVisibleEntries = computed(() =>
  showAllJailbreakEntries.value
    ? jailbreakEntries.value
    : jailbreakEntries.value.filter(
        entry => isActiveEntry(entry) || jailbreakEntriesDraft.value.includes(entry.identifier),
      ),
);
/** 已选合计字符数:143 KB 的噪声锚点这类条目要能一眼看出来。 */
const jailbreakSelectedChars = computed(() =>
  jailbreakEntries.value
    .filter(entry => jailbreakEntriesDraft.value.includes(entry.identifier))
    .reduce((sum, entry) => sum + entry.content.length, 0),
);
const jailbreakSourceLabel = computed(() =>
  jailbreakPresetSourceDraft.value === 'imported'
    ? jailbreakImportedPreset.value?.name || '未选择导入的预设'
    : jailbreakPreset.value?.presetName || '未命名预设',
);

// 该条是否已自定义(非空即视为已覆盖内置)
function isTagPromptCustom(key: keyof AutoTagPrompts): boolean {
  return settings.autoTag.prompts[key].trim().length > 0;
}

/** 列表状态药丸:破限词处于跟随预设时单独标出,其余仍按「已自定义/默认」。 */
function tagPromptState(key: keyof AutoTagPrompts): { label: string; custom: boolean } {
  if (key === 'jailbreak' && settings.autoTag.jailbreakSource?.mode === 'stPreset') {
    return { label: '跟随预设', custom: true };
  }
  const custom = isTagPromptCustom(key);
  return { label: custom ? '已自定义' : '默认', custom };
}

/** 已勾选但当前来源里不存在的 identifier:请求时会被跳过,UI 明确列出。 */
const missingJailbreakEntries = computed(() => {
  // 读不到实时预设时不能把「全部勾选」都报成缺失——那只是没读到,不是选错了
  if (jailbreakPresetSourceDraft.value === 'current' && !jailbreakPreset.value) return [];
  const present = new Set(jailbreakEntries.value.map(entry => entry.identifier));
  return jailbreakEntriesDraft.value.filter(identifier => !present.has(identifier));
});

/** 勾选项里真正能拼出文本的条数:为 0 说明选错了预设,请求会回退到回退文本。 */
const jailbreakSelectedAvailable = computed(() => {
  const usable = new Set(
    jailbreakEntries.value.filter(entry => isSelectableEntry(entry)).map(entry => entry.identifier),
  );
  return jailbreakEntriesDraft.value.filter(identifier => usable.has(identifier)).length;
});

function refreshJailbreakPreset() {
  jailbreakPreset.value = readCurrentChatPreset();
}

/**
 * 换预设后,若已勾选项在新预设里一条都对不上,自动改勾「越狱 + NSFW」。
 * 不这么做的话,切换来源会静默回退到回退文本——用户以为在用预设,其实没生效。
 * 只要还有一条对得上就不动,尊重用户原来的勾选。
 */
function ensureJailbreakSelection() {
  const usable = new Set(
    jailbreakEntries.value.filter(entry => isSelectableEntry(entry)).map(entry => entry.identifier),
  );
  if (!usable.size) return;
  if (jailbreakEntriesDraft.value.some(identifier => usable.has(identifier))) return;
  jailbreakEntriesDraft.value = DEFAULT_JAILBREAK_PRESET_ENTRIES.filter(identifier =>
    usable.has(identifier),
  );
}

/** 导入快照下拉:换一份就顺带修勾选(见 ensureJailbreakSelection)。 */
const jailbreakPresetIdSel = computed<string>({
  get: () => jailbreakPresetIdDraft.value,
  set: value => {
    jailbreakPresetIdDraft.value = value;
    ensureJailbreakSelection();
  },
});

function loadJailbreakDraft() {
  const source = settings.autoTag.jailbreakSource;
  jailbreakModeDraft.value = source?.mode === 'stPreset' ? 'stPreset' : 'custom';
  jailbreakPresetSourceDraft.value = source?.presetSource === 'imported' ? 'imported' : 'current';
  jailbreakPresetIdDraft.value = source?.presetId ?? '';
  jailbreakEntriesDraft.value = [
    ...(source?.presetEntries ?? DEFAULT_JAILBREAK_PRESET_ENTRIES),
  ];
  showAllJailbreakEntries.value = false;
  refreshJailbreakPreset();
  // 选中项悬空(删过/换过设备)→ 落到第一份;一份都没有 → 回到跟随当前
  if (jailbreakPresetSourceDraft.value === 'imported' && !jailbreakImportedPreset.value) {
    jailbreakPresetIdDraft.value = settings.autoTag.importedPresets?.[0]?.id ?? '';
    if (!jailbreakPresetIdDraft.value) jailbreakPresetSourceDraft.value = 'current';
  }
}

/** 导入预设文件:同名覆盖(便于更新),不同名追加。只取文本,不保留采样参数。 */
function onImportPresetFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data: unknown = JSON.parse(String(reader.result ?? ''));
      const parsed = parsePresetFile(data, file.name);
      const list = settings.autoTag.importedPresets ?? (settings.autoTag.importedPresets = []);
      const existingIndex = list.findIndex(preset => preset.name === parsed.name);
      if (existingIndex < 0 && list.length >= IMPORTED_PRESET_MAX) {
        toastr.warning(`最多保存 ${IMPORTED_PRESET_MAX} 份预设，请先删除不用的`, '柏宝绘');
        return;
      }
      const preset: ImportedPreset = {
        id: existingIndex >= 0 ? list[existingIndex].id : `imp_${Date.now()}`,
        name: parsed.name,
        sourceFile: file.name,
        importedAt: Date.now(),
        entries: parsed.entries.map(entry => ({ ...entry })),
      };
      if (existingIndex >= 0) list.splice(existingIndex, 1, preset);
      else list.push(preset);
      // 导入即切到这份:用户点导入就是要用它,不用再手动切一次
      jailbreakPresetSourceDraft.value = 'imported';
      jailbreakPresetIdDraft.value = preset.id;
      ensureJailbreakSelection();
      const usable = preset.entries.filter(entry => isActiveEntry(entry)).length;
      toastr.success(
        `已导入「${preset.name}」：${preset.entries.length} 条，可用 ${usable} 条`,
        '柏宝绘',
      );
    } catch (error) {
      console.error('[柏宝绘] 预设导入失败', error);
      toastr.error(error instanceof Error ? error.message : '预设文件格式无法识别', '柏宝绘');
    }
  };
  reader.onerror = () => toastr.error('读取文件失败', '柏宝绘');
  reader.readAsText(file);
}

function askDeleteImportedPreset() {
  if (!jailbreakImportedPreset.value) return;
  confirmDeletePresetOpen.value = true;
}

/** 删除当前选中的导入预设:删完落到第一份,一份不剩就回到「跟随当前预设」。 */
function confirmDeleteImportedPreset() {
  const target = jailbreakImportedPreset.value;
  const list = settings.autoTag.importedPresets ?? [];
  if (target) {
    const index = list.findIndex(preset => preset.id === target.id);
    if (index >= 0) list.splice(index, 1);
  }
  confirmDeletePresetOpen.value = false;
  const next = list[0];
  if (next) {
    jailbreakPresetIdDraft.value = next.id;
    ensureJailbreakSelection();
  } else {
    jailbreakPresetSourceDraft.value = 'current';
    jailbreakPresetIdDraft.value = '';
  }
  toastr.success('已删除导入的预设', '柏宝绘');
}

function openTagPrompt(meta: TagPromptMeta) {
  editingTagPrompt.value = meta;
  // 已自定义→载入用户内容;未自定义→预填内置模板,方便直接在其上改
  tagPromptDraft.value = settings.autoTag.prompts[meta.key].trim() || meta.builtin;
  if (meta.key === 'jailbreak') loadJailbreakDraft();
}
function closeTagPrompt() {
  editingTagPrompt.value = null;
  tagPromptDraft.value = '';
}
function saveTagPrompt() {
  const meta = editingTagPrompt.value;
  if (!meta) return;
  // 草稿与内置完全一致→存空串(回落内置),避免把模板冗余存进设置、也便于显示「默认」
  const v = tagPromptDraft.value.trim();
  settings.autoTag.prompts[meta.key] = v === meta.builtin.trim() ? '' : tagPromptDraft.value;
  if (meta.key === 'jailbreak') {
    settings.autoTag.jailbreakSource = {
      mode: jailbreakModeDraft.value,
      presetEntries: [...jailbreakEntriesDraft.value],
      presetSource: jailbreakPresetSourceDraft.value,
      presetId: jailbreakPresetIdDraft.value,
    };
  }
  closeTagPrompt();
}
// 「恢复默认」:把草稿重置回内置模板(保存后即回落内置);破限词同时复位来源。
function resetTagPromptDraft() {
  const meta = editingTagPrompt.value;
  if (!meta) return;
  tagPromptDraft.value = meta.builtin;
  if (meta.key === 'jailbreak') {
    jailbreakModeDraft.value = 'custom';
    jailbreakEntriesDraft.value = [...DEFAULT_JAILBREAK_PRESET_ENTRIES];
    jailbreakPresetSourceDraft.value = 'current';
    jailbreakPresetIdDraft.value = '';
    showAllJailbreakEntries.value = false;
  }
}
// 点宏标签 → 插入到文本框光标处(无焦点则追加到末尾);光标定位由组件内部处理
function insertTagMacro(token: string) {
  tagPromptArea.value?.insertAtCursor(token);
}

// 排除参数:内部存 string[],编辑时用逗号分隔的单行文本承载,读/写两向转换。
const excludeParamsText = computed<string>({
  get: () => editingChannel.value?.excludeParams.join(', ') ?? '',
  set: v => {
    const ch = editingChannel.value;
    if (!ch) return;
    ch.excludeParams = v
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
  },
});

function addChannel() {
  showKey.value = false;
  editingId.value = null; // null = 新建,完成时 push
  editingChannel.value = newChannel(); // 草稿,尚未进 settings
  editingTagGenMode.value = 'independent';
  editingTagGenPreset.value = '';
}
function openChannel(id: string) {
  const src = settings.channels.find(c => c.id === id);
  if (!src) return;
  showKey.value = false;
  editingId.value = id;
  editingChannel.value = cloneChannel(src); // 编辑草稿副本,不动真身
  const prefs = settings.apiPresets.channels[id];
  editingTagGenMode.value = prefs?.mode ?? 'independent';
  editingTagGenPreset.value = prefs?.presetName ?? '';
}
/** 取消(× / 点遮罩):丢弃草稿,不写回 settings(无论新建还是编辑,改动都作废)。 */
function closeChannel() {
  showKey.value = false;
  editingId.value = null;
  editingChannel.value = null;
}
/** 完成:把草稿写回 settings —— 新建则 push,编辑则按 id 覆盖。此时才触发存盘。 */
function confirmChannel() {
  const draft = editingChannel.value;
  if (draft) {
    // 工具定义先校验:坏 JSON 会在发请求时被静默当「没有工具」,用户根本看不出问题
    if (draft.allowTools && draft.toolsJson.trim()) {
      try {
        const parsed: unknown = JSON.parse(draft.toolsJson);
        if (!Array.isArray(parsed)) throw new Error('顶层必须是数组');
      } catch (error) {
        toastr.error(
          `工具定义不是合法的 tools 数组：${error instanceof Error ? error.message : String(error)}`,
          '柏宝绘',
        );
        return;
      }
    }
    draft.timeoutSec =
      Number.isFinite(draft.timeoutSec) && draft.timeoutSec > 0
        ? Math.floor(draft.timeoutSec)
        : 180;
    const list = settings.channels;
    if (editingId.value) {
      const idx = list.findIndex(c => c.id === editingId.value);
      if (idx >= 0) list[idx] = draft;
      else list.push(draft); // 编辑期间原渠道被删等异常 → 兜底为新增
    } else {
      list.push(draft);
    }
    // 预设模式配置写回共享存储(独立键);独立模式不占位
    if (editingTagGenMode.value === 'independent') {
      delete settings.apiPresets.channels[draft.id];
    } else {
      settings.apiPresets.channels[draft.id] = {
        mode: editingTagGenMode.value,
        presetName: editingTagGenMode.value === 'named-preset' ? editingTagGenPreset.value : '',
      };
    }
  }
  showKey.value = false;
  editingId.value = null;
  editingChannel.value = null;
}
// 删除渠道前的二次确认:点删除先开确认弹窗,确认后才真正删。
const confirmDeleteOpen = ref(false);
function askRemoveChannel() {
  confirmDeleteOpen.value = true;
}
function confirmRemoveChannel() {
  confirmDeleteOpen.value = false;
  // 删除针对「已有渠道」(editingId);新建草稿尚未入库,等同直接丢弃草稿
  if (editingId.value) removeChannel(editingId.value);
  editingId.value = null;
  editingChannel.value = null;
}
function removeChannel(id: string) {
  const list = settings.channels;
  const idx = list.findIndex(c => c.id === id);
  if (idx >= 0) list.splice(idx, 1);
  // 清理指派:生成 tag 若指派了该渠道则清空(回落跟随主 API)
  if (settings.assignments.tagGen === id) settings.assignments.tagGen = '';
  // 备用指派同理。空串在这一格是「不启用备用」,正是删掉渠道后该有的状态
  if (settings.assignments.tagGenFallback === id) settings.assignments.tagGenFallback = '';
}

/**
 * 备用渠道与主渠道解析到同一个目标(含两边都是「跟随主 API」)。
 *
 * getTagGenChain() 会把这种配置去重剔除,UI 这行只是别让它变成沉默的无效配置。
 * 不过滤下拉选项:选项跳动比一行警告更难用。
 */
const fallbackSameAsPrimary = computed<boolean>(() => {
  const fallbackId = settings.assignments.tagGenFallback;
  if (!fallbackId) return false; // 空串 = 不启用备用,没什么可警告的
  if (fallbackId === ASSIGN_MAIN_API) return getTagGenChannel() === null;
  return getTagGenChannel()?.id === fallbackId;
});

const testing = ref<Record<string, string>>({});
async function doTest(ch: ApiChannel) {
  testing.value[ch.id] = '测试中…';
  const r = await testChannel(ch);
  testing.value[ch.id] = r.message;
}

// 各渠道拉取到的模型列表 + 拉取状态
const models = ref<Record<string, string[]>>({});
const loadingModels = ref<Record<string, boolean>>({});
async function pullModels(ch: ApiChannel) {
  loadingModels.value[ch.id] = true;
  testing.value[ch.id] = '';
  try {
    const list = await fetchModels(ch);
    models.value[ch.id] = list;
    if (list.length && !ch.model) ch.model = list[0];
    if (!list.length) testing.value[ch.id] = '未返回任何模型';
  } catch (e) {
    testing.value[ch.id] = e instanceof Error ? e.message : String(e);
  } finally {
    loadingModels.value[ch.id] = false;
  }
}

/* —— 排除角色:勾选的角色名(含重名卡)的聊天里,自动 tag 全流程停用。
   名单与柏宝书共享(见 state/settings.ts 的共享存储),任一端改动自动同步。
   按「名字」排除,同名卡是一批一起排除。列表很长时易卡,故:① 仅在弹窗打开时取/去重角色名;
   ② 带搜索框过滤;③ 用 v-show + 子串匹配,渲染量随搜索收敛。 —— */
const excludeOpen = ref(false);
const excludeSearch = ref('');

// 弹窗打开时一次性算出去重后的角色名(按名排序),关闭后不再持有,避免常驻大列表。
const charNames = computed<string[]>(() => {
  if (!excludeOpen.value) return [];
  const chars = getContext()?.characters ?? [];
  const seen = new Set<string>();
  for (const c of chars) {
    const n = c?.name?.trim();
    if (n) seen.add(n);
  }
  return [...seen].sort((a, b) => a.localeCompare(b, 'zh'));
});

// 过滤:空搜索显示全部;否则大小写不敏感子串匹配
const filteredCharNames = computed<string[]>(() => {
  const q = excludeSearch.value.trim().toLowerCase();
  if (!q) return charNames.value;
  return charNames.value.filter(n => n.toLowerCase().includes(q));
});

function openExclude() {
  excludeSearch.value = '';
  excludeOpen.value = true;
}
function closeExclude() {
  excludeOpen.value = false;
}
function isExcluded(name: string): boolean {
  return settings.excludes.excludedChars.includes(name);
}
function toggleExcluded(name: string) {
  const list = settings.excludes.excludedChars;
  const idx = list.indexOf(name);
  if (idx >= 0) list.splice(idx, 1);
  else list.push(name);
}

/* —— 排除世界书:tag 生成副 API 不带这些整本世界书的条目。复刻排除角色的搜索+勾选弹窗;
   世界书名从 ST 的 getWorldInfoNames()(全部已加载的世界书文件)取。 —— */
const excludeWorldOpen = ref(false);
const excludeWorldSearch = ref('');

// 旧版 ST(如 1.13.5)的 getContext() 没有 getWorldInfoNames,退而从主页面世界书
// 下拉框 #world_editor_select 读选项文本(value="" 是占位项,跳过)。
function readWorldNamesFromDom(): string[] {
  const opts = document.querySelectorAll<HTMLOptionElement>('#world_editor_select option');
  const out: string[] = [];
  for (const o of opts) {
    if (o.value !== '' && o.textContent) out.push(o.textContent);
  }
  return out;
}

// 弹窗打开时一次性取世界书名(去重去空、按名排序);关闭后不持有。
const worldNames = computed<string[]>(() => {
  if (!excludeWorldOpen.value) return [];
  const getNames = getContext()?.getWorldInfoNames;
  const names = getNames ? getNames() : readWorldNamesFromDom();
  const seen = new Set<string>();
  for (const n of names) {
    const t = n?.trim();
    if (t) seen.add(t);
  }
  return [...seen].sort((a, b) => a.localeCompare(b, 'zh'));
});

const filteredWorldNames = computed<string[]>(() => {
  const q = excludeWorldSearch.value.trim().toLowerCase();
  if (!q) return worldNames.value;
  return worldNames.value.filter(n => n.toLowerCase().includes(q));
});

function openExcludeWorld() {
  excludeWorldSearch.value = '';
  excludeWorldOpen.value = true;
}
function closeExcludeWorld() {
  excludeWorldOpen.value = false;
}
function isWorldExcluded(name: string): boolean {
  return settings.excludes.excludedWorldNames.includes(name);
}
function toggleWorldExcluded(name: string) {
  const list = settings.excludes.excludedWorldNames;
  const idx = list.indexOf(name);
  if (idx >= 0) list.splice(idx, 1);
  else list.push(name);
}

/* —— 排除世界书条目:按条目名(comment)过滤,复刻清洗标签的输入框+chips。
   规则当正则,普通名字即包含匹配;编译失败降级子串。 —— */
const wiPatternDraft = ref('');
function addWiPattern() {
  const pat = wiPatternDraft.value.trim();
  if (!pat) {
    wiPatternDraft.value = '';
    return;
  }
  if (!settings.excludes.excludedWorldInfoPatterns.includes(pat)) {
    settings.excludes.excludedWorldInfoPatterns.push(pat);
  }
  wiPatternDraft.value = '';
}
function removeWiPattern(pat: string) {
  const idx = settings.excludes.excludedWorldInfoPatterns.indexOf(pat);
  if (idx >= 0) settings.excludes.excludedWorldInfoPatterns.splice(idx, 1);
}

/* —— 自定义清洗标签:用户填标签名(如 snow),清洗正文时把 <snow>…</snow> 整块删掉。
   与柏宝书同名单共享(柏宝书配的清洗标签,绘里同样生效)。 —— */
const stripTagDraft = ref('');
function addStripTag() {
  const tag = sanitizeTagName(stripTagDraft.value);
  if (!tag) {
    stripTagDraft.value = '';
    return;
  }
  if (!settings.excludes.customStripTags.includes(tag)) settings.excludes.customStripTags.push(tag);
  stripTagDraft.value = '';
}
function removeStripTag(tag: string) {
  const idx = settings.excludes.customStripTags.indexOf(tag);
  if (idx >= 0) settings.excludes.customStripTags.splice(idx, 1);
}

/* —— 模型可搜索下拉(combobox):输入框既是当前值也是过滤词,聚焦弹出过滤列表 —— */
const modelMenuOpen = ref(false);
const modelQuery = ref(''); // 聚焦后用户输入的过滤词;失焦时清空
// 已拉取到的当前渠道模型列表
const modelList = computed<string[]>(() => {
  const id = editingChannel.value?.id;
  return id ? models.value[id] ?? [] : [];
});
// 过滤:有 query 按子串(大小写不敏感)过滤;为空则显示全部。性能上限 200 条,避免超长列表卡顿。
const filteredModels = computed<string[]>(() => {
  const q = modelQuery.value.trim().toLowerCase();
  const list = modelList.value;
  const out = q ? list.filter(m => m.toLowerCase().includes(q)) : list;
  return out.slice(0, 200);
});
function openModelMenu() {
  modelQuery.value = '';
  modelMenuOpen.value = true;
}
function pickModel(m: string) {
  if (editingChannel.value) editingChannel.value.model = m;
  modelMenuOpen.value = false;
  modelQuery.value = '';
}
// 失焦延迟关闭,让 option 的 mousedown/click 先生效
function closeModelMenuSoon() {
  setTimeout(() => {
    modelMenuOpen.value = false;
    modelQuery.value = '';
  }, 150);
}

const updateConfirmOpen = ref(false);
onMounted(() => void checkForUpdate(true));

function openUpdateConfirm() {
  if (updateState.available) updateConfirmOpen.value = true;
}

async function confirmUpdate() {
  updateConfirmOpen.value = false;
  const toastr = (globalThis as Record<string, any>).toastr;
  try {
    await performUpdate();
    toastr?.success?.('更新成功,正在刷新页面…', '柏宝绘');
  } catch (error) {
    toastr?.error?.(`更新失败:${error instanceof Error ? error.message : String(error)}`, '柏宝绘');
  }
}
</script>

<template>
  <section class="bbi-page">
    <!-- 标题行右端显示版本号;有更新时旁边出现更新按钮。 -->
    <div class="bbi-page-head">
      <h2 class="bbi-title bbi-title-sub">设置</h2>
      <div class="bbi-ver-row">
        <button
          class="bbi-ver"
          type="button"
          :disabled="updateState.checking"
          :title="updateState.checking ? '正在检查更新' : '点击检查更新'"
          @click="checkForUpdate(true)"
        >
          v{{ updateState.current || '—' }}
        </button>
        <button
          v-if="updateState.available"
          class="bbi-btn bbi-btn-primary bbi-btn-sm"
          type="button"
          :disabled="updateState.updating"
          :title="`更新到 v${updateState.latest}`"
          @click="openUpdateConfirm"
        >
          {{ updateState.updating ? '更新中…' : '更新' }}
        </button>
      </div>
    </div>
    <hr class="bbi-rule" />

    <!-- 总开关:整个插件的主控。全页唯一的大号滑动开关,与下方各项的小复选框拉开层级。 -->
    <div class="bbi-master" :class="{ 'is-off': !settings.enabled }">
      <span class="bbi-master-spine" aria-hidden="true"></span>
      <span class="bbi-master-title">柏宝绘 · 文生图</span>
      <button
        type="button"
        role="switch"
        class="bbi-toggle"
        :class="{ 'is-on': settings.enabled }"
        :aria-checked="settings.enabled"
        :title="settings.enabled ? '点击停用' : '点击启用'"
        @click="settings.enabled = !settings.enabled"
      >
        <span class="bbi-toggle-knob"></span>
      </button>
    </div>

    <div class="bbi-sections">
      <!-- 基本设置:主题 / 导航 / 入口 / 悬浮球等界面项,置于首位 -->
      <Collapsible title="基本设置" :open="false">
        <div class="bbi-select-row">
          <span class="bbi-field-label">主题</span>
          <BbiSelect v-model="themeSel" :options="THEMES" aria-label="主题" />
        </div>

        <div class="bbi-select-row">
          <span class="bbi-field-label">导航位置</span>
          <BbiSelect v-model="navSel" :options="NAV_OPTIONS" aria-label="导航位置" />
        </div>

        <div class="bbi-select-row">
          <span class="bbi-field-label">出图后端</span>
          <BbiSelect v-model="backendSel" :options="BACKEND_OPTIONS" aria-label="出图后端" />
        </div>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">新图保存为 JPG</span>
          <input v-model="settings.storage.saveAsJpeg" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">
          体积约为 PNG 的一到两成;代价是图片不再内嵌生成参数(提示词与种子仍留在聊天记录里)。
        </p>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">楼层图片默认折叠</span>
          <input v-model="settings.ui.autoCollapseImages" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">
          开启后图片默认收成一条细条,点击才展开,适合在外面玩时防窥。在卡片上手动展开/折叠过的以手动状态为准(刷新页面后重置)。
        </p>

        <div class="bbi-select-row">
          <span class="bbi-field-label">楼层图片显示大小</span>
          <BbiSelect v-model="imageDisplaySel" :options="IMAGE_DISPLAY_OPTIONS" aria-label="楼层图片显示大小" />
        </div>
        <p class="bbi-field-hint">
          只管图片在聊天里显示多大,主要针对电脑宽屏;不改出图分辨率与横竖,也不改图片文件本身。
          手机等窄屏本来就由宽度限住,基本不受影响。「铺满楼层宽度」即旧版效果。
        </p>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">楼层图片沉浸显示</span>
          <input v-model="settings.ui.immersiveImages" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">
          开启后图片上不显示菜单和翻页,点一下图片才出现,点别处收起;出现时再点图片看大图。
        </p>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">移动端点当前页导航关窗</span>
          <input v-model="ui.navTapClose" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">移动端再点一下当前所在页的导航按钮即可关闭整个窗口,省得去够右上角的 ×。怕误触可关。</p>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">在 ST 顶栏显示按钮</span>
          <input v-model="ui.showTopBar" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">在酒馆顶部导航栏加一个快速打开柏宝绘的按钮。左下角魔杖入口照旧保留。</p>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">显示屏幕悬浮球</span>
          <input v-model="ui.showOrb" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">在屏幕边缘挂一枚可拖动的悬浮球,点击即开柏宝绘。拖到中间可常驻悬浮,拖近左右边缘则吸附贴边。</p>

        <!-- 悬浮球外观:配置项多,开启后才收进小分组 -->
        <Collapsible v-if="ui.showOrb" title="悬浮球外观" :open="false">
          <div class="bbi-select-row">
            <span class="bbi-field-label">形状</span>
            <BbiSelect v-model="orbShapeSel" :options="ORB_SHAPES" aria-label="悬浮球形状" />
          </div>

          <div class="bbi-field">
            <div class="bbi-field-head">
              <span class="bbi-field-label">大小</span>
              <span class="bbi-field-value">{{ ui.orbSize }}px</span>
            </div>
            <input class="bbi-range" type="range" min="32" max="80" step="1" v-model.number="ui.orbSize" />
          </div>

          <div class="bbi-field">
            <div class="bbi-field-head">
              <span class="bbi-field-label">静止透明度</span>
              <span class="bbi-field-value">{{ ui.orbOpacity }}%</span>
            </div>
            <input class="bbi-range" type="range" min="20" max="100" step="1" v-model.number="ui.orbOpacity" />
            <p class="bbi-field-hint">悬浮球静止时的不透明度;唤起 / 拖动时一律全显。</p>
          </div>

          <div class="bbi-field">
            <div class="bbi-field-head">
              <span class="bbi-field-label">自定义图标</span>
            </div>
            <input class="bbi-input" type="text" v-model="ui.orbImage" placeholder="ST 服务器图片路径" spellcheck="false" />
            <p class="bbi-field-hint">留空用默认画笔图标。</p>
          </div>
        </Collapsible>
      </Collapsible>

      <Collapsible title="自动生成 tag" :open="false">
        <label class="bbi-switch-row">
          <span class="bbi-field-label">自动生成 tag</span>
          <input v-model="settings.autoTag.enabled" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">AI 正文生成后自动判断该楼是否需要插图,需要就写入生图 tag。</p>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">世界书生图</span>
          <input v-model="settings.autoTag.worldbookImages" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">
          正文里已有世界书写好的 <code>image###…###</code> 生图词时,直接转成图片卡片并出图,不再请求副 API。
          打开后,没有生图词的楼不会自动生成 tag;楼层上的手动按钮照常可用。
        </p>
        <div v-if="settings.autoTag.worldbookImages" class="bbi-select-row">
          <span class="bbi-field-label">优先格式</span>
          <div class="bbi-segmented-wrap">
            <div class="bbi-segmented" role="tablist" aria-label="世界书格式">
              <button
                v-for="opt in WORLDBOOK_FORMATS"
                :key="opt.value"
                class="bbi-seg"
                :class="{ 'is-on': worldbookFormatSel === opt.value }"
                type="button"
                role="tab"
                :aria-selected="worldbookFormatSel === opt.value"
                @click="worldbookFormatSel = opt.value"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>
        </div>
        <p v-if="settings.autoTag.worldbookImages" class="bbi-field-hint">
          选「自动」就按内容认格式,不用跟着换世界书手动切;选 NAI / Anima 只是让它优先按那种读,
          读不出会自动换下一种,任何一种都不会因此失效。格式只决定怎么读生图词,出图渠道仍按当前设置。
          NAI:Scene Composition / Character N Prompt;Anima:size / Scene / CharN / Description。
          第三种是 <code>image###</code> 里直接写一整条英文提示词(末尾的 aspect ratio 16:9, 1344x768
          会换算成画幅并从提示词里去掉),常配
          <code>&lt;image&gt;&lt;imgthink&gt;…&lt;/imgthink&gt;</code> 外壳,思考块不会留在正文里——
          它没有键名,自动就会读到,不用选。
          角色段写成 <code>名字 | tag</code> 时,世界书生图会自动建档;没有名字的段按「角色 N」处理,不建档。
        </p>

        <label v-if="settings.autoTag.worldbookImages" class="bbi-switch-row">
          <span class="bbi-field-label">没出格式时自动转 tag</span>
          <input
            v-model="settings.autoTag.worldbookFallbackAutoTag"
            type="checkbox"
            class="bbi-checkbox"
          />
        </label>
        <p v-if="settings.autoTag.worldbookImages" class="bbi-field-hint">
          世界书生图没写 <code>image###</code>,或写了但格式读不出时,自动改走副 API 生成 tag;
          关着时自动路径直接跳过,手动按钮照旧可用。
        </p>

        <!-- 角色外貌注入:临时注入默认开;常驻世界书可选 -->
        <label class="bbi-switch-row">
          <span class="bbi-field-label">主 LLM 临时注入角色外貌库</span>
          <input v-model="settings.autoTag.injectCharLibrary" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">
          每次请求把当前聊天的角色固定外貌 push 成一条 system,请求结束自然消失;不写世界书、不覆盖、不残留。
          写正文与 <code>image###</code> 时照抄库中字段,省掉一次生图 tag 请求。
        </p>
        <label v-if="settings.autoTag.injectCharLibrary" class="bbi-switch-row">
          <span class="bbi-field-label">替换 @角色名 占位符</span>
          <input v-model="settings.autoTag.replaceCharPlaceholders" type="checkbox" class="bbi-checkbox" />
        </label>
        <p v-if="settings.autoTag.injectCharLibrary" class="bbi-field-hint">
          正文/世界书里的 <code>@小雪</code> 会被替换成库中最新外貌;未命中的 @ 原样保留。
        </p>
        <label v-if="settings.autoTag.injectCharLibrary" class="bbi-num-row">
          <span class="bbi-field-label">注入字符上限(0 = 不限)</span>
          <input
            v-model.number="settings.autoTag.charLibraryMaxChars"
            class="bbi-input bbi-num"
            type="number"
            min="0"
            step="100"
          />
        </label>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">常驻世界书条目</span>
          <input v-model="settings.autoTag.charLibraryWorldbook" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">
          把当前聊天角色库写进全局世界书,世界书列表里能看到;多聊天会互相覆盖,切聊天时插件会重写。
        </p>
        <div v-if="settings.autoTag.charLibraryWorldbook" class="bbi-field">
          <div class="bbi-field-head"><span class="bbi-field-label">书名</span></div>
          <input
            v-model="settings.autoTag.charLibraryWorldbookName"
            class="bbi-input"
            type="text"
            spellcheck="false"
          />
        </div>
        <div v-if="settings.autoTag.charLibraryWorldbook" class="bbi-field">
          <div class="bbi-field-head"><span class="bbi-field-label">条目名</span></div>
          <input
            v-model="settings.autoTag.charLibraryEntryName"
            class="bbi-input"
            type="text"
            spellcheck="false"
          />
        </div>
        <button
          v-if="settings.autoTag.charLibraryWorldbook"
          class="bbi-btn bbi-btn-sm bbi-btn-danger"
          type="button"
          @click="onDeleteCharLibraryWorldbook"
        >
          删除专用世界书
        </button>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">世界书生图自动建档</span>
          <input v-model="settings.autoTag.worldbookAutoRegister" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">
          角色段写成 <code>名字 | tag</code> 时,把名字与外貌写进角色库(只新建,不覆盖已有)。
        </p>
        <label v-if="settings.autoTag.worldbookAutoRegister" class="bbi-switch-row">
          <span class="bbi-field-label">更新已有角色</span>
          <input v-model="settings.autoTag.worldbookUpdateExisting" type="checkbox" class="bbi-checkbox" />
        </label>
        <p v-if="settings.autoTag.worldbookAutoRegister" class="bbi-field-hint">
          开启后,世界书生图里同一角色的外貌变化会覆盖库中 raw;动作/服装等临时状态也可能被写进去,默认关。
        </p>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">自动生成图片</span>
          <input v-model="settings.autoTag.autoGenerate" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">写入 tag 后立即按当前出图渠道自动出图;关闭则只写 tag,在卡片上手动生成。</p>

        <label class="bbi-num-row">
          <span class="bbi-field-label">携带最近 AI 楼数</span>
          <input
            v-model.number="settings.autoTag.contextMessages"
            class="bbi-input bbi-num"
            type="number"
            min="1"
            step="1"
            @change="normalizeAutoTagNumbers"
          />
        </label>
        <p class="bbi-field-hint">按 AI 故事楼计数,中间的 user 楼一并携带。</p>

        <label class="bbi-num-row">
          <span class="bbi-field-label">单楼最少图片数</span>
          <input
            v-model.number="settings.autoTag.minImages"
            class="bbi-input bbi-num"
            type="number"
            min="0"
            :max="settings.autoTag.maxImages"
            step="1"
            @change="normalizeAutoTagNumbers('minImages')"
          />
        </label>

        <label class="bbi-num-row">
          <span class="bbi-field-label">单楼最多图片数</span>
          <input
            v-model.number="settings.autoTag.maxImages"
            class="bbi-input bbi-num"
            type="number"
            :min="Math.max(1, settings.autoTag.minImages)"
            step="1"
            @change="normalizeAutoTagNumbers('maxImages')"
          />
        </label>
        <p class="bbi-field-hint">最少设为 0 时允许不出图;最多数量始终受插件硬限制。</p>

        <label class="bbi-num-row">
          <span class="bbi-field-label">失败自动重试次数</span>
          <input
            v-model.number="settings.autoTag.retryCount"
            class="bbi-input bbi-num"
            type="number"
            min="0"
            max="5"
            step="1"
            @change="normalizeAutoTagNumbers"
          />
        </label>
        <p class="bbi-field-hint">副 API 请求失败或返回无法解析时自动重试；0 = 不重试，最多 5 次。配了备用渠道时，这个次数对主渠道和备用渠道各算一遍。</p>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">生成时显示进度提示</span>
          <input v-model="settings.autoTag.notifyProgress" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">生成 tag 期间在酒馆里显示一条常驻提示(重试与切换备用渠道也写在上面),不打开插件面板也能知道它在忙。关掉则只在成功/失败时提示。</p>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">tag 失败时回退世界书生图</span>
          <input v-model="settings.autoTag.fallbackWorldbookImages" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">
          默认开。自动 tag 请求打光或解析失败时,若本楼正文里已经有 image###…### 生图词,就直接按它转卡片出图,
          不让这一楼一张图都没有。关掉则失败只弹错误,等你手动点楼层上的「重新请求」或「按世界书出图」。
        </p>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">预设模式(实验)</span>
          <input v-model="settings.autoTag.presetMode" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">
          默认关:完全走现有的独立组装链路,行为不变。打开后可在下方或渠道弹窗里选择「使用 ST 当前预设 / 指定预设」,
          经酒馆助手复用角色卡、世界书与破限,只把本轮生图任务作为输入(需要安装并启用「酒馆助手」)。
        </p>

        <template v-if="settings.autoTag.presetMode">
          <div class="bbi-select-row">
            <span class="bbi-field-label">主 API 生成方式</span>
            <BbiSelect v-model="tagGenModeSel" :options="TAG_GEN_MODE_OPTIONS" aria-label="主 API 生成方式" />
          </div>
          <div v-if="tagGenModeSel === 'named-preset'" class="bbi-select-row">
            <span class="bbi-field-label">指定预设</span>
            <BbiSelect v-model="tagGenPresetSel" :options="TAG_GEN_PRESET_OPTIONS" aria-label="指定 ST 预设" />
          </div>
          <p v-if="tagGenModeSel === 'current-preset'" class="bbi-field-hint">使用当前预设进行生成 tag。</p>
          <p v-else-if="tagGenModeSel === 'named-preset'" class="bbi-field-hint">使用指定预设进行生成 tag。</p>
        </template>
      </Collapsible>

      <!-- 世界书链:导入的世界书整段替代内置思维链与破限词;与「自动生成 tag」互不影响 -->
      <Collapsible title="世界书链" :open="false">
        <label class="bbi-switch-row">
          <span class="bbi-field-label">启用世界书链</span>
          <input v-model="settings.worldbookChain.enabled" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">
          用导入的世界书替代内置思维链与破限词,按原消息角色与触发词组装后发给自动 tag 渠道;AI 仍按本插件的图片管线写回。
          启用并选中世界书时,自动/手动整楼生图走本链,楼层上的单张重写仍走旧链;不需要再打开上面的「自动生成 tag」。
        </p>

        <div class="bbi-channel-bar">
          <span class="bbi-field-label">
            已导入 {{ settings.worldbookChain.books.length }} / {{ WORLDBOOK_CHAIN_MAX_BOOKS }} 本
          </span>
          <button class="bbi-btn bbi-btn-primary bbi-btn-sm" type="button" @click="worldbookChainInput?.click()">
            <Icon name="upload" /> 导入世界书
          </button>
        </div>
        <input
          ref="worldbookChainInput"
          type="file"
          accept=".json,application/json"
          style="display: none"
          @change="onImportWorldbookChain"
        />
        <p class="bbi-field-hint">
          支持 st-chatu8 导出/测试上下文与酒馆标准世界书 JSON;条目角色、触发词、启用状态原样保留,不做改写。
          同名书再次导入会整体替换,便于更新到最新版。
        </p>

        <div v-if="settings.worldbookChain.books.length" class="bbi-select-row">
          <span class="bbi-field-label">当前世界书</span>
          <BbiSelect v-model="worldbookChainBookSel" :options="worldbookChainBookOptions" aria-label="当前世界书" />
        </div>
        <p v-if="activeWorldbookBook" class="bbi-field-hint">
          {{ activeWorldbookBook.name }} · {{ activeWorldbookBook.entries.length }} 条,启用
          {{ activeWorldbookEnabledCount }} 条
        </p>

        <label v-if="activeWorldbookBook" class="bbi-num-row">
          <span class="bbi-field-label">单楼最多图片数</span>
          <input
            v-model.number="settings.worldbookChain.maxImages"
            class="bbi-input bbi-num"
            type="number"
            min="1"
            :max="WORLDBOOK_CHAIN_MAX_IMAGES"
            step="1"
            @change="normalizeWorldbookChainNumbers"
          />
        </label>

        <label class="bbi-switch-row">
          <span class="bbi-field-label">限制单张提示词长度</span>
          <input v-model="settings.worldbookChain.enforceTagLimit" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">
          只把限制写进发给 AI 的提示词,不截断输出。上游生图模型单张约接收 2000 token,超长会被拒绝。
        </p>
        <label v-if="settings.worldbookChain.enforceTagLimit" class="bbi-num-row">
          <span class="bbi-field-label">单张字符上限</span>
          <input
            v-model.number="settings.worldbookChain.tagLimitChars"
            class="bbi-input bbi-num"
            type="number"
            :min="WORLDBOOK_CHAIN_TAG_LIMIT_MIN"
            :max="WORLDBOOK_CHAIN_TAG_LIMIT_MAX"
            step="1"
            @change="normalizeWorldbookChainNumbers"
          />
        </label>

        <div v-if="activeWorldbookBook" class="bbi-channel-bar">
          <span class="bbi-field-hint">删除当前世界书不会自动关闭开关;书库为空时本链按未启用处理。</span>
          <button class="bbi-btn bbi-btn-sm" type="button" @click="confirmDeleteWorldbookOpen = true">
            删除当前世界书
          </button>
        </div>
      </Collapsible>

      <ConfirmDialog
        v-model:open="confirmDeleteWorldbookOpen"
        title="删除世界书"
        confirm-text="删除"
        confirm-icon="trash"
        tone="danger"
        @confirm="confirmDeleteWorldbook"
      >
        确定删除「{{ activeWorldbookBook?.name ?? '' }}」吗?删除后需要重新导入才能使用。
      </ConfirmDialog>

      <!-- 排除角色:名单与柏宝书共享(见 state/settings.ts 的共享存储),任一端改动自动同步 -->
      <Collapsible title="排除角色" :open="false">
        <p class="bbi-field-hint">名单内角色的聊天里不自动生成生图 tag。名单与柏宝书共享,任一端改动自动同步。</p>
        <div class="bbi-channel-bar">
          <span class="bbi-field-label">已排除 {{ settings.excludes.excludedChars.length }} 个</span>
          <button class="bbi-btn bbi-btn-primary bbi-btn-sm" type="button" @click="openExclude">
            <Icon name="edit" /> 编辑名单
          </button>
        </div>
        <ul v-if="settings.excludes.excludedChars.length" class="bbi-exclude-chips">
          <li v-for="name in settings.excludes.excludedChars" :key="name" class="bbi-exclude-chip">
            <span class="bbi-exclude-chip-name">{{ name }}</span>
            <button class="bbi-exclude-chip-x" type="button" title="移出名单" @click="toggleExcluded(name)">
              <Icon name="close" />
            </button>
          </li>
        </ul>
        <p v-else class="bbi-field-hint">名单为空,所有角色都启用自动 tag。</p>
      </Collapsible>

      <!-- 排除世界书内容:与柏宝书同名单共享 -->
      <Collapsible title="排除世界书内容" :open="false">
        <p class="bbi-field-hint">
          从生成 tag 参考的世界书里剔除对画面无用的条目,省 token 也避免干扰。名单与柏宝书共享;仅影响副 API。
        </p>

        <!-- 整本排除:复刻排除角色的搜索+勾选弹窗 -->
        <div class="bbi-channel-bar">
          <span class="bbi-field-label">整本排除 · 已选 {{ settings.excludes.excludedWorldNames.length }} 本</span>
          <button class="bbi-btn bbi-btn-primary bbi-btn-sm" type="button" @click="openExcludeWorld">
            <Icon name="edit" /> 编辑名单
          </button>
        </div>
        <ul v-if="settings.excludes.excludedWorldNames.length" class="bbi-exclude-chips">
          <li v-for="name in settings.excludes.excludedWorldNames" :key="name" class="bbi-exclude-chip">
            <span class="bbi-exclude-chip-name">{{ name }}</span>
            <button class="bbi-exclude-chip-x" type="button" title="移出名单" @click="toggleWorldExcluded(name)">
              <Icon name="close" />
            </button>
          </li>
        </ul>
        <p v-else class="bbi-field-hint">未排除任何世界书,全部激活条目都会进 tag 生成参考。</p>

        <hr class="bbi-rule" />

        <!-- 按条目名过滤:复刻清洗标签的输入框 + chips -->
        <div class="bbi-field-head">
          <span class="bbi-field-label">按条目名过滤</span>
        </div>
        <p class="bbi-field-hint">
          按条目备注名<strong>包含</strong>匹配(不分大小写),支持正则(如 <code>^规则</code>)。
          预置的 <code>\[mvu[\s\S]*?\]</code> 用于过滤 MVU 机制条目,不需要可删。
        </p>
        <div class="bbi-striptag-bar">
          <input
            v-model="wiPatternDraft"
            class="bbi-input"
            type="text"
            placeholder="条目名或正则,如 附加 或 ^规则"
            @keydown.enter.prevent="addWiPattern"
          />
          <button class="bbi-btn bbi-btn-primary bbi-btn-sm" type="button" @click="addWiPattern">
            <Icon name="plus" /> 添加
          </button>
        </div>
        <ul v-if="settings.excludes.excludedWorldInfoPatterns.length" class="bbi-exclude-chips">
          <li v-for="pat in settings.excludes.excludedWorldInfoPatterns" :key="pat" class="bbi-exclude-chip">
            <span class="bbi-exclude-chip-name">{{ pat }}</span>
            <button class="bbi-exclude-chip-x" type="button" title="移除" @click="removeWiPattern(pat)">
              <Icon name="close" />
            </button>
          </li>
        </ul>
        <p v-else class="bbi-field-hint">暂无条目名规则。</p>
      </Collapsible>

      <!-- 自定义清洗标签:与柏宝书同名单共享 -->
      <Collapsible title="自定义清洗标签" :open="false">
        <p class="bbi-field-hint">
          填入标签名(如 <code>snow</code>),正文与世界书扫描时会把 <code>&lt;snow&gt;…&lt;/snow&gt;</code> 整块删掉。名单与柏宝书共享。
        </p>
        <div class="bbi-striptag-bar">
          <input
            v-model="stripTagDraft"
            class="bbi-input"
            type="text"
            placeholder="标签名,如 snow"
            @keydown.enter.prevent="addStripTag"
          />
          <button class="bbi-btn bbi-btn-primary bbi-btn-sm" type="button" @click="addStripTag">
            <Icon name="plus" /> 添加
          </button>
        </div>
        <ul v-if="settings.excludes.customStripTags.length" class="bbi-exclude-chips">
          <li v-for="tag in settings.excludes.customStripTags" :key="tag" class="bbi-exclude-chip">
            <span class="bbi-exclude-chip-name">&lt;{{ tag }}&gt;</span>
            <button class="bbi-exclude-chip-x" type="button" title="移除" @click="removeStripTag(tag)">
              <Icon name="close" />
            </button>
          </li>
        </ul>
        <p v-else class="bbi-field-hint">暂无自定义标签。仅内置清洗(思维链、注释、物品旁注等)生效。</p>
      </Collapsible>

      <!-- 自定义提示词(与柏宝书同款入口,独立成区) -->
      <Collapsible title="自定义提示词" :open="false">
        <ul class="bbi-prompt-list">
          <li v-for="m in TAG_PROMPT_METAS" :key="m.key" class="bbi-prompt-item">
            <button class="bbi-prompt-open" type="button" @click="openTagPrompt(m)">
              <span class="bbi-prompt-name">{{ m.label }}</span>
              <span class="bbi-prompt-state" :class="{ 'is-custom': tagPromptState(m.key).custom }">
                {{ tagPromptState(m.key).label }}
              </span>
              <Icon name="edit" class="bbi-prompt-edit" />
            </button>
          </li>
        </ul>
      </Collapsible>

      <!-- 副 API:生成画图 tag 用的模型渠道(与柏宝书共享渠道列表) -->
      <Collapsible title="副 API" :open="false">
        <!-- 任务指派:只有一个任务——生成 tag -->
        <div class="bbi-field bbi-assign">
          <label class="bbi-assign-row">
            <span class="bbi-field-label">生成 tag 使用</span>
            <select v-model="settings.assignments.tagGen" class="bbi-input bbi-select">
              <option value="">跟随主 API</option>
              <option v-for="c in settings.channels" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
          </label>
        </div>
        <p class="bbi-field-hint">不指派渠道时跟随主 API:直接借用你主界面当前正在用的 API(聊天补全/文本补全)来生成画图 tag,无需额外配置。想用不同模型再在下方建副渠道指派。渠道列表与柏宝书共享,任一端改动都会自动同步到另一端。</p>

        <!-- 备用渠道:主渠道把重试次数用光后改用它,再按同样次数重试一轮 -->
        <div class="bbi-field bbi-assign">
          <label class="bbi-assign-row">
            <span class="bbi-field-label">失败后备用渠道</span>
            <select v-model="settings.assignments.tagGenFallback" class="bbi-input bbi-select">
              <option value="">不使用</option>
              <option :value="ASSIGN_MAIN_API">跟随主 API</option>
              <option v-for="c in settings.channels" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
          </label>
        </div>
        <p class="bbi-field-hint">主渠道把「自动 tag」区的「失败自动重试次数」用完还是失败时,自动换成这个渠道再按同样次数重试一轮。选「不使用」= 保持只在一个渠道上重试的行为。</p>
        <p v-if="fallbackSameAsPrimary" class="bbi-field-hint">
          备用渠道与主渠道相同,不会生效——同一个渠道再打一轮换不出运气。
        </p>

        <hr class="bbi-rule" />

        <!-- 渠道:顶部添加按钮 + 紧凑只读列表(点行进弹窗编辑),不再一长列表平铺 -->
        <div class="bbi-channel-bar">
          <span class="bbi-field-label">渠道</span>
          <button class="bbi-btn bbi-btn-primary bbi-btn-sm" type="button" @click="addChannel()">
            <Icon name="plus" /> 添加渠道
          </button>
        </div>

        <ul v-if="settings.channels.length" class="bbi-channel-list">
          <li v-for="ch in settings.channels" :key="ch.id" class="bbi-channel-item">
            <button class="bbi-channel-open" type="button" @click="openChannel(ch.id)">
              <span class="bbi-channel-item-name">{{ ch.name || '未命名渠道' }}</span>
              <span class="bbi-channel-item-model">{{ ch.model || '未设模型' }}</span>
            </button>
          </li>
        </ul>
        <p v-else class="bbi-field-hint">还没有渠道。点「添加渠道」配置生成 tag 要用的 API。</p>
      </Collapsible>
    </div>

    <!-- ===== 排除角色弹窗:搜索 + 勾选列表 ===== -->
    <ModalMask :open="excludeOpen" @close="closeExclude">
      <div class="bbi-modal" role="dialog" aria-modal="true" aria-label="编辑排除名单">
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">排除角色</span>
          <button class="bbi-icon-mini" type="button" title="关闭" @click="closeExclude"><Icon name="close" /></button>
        </header>

        <input
          v-model="excludeSearch"
          class="bbi-input"
          type="search"
          placeholder="搜索角色名…"
          spellcheck="false"
        />

        <div class="bbi-exclude-list">
          <label v-for="name in filteredCharNames" :key="name" class="bbi-exclude-row">
            <input
              type="checkbox"
              class="bbi-checkbox"
              :checked="isExcluded(name)"
              @change="toggleExcluded(name)"
            />
            <span class="bbi-exclude-row-name">{{ name }}</span>
          </label>
          <p v-if="!charNames.length" class="bbi-field-hint">未读取到角色列表。请先在 ST 里加载角色卡。</p>
          <p v-else-if="!filteredCharNames.length" class="bbi-field-hint">没有匹配「{{ excludeSearch }}」的角色。</p>
        </div>

        <footer class="bbi-modal-foot">
          <span class="bbi-exclude-count">共 {{ charNames.length }} 个角色 · 已排除 {{ settings.excludes.excludedChars.length }}</span>
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="closeExclude">完成</button>
        </footer>
      </div>
    </ModalMask>

    <!-- ===== 排除世界书弹窗:搜索 + 勾选列表(复刻排除角色) ===== -->
    <ModalMask :open="excludeWorldOpen" @close="closeExcludeWorld">
      <div class="bbi-modal" role="dialog" aria-modal="true" aria-label="编辑排除世界书名单">
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">整本排除世界书</span>
          <button class="bbi-icon-mini" type="button" title="关闭" @click="closeExcludeWorld"><Icon name="close" /></button>
        </header>

        <input
          v-model="excludeWorldSearch"
          class="bbi-input"
          type="search"
          placeholder="搜索世界书名…"
          spellcheck="false"
        />

        <div class="bbi-exclude-list">
          <label v-for="name in filteredWorldNames" :key="name" class="bbi-exclude-row">
            <input
              type="checkbox"
              class="bbi-checkbox"
              :checked="isWorldExcluded(name)"
              @change="toggleWorldExcluded(name)"
            />
            <span class="bbi-exclude-row-name">{{ name }}</span>
          </label>
          <p v-if="!worldNames.length" class="bbi-field-hint">未读取到世界书。请先在 ST 里加载 / 挂载世界书。</p>
          <p v-else-if="!filteredWorldNames.length" class="bbi-field-hint">没有匹配「{{ excludeWorldSearch }}」的世界书。</p>
        </div>

        <footer class="bbi-modal-foot">
          <span class="bbi-exclude-count">共 {{ worldNames.length }} 本 · 已排除 {{ settings.excludes.excludedWorldNames.length }}</span>
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="closeExcludeWorld">完成</button>
        </footer>
      </div>
    </ModalMask>

    <!-- ===== 渠道编辑弹窗 ===== -->
    <ModalMask :open="!!editingChannel" @close="closeChannel">
      <div v-if="editingChannel" class="bbi-modal" role="dialog" aria-modal="true" aria-label="编辑渠道">
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">编辑渠道</span>
          <button class="bbi-icon-mini" type="button" title="关闭" @click="closeChannel"><Icon name="close" /></button>
        </header>

        <label class="bbi-modal-field">
          <span class="bbi-modal-label">渠道名</span>
          <input v-model="editingChannel.name" class="bbi-input" placeholder="渠道名" />
        </label>
        <label class="bbi-modal-field">
          <span class="bbi-modal-label">API 地址</span>
          <input v-model="editingChannel.url" class="bbi-input" placeholder="如 https://api.openai.com/v1" />
        </label>
        <label class="bbi-modal-field">
          <span class="bbi-modal-label">API 密钥</span>
          <div class="bbi-model-row">
            <input
              v-model="editingChannel.key"
              class="bbi-input"
              :type="showKey ? 'text' : 'password'"
              placeholder="API 密钥"
            />
            <button
              class="bbi-icon-mini"
              type="button"
              :title="showKey ? '隐藏密钥' : '显示密钥'"
              :aria-pressed="showKey"
              @click="showKey = !showKey"
            >
              <Icon :name="showKey ? 'eye-off' : 'eye'" />
            </button>
          </div>
        </label>
        <label class="bbi-modal-field">
          <span class="bbi-modal-label">模型</span>
          <div class="bbi-model-row">
            <!-- 可搜索 combobox:已拉取到模型列表时,聚焦弹出过滤菜单;没列表时就是普通输入框 -->
            <div class="bbi-combo">
              <input
                v-model="editingChannel.model"
                class="bbi-input"
                :placeholder="modelList.length ? '搜索或输入模型名…' : '模型名,如 gpt-4o-mini'"
                @focus="openModelMenu"
                @input="modelQuery = editingChannel.model; modelMenuOpen = true"
                @blur="closeModelMenuSoon"
              />
              <!-- 自绘下拉三角(纯装饰,pointer-events:none → 点击穿透到输入框照常聚焦展开);仅在有可选模型时显示 -->
              <span v-if="modelList.length" class="bbi-combo-caret" :class="{ 'is-open': modelMenuOpen }" aria-hidden="true" />
              <ul v-if="modelMenuOpen && modelList.length" class="bbi-combo-menu">
                <li v-if="!filteredModels.length" class="bbi-combo-empty">无匹配模型</li>
                <li
                  v-for="m in filteredModels"
                  :key="m"
                  class="bbi-combo-item"
                  :class="{ 'is-active': m === editingChannel.model }"
                  @mousedown.prevent="pickModel(m)"
                >
                  {{ m }}
                </li>
              </ul>
            </div>
            <button
              class="bbi-icon-mini"
              type="button"
              :title="loadingModels[editingChannel.id] ? '拉取中…' : '拉取模型'"
              :disabled="loadingModels[editingChannel.id]"
              @click="pullModels(editingChannel)"
            >
              <Icon name="refresh" />
            </button>
          </div>
        </label>
        <div class="bbi-channel-row">
          <label class="bbi-mini-field">
            <span>温度</span>
            <input v-model.number="editingChannel.temperature" class="bbi-input" type="number" step="0.1" min="0" max="2" />
          </label>
          <label class="bbi-mini-field">
            <span>最大 token</span>
            <input v-model.number="editingChannel.maxTokens" class="bbi-input" type="number" step="256" min="256" />
          </label>
          <label class="bbi-mini-field">
            <span>超时(秒)</span>
            <input v-model.number="editingChannel.timeoutSec" class="bbi-input" type="number" step="10" min="1" />
          </label>
          <!-- 思考强度用 BbiSelect(纯选择,不唤起输入法);它自带 180px 固定宽,
               这里要跟其余三个等分,故在 .bbi-mini-field 内用 :deep 放开宽度 -->
          <div class="bbi-mini-field">
            <span>思考强度</span>
            <BbiSelect
              v-model="editingChannel.reasoningEffort"
              :options="REASONING_EFFORT_OPTIONS"
              aria-label="思考强度"
            />
          </div>
        </div>
        <span class="bbi-field-hint">思考强度不知道的就选 auto，DS 系推荐 max</span>
        <template v-if="settings.autoTag.presetMode">
          <div class="bbi-select-row">
            <span class="bbi-field-label">本渠道生成方式</span>
            <BbiSelect v-model="editingTagGenModeSel" :options="TAG_GEN_MODE_OPTIONS" aria-label="本渠道生成方式" />
          </div>
          <div v-if="editingTagGenModeSel === 'named-preset'" class="bbi-select-row">
            <span class="bbi-field-label">指定预设</span>
            <BbiSelect v-model="editingTagGenPreset" :options="CHANNEL_TAG_GEN_PRESET_OPTIONS" aria-label="渠道指定 ST 预设" />
          </div>
          <p class="bbi-field-hint">预设模式只对「生成 tag」生效;本渠道用于出图时不受影响。</p>
        </template>
        <label class="bbi-switch-row">
          <span class="bbi-modal-label">允许工具调用</span>
          <input v-model="editingChannel.allowTools" type="checkbox" class="bbi-checkbox" />
        </label>
        <p class="bbi-field-hint">
          默认关。关时请求固定带 tool_choice: none，防第三方 fetch 拦截器把生图 tag 改写成工具调用。
          开了并且下面填了工具定义，才会发 tools + tool_choice: auto，并把模型返回的 tool_calls 参数当正文解析；
          没填工具定义等同关闭——有工具用工具，没工具不用。
        </p>
        <label v-if="editingChannel.allowTools" class="bbi-modal-field">
          <span class="bbi-modal-label">工具定义（OpenAI tools 数组的 JSON，可留空）</span>
          <BbiTextarea
            v-model="editingChannel.toolsJson"
            class="bbi-prompt-area"
            :rows="5"
            :max-rows="14"
            mono
          />
          <span class="bbi-field-hint">
            例：[{"type":"function","function":{"name":"roll_dice","description":"掷骰","parameters":{"type":"object","properties":{}}}}]。
            走 custom 源透传，不受 ST 的参数白名单限制。
          </span>
        </label>
        <label class="bbi-switch-row">
          <span class="bbi-modal-label">流式传输</span>
          <input v-model="editingChannel.stream" type="checkbox" class="bbi-checkbox" />
        </label>
        <label class="bbi-modal-field">
          <span class="bbi-modal-label">排除参数</span>
          <input
            v-model="excludeParamsText"
            class="bbi-input"
            type="text"
            placeholder="逗号分隔,如 temperature, max_tokens"
          />
          <span class="bbi-field-hint">这些参数会在发请求前从请求体里删除,用于规避不接受该参数的兼容端点报错。逗号分隔,留空则不排除。</span>
        </label>
        <p v-if="testing[editingChannel.id]" class="bbi-channel-test">{{ testing[editingChannel.id] }}</p>

        <footer class="bbi-modal-foot">
          <!-- 删除靠左、与右侧主操作拉开,破坏性动作不与「完成」相邻,降低误触。
               删除:始终显示文字;测试:PC 显「测试渠道」,移动端只显「测试」(短版,省版面) -->
          <button class="bbi-btn bbi-btn-danger" type="button" @click="askRemoveChannel">
            <Icon name="trash" /> 删除
          </button>
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn" type="button" title="测试渠道" @click="doTest(editingChannel)">
            <Icon name="plug" /> <span class="bbi-btn-label-full">测试渠道</span><span class="bbi-btn-label-short">测试</span>
          </button>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="confirmChannel">完成</button>
        </footer>

        <!-- 删除渠道二次确认:叠在渠道弹窗之上。置于 v-if="editingChannel" 块内,
             渠道为 null 时整体不渲染——既合语义,也让 editingChannel.name 类型收窄。
             ConfirmDialog 自身 teleport + top-layer,放这儿不影响其渲染层级。 -->
        <ConfirmDialog
          v-model:open="confirmDeleteOpen"
          title="删除渠道"
          confirm-text="删除"
          confirm-icon="trash"
          tone="danger"
          top-layer
          @confirm="confirmRemoveChannel"
        >
          确定删除渠道「{{ editingChannel.name || '未命名渠道' }}」吗?此操作不可撤销,已指派该渠道的任务会被清空。
        </ConfirmDialog>
      </div>
    </ModalMask>

    <!-- ===== 自定义提示词编辑弹窗(UI 照搬柏宝书) ===== -->
    <ModalMask :open="!!editingTagPrompt" @close="closeTagPrompt">
      <div
        v-if="editingTagPrompt"
        class="bbi-modal bbi-modal-wide"
        role="dialog"
        aria-modal="true"
        :aria-label="`编辑${editingTagPrompt.label}`"
      >
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">编辑{{ editingTagPrompt.label }}</span>
          <button class="bbi-icon-mini" type="button" title="关闭" @click="closeTagPrompt"><Icon name="close" /></button>
        </header>

        <p class="bbi-modal-label">{{ editingTagPrompt.hint }}</p>

        <!-- 破限词来源:自定义文本(存量行为) / 实时跟随酒馆聊天补全预设 -->
        <div v-if="editingTagPrompt.key === 'jailbreak'" class="bbi-jb-source">
          <div class="bbi-segmented" role="group" aria-label="破限词来源">
            <button
              class="bbi-seg"
              :class="{ 'is-on': jailbreakModeDraft === 'custom' }"
              type="button"
              @click="jailbreakModeDraft = 'custom'"
            >
              自定义文本
            </button>
            <button
              class="bbi-seg"
              :class="{ 'is-on': jailbreakModeDraft === 'stPreset' }"
              type="button"
              @click="jailbreakModeDraft = 'stPreset'"
            >
              跟随酒馆预设
            </button>
          </div>

          <div v-if="jailbreakModeDraft === 'stPreset'" class="bbi-jb-preset">
            <!-- 预设来源:酒馆当前在用的那套,还是本插件导入的快照 -->
            <div class="bbi-segmented bbi-jb-subseg" role="group" aria-label="预设来源">
              <button
                class="bbi-seg"
                :class="{ 'is-on': jailbreakPresetSourceDraft === 'current' }"
                type="button"
                @click="jailbreakPresetSourceDraft = 'current'"
              >
                跟随当前预设
              </button>
              <button
                class="bbi-seg"
                :class="{ 'is-on': jailbreakPresetSourceDraft === 'imported' }"
                type="button"
                @click="jailbreakPresetSourceDraft = 'imported'; ensureJailbreakSelection()"
              >
                使用导入的预设
              </button>
            </div>

            <template v-if="jailbreakPresetSourceDraft === 'imported'">
              <div class="bbi-channel-bar">
                <BbiSelect
                  v-if="importedPresetOptions.length"
                  v-model="jailbreakPresetIdSel"
                  :options="importedPresetOptions"
                  aria-label="导入的预设"
                />
                <span v-else class="bbi-field-hint">还没有导入的预设。</span>
                <button
                  class="bbi-btn bbi-btn-primary bbi-btn-sm"
                  type="button"
                  @click="jailbreakPresetInput?.click()"
                >
                  <Icon name="upload" /> 导入预设文件
                </button>
                <button
                  class="bbi-btn bbi-btn-danger bbi-btn-sm"
                  type="button"
                  :disabled="!jailbreakImportedPreset"
                  @click="askDeleteImportedPreset"
                >
                  <Icon name="trash" /> 删除
                </button>
              </div>
              <input
                ref="jailbreakPresetInput"
                type="file"
                accept=".json,application/json"
                style="display: none"
                @change="onImportPresetFile"
              />
              <p class="bbi-field-hint">
                导入酒馆「聊天补全」预设的 JSON（含 prompts / prompt_order）。同名文件再次导入会整体替换，便于更新到最新版；只取文本，不保留采样参数。导入的是静态副本，酒馆里改预设不影响它。
              </p>
            </template>

            <div class="bbi-jb-preset-head">
              <span class="bbi-jb-preset-name">
                {{ jailbreakPresetSourceDraft === 'imported' ? '导入预设' : '当前预设' }}：{{ jailbreakSourceLabel }}
                <template v-if="jailbreakEntries.length">
                  （共 {{ jailbreakEntries.length }} 条 · 可用 {{ jailbreakUsableCount }} 条）
                </template>
              </span>
              <button
                v-if="jailbreakPresetSourceDraft === 'current'"
                class="bbi-btn bbi-btn-sm"
                type="button"
                @click="refreshJailbreakPreset"
              >
                <Icon name="refresh" /> 刷新
              </button>
            </div>

            <p
              v-if="jailbreakPresetSourceDraft === 'current' && !jailbreakPreset"
              class="bbi-field-hint bbi-jb-warn"
            >
              读不到酒馆聊天补全预设（可能是旧版酒馆）。保存后会回退到下方文本。
            </p>
            <template v-if="jailbreakPresetSourceDraft === 'imported' ? !!jailbreakImportedPreset : !!jailbreakPreset">
              <label class="bbi-switch-row bbi-jb-filter">
                <span class="bbi-field-label">显示全部条目（含占位 / 空 / 未启用）</span>
                <input v-model="showAllJailbreakEntries" type="checkbox" class="bbi-checkbox" />
              </label>

              <ul v-if="jailbreakVisibleEntries.length" class="bbi-jb-list">
                <li
                  v-for="entry in jailbreakVisibleEntries"
                  :key="entry.identifier"
                  class="bbi-jb-item"
                  :class="{ 'is-off': !isSelectableEntry(entry) }"
                >
                  <label class="bbi-jb-row">
                    <input
                      v-model="jailbreakEntriesDraft"
                      class="bbi-checkbox"
                      type="checkbox"
                      :value="entry.identifier"
                      :disabled="!isSelectableEntry(entry) && !jailbreakEntriesDraft.includes(entry.identifier)"
                    />
                    <span class="bbi-jb-name">{{ entry.name }}</span>
                    <span class="bbi-jb-id">{{ entry.identifier }}</span>
                    <span v-if="entry.content" class="bbi-jb-chars">{{ entry.content.length }} 字</span>
                    <span v-if="entry.marker" class="bbi-jb-badge">占位项</span>
                    <span v-else-if="!entry.inOrder" class="bbi-jb-badge">未加入顺序</span>
                    <span v-else-if="!entry.enabled" class="bbi-jb-badge">未启用</span>
                  </label>
                  <p v-if="entry.content" class="bbi-jb-preview">{{ entry.content }}</p>
                  <p v-else class="bbi-jb-preview is-empty">
                    {{ entry.marker ? '占位项：由酒馆运行时填充，没有固定文本。' : '该条目内容为空。' }}
                  </p>
                </li>
              </ul>
              <p v-else class="bbi-field-hint">这份预设里没有可拼接的提示词条目。</p>

              <p v-if="missingJailbreakEntries.length" class="bbi-field-hint bbi-jb-warn">
                已勾选但当前预设里不存在（请求时会跳过）：{{ missingJailbreakEntries.join('、') }}
              </p>
              <p
                v-if="jailbreakEntries.length && jailbreakEntriesDraft.length && !jailbreakSelectedAvailable"
                class="bbi-field-hint bbi-jb-warn"
              >
                已勾选的条目都不在这份预设里（或没有正文），请求时会回退到下方回退文本。
              </p>
              <p class="bbi-field-hint">
                已选 {{ jailbreakEntriesDraft.length }} 条 · 合计 {{ jailbreakSelectedChars }} 字符<template
                  v-if="jailbreakSelectedChars > 8000"
                >（偏长：会显著抬高每楼输入 token）</template>。默认只列「启用且可拼接」的条目，其余收在「显示全部」里；占位项与空内容不可勾选。勾选后按预设顺序用空行连接，启用状态只作提示。
              </p>
            </template>
          </div>
        </div>

        <p v-if="editingTagPrompt.key === 'jailbreak'" class="bbi-jb-textlabel">
          {{ jailbreakModeDraft === 'stPreset' ? '回退文本（预设取不到时使用；留空则用内置默认）' : '自定义文本（留空则用内置默认）' }}
        </p>

        <!-- 可用宏:点一下插入到光标处(仅 ComfyUI 规范有 {{nl}};无宏的条目不显示这一栏) -->
        <div v-if="editingTagPrompt.macros.length" class="bbi-macro-bar">
          <span class="bbi-macro-tip">点击插入宏:</span>
          <button
            v-for="mac in editingTagPrompt.macros"
            :key="mac.token"
            class="bbi-macro"
            type="button"
            :title="mac.desc"
            @click="insertTagMacro(mac.token)"
          >
            {{ mac.token }}
          </button>
        </div>

        <BbiTextarea
          ref="tagPromptArea"
          v-model="tagPromptDraft"
          class="bbi-prompt-area"
          :rows="12"
          :max-rows="28"
          mono
        />

        <footer class="bbi-modal-foot">
          <button class="bbi-btn bbi-btn-danger" type="button" @click="resetTagPromptDraft">
            <Icon name="refresh" /> 恢复默认
          </button>
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn" type="button" @click="closeTagPrompt">取消</button>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="saveTagPrompt">完成</button>
        </footer>
      </div>
    </ModalMask>

    <ConfirmDialog
      v-model:open="confirmDeletePresetOpen"
      title="删除导入的预设"
      tone="danger"
      confirm-text="删除"
      confirm-icon="trash"
      @confirm="confirmDeleteImportedPreset"
    >
      确定删除导入的预设「{{ jailbreakImportedPreset?.name ?? '' }}」吗？删除后需要重新导入才能使用。
    </ConfirmDialog>

    <ConfirmDialog
      v-model:open="updateConfirmOpen"
      title="发现新版本"
      confirm-text="更新并刷新"
      busy-text="更新中…"
      :busy="updateState.updating"
      @confirm="confirmUpdate"
    >
      当前版本 v{{ updateState.current || '—' }},最新版本 v{{ updateState.latest }}。<br />
      现在更新吗?更新完成后会自动刷新页面生效。
    </ConfirmDialog>
  </section>
</template>

<style scoped>
.bbi-ver-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

/* —— 版本标签:实心强调底 + 反白字,点击可重新检查 —— */
.bbi-ver {
  border: 0;
  padding: 7px 12px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-accent);
  color: var(--bbi-accent-ink);
  cursor: pointer;
  font-family: var(--bbi-font-mono);
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
}
.bbi-ver:disabled {
  cursor: wait;
  opacity: 0.7;
}

/* —— 总开关主控卡 —— */
/* 左缘一道强调色竖脊;停用时整卡褪色、竖脊转灰,状态一眼可辨 */
.bbi-master {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 16px;
  padding: 16px 18px 16px 16px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface);
  box-shadow: var(--bbi-shadow);
  transition: opacity var(--bbi-dur) var(--bbi-ease);
}
.bbi-master-spine {
  flex: 0 0 auto;
  align-self: stretch;
  width: 4px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-accent);
  transition: background var(--bbi-dur) var(--bbi-ease);
}
.bbi-master.is-off .bbi-master-spine {
  background: var(--bbi-line-strong);
}
.bbi-master.is-off .bbi-master-title {
  opacity: 0.7;
}
.bbi-master-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--bbi-ink);
}

.bbi-auto-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin: 4px 0 8px;
}

/* —— 滑动开关:全页仅总开关一处使用 —— */
.bbi-toggle {
  flex: 0 0 auto;
  position: relative;
  width: 46px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-line-strong);
  cursor: pointer;
  transition: background var(--bbi-dur) var(--bbi-ease);
}
.bbi-toggle.is-on {
  background: var(--bbi-accent);
}
.bbi-toggle:focus-visible {
  outline: 2px solid var(--bbi-accent);
  outline-offset: 2px;
}
.bbi-toggle-knob {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--bbi-surface);
  box-shadow: 0 1px 3px oklch(0 0 0 / 0.25);
  transition: transform var(--bbi-dur) var(--bbi-ease);
}
.bbi-toggle.is-on .bbi-toggle-knob {
  transform: translateX(20px);
}

/* ============ 副 API:渠道(与柏宝书同款) ============ */

/* 任务指派 */
.bbi-assign {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.bbi-assign-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
/* 指派下拉:比全局 bbi-select 更窄小一号,与右侧对齐、不撑满半行(柏宝书同款) */
.bbi-assign-row .bbi-select {
  max-width: 60%;
  font-size: 12px;
}

/* 渠道:顶部操作条(标签 + 添加按钮) */
.bbi-channel-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

/* 渠道:紧凑只读列表,每渠道一行,点行进弹窗编辑 */
.bbi-channel-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bbi-channel-item {
  display: flex;
  align-items: stretch;
  gap: 8px;
}
/* 行主体:整块可点,左名字右模型 */
.bbi-channel-open {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  cursor: pointer;
  text-align: left;
  transition: border-color var(--bbi-dur) var(--bbi-ease), background var(--bbi-dur) var(--bbi-ease);
}
.bbi-channel-open:hover {
  border-color: var(--bbi-accent);
  background: var(--bbi-surface);
}
/* 渠道名:完整显示,允许换行,占据剩余空间 */
.bbi-channel-item-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
  word-break: break-word;
}
/* 模型名:次要信息,过长则截断,不挤占名字 */
.bbi-channel-item-model {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 12px;
  color: var(--bbi-ink-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* —— 渠道编辑弹窗 —— */
.bbi-model-row {
  display: flex;
  gap: 8px;
  align-items: center;
}
.bbi-model-row .bbi-input {
  flex: 1;
}
.bbi-icon-mini {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  cursor: pointer;
  font-size: 14px;
}
.bbi-icon-mini:hover {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
}
.bbi-icon-mini:disabled {
  opacity: 0.5;
  cursor: default;
}

/* —— 模型可搜索 combobox —— */
.bbi-combo {
  position: relative;
  flex: 1;
  min-width: 0;
}
.bbi-combo .bbi-input {
  width: 100%;
  padding-right: 26px; /* 给右侧自绘三角让位,文字不压到箭头 */
}
/* 自绘下拉三角:与原生 <select> 同款 SVG,贴右侧居中;展开时翻转。装饰元素不拦点击 */
.bbi-combo-caret {
  position: absolute;
  top: 50%;
  right: 8px;
  width: 14px;
  height: 14px;
  transform: translateY(-50%);
  pointer-events: none;
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M6 9.5 12 15.5 18 9.5'/></svg>");
  background-repeat: no-repeat;
  background-position: center;
  background-size: 14px;
  transition: transform 0.15s ease;
}
.bbi-combo-caret.is-open {
  transform: translateY(-50%) rotate(180deg);
}
/* 过滤菜单:绝对定位贴在输入框下方,限高滚动,长列表不撑爆弹窗 */
.bbi-combo-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 6;
  list-style: none;
  margin: 0;
  padding: 4px;
  max-height: 220px;
  overflow-y: auto;
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-sm);
  box-shadow: var(--bbi-shadow);
}
.bbi-combo-item {
  padding: 7px 9px;
  border-radius: var(--bbi-radius-sm);
  font-size: 12.5px;
  color: var(--bbi-ink);
  cursor: pointer;
  word-break: break-all;
}
.bbi-combo-item:hover {
  background: var(--bbi-surface-2);
}
.bbi-combo-item.is-active {
  color: var(--bbi-accent);
  font-weight: 600;
}
.bbi-combo-empty {
  padding: 7px 9px;
  font-size: 12px;
  color: var(--bbi-ink-muted);
}

/* 温度/最大 token/超时/思考强度:四个短控件并排,窄屏落到 2×2(见媒体查询) */
.bbi-channel-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
}
.bbi-mini-field {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--bbi-ink-muted);
}
/* BbiSelect 自带 180px 固定宽(为设置页的行布局设计),这里要跟其余三个等分 */
.bbi-mini-field :deep(.bbi-select-box) {
  width: 100%;
}
/* 与相邻 number 输入等高:触发器默认 padding 比 .bbi-input 略小 */
.bbi-mini-field :deep(.bbi-select-trigger) {
  padding: 7px 10px;
}
.bbi-channel-test {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--bbi-ink-soft);
  word-break: break-all;
}

/* 弹窗底部:spacer 把删除键推到最左,与右侧操作分隔 */
.bbi-modal-foot-spacer {
  flex: 1 1 auto;
}
/* 危险操作按钮:描边低调,hover 才显红,避免误触 */
.bbi-btn-danger {
  color: var(--bbi-danger);
  border-color: var(--bbi-line-strong);
}
.bbi-btn-danger:hover {
  color: var(--bbi-danger);
  border-color: var(--bbi-danger);
  background: var(--bbi-danger-soft);
}

/* 测试按钮文字:默认(PC)显完整版,短版藏起;窄屏在媒体查询里互换 */
.bbi-btn-label-short {
  display: none;
}

/* —— 自定义提示词列表(UI 照搬柏宝书) —— */
.bbi-prompt-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
/* 整行可点进弹窗编辑;布局沿用渠道列表的观感(描边、hover 显强调色) */
.bbi-prompt-open {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  cursor: pointer;
  text-align: left;
  transition: border-color var(--bbi-dur) var(--bbi-ease), background var(--bbi-dur) var(--bbi-ease);
}
.bbi-prompt-open:hover {
  border-color: var(--bbi-accent);
  background: var(--bbi-surface);
}
.bbi-prompt-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
}
/* 状态药丸(.bbi-prompt-state / .is-custom)已提到 base.css 全局:渠道页也用它 */
.bbi-prompt-edit {
  flex: 0 0 auto;
  font-size: 16px;
  color: var(--bbi-ink-muted);
}
.bbi-prompt-open:hover .bbi-prompt-edit {
  color: var(--bbi-accent);
}

/* —— 提示词弹窗:更宽 + 大文本框 —— */
.bbi-modal-wide {
  max-width: 680px;
}
/* 宏标签条:可横向裹行,每个宏点击插入 */
.bbi-macro-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.bbi-macro-tip {
  font-size: 12px;
  color: var(--bbi-ink-muted);
  margin-right: 2px;
}
.bbi-macro {
  padding: 3px 9px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-mono);
  font-size: 12px;
  cursor: pointer;
  transition: color var(--bbi-dur) var(--bbi-ease), border-color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}
.bbi-macro:hover {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}
.bbi-prompt-area {
  line-height: 1.6;
  font-size: 12.5px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  tab-size: 2;
}

/* —— 破限词来源:分段开关 + 预设条目勾选 —— */
.bbi-jb-source {
  margin-bottom: 12px;
}
.bbi-jb-preset {
  margin-top: 12px;
  padding: 12px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface-2);
}
.bbi-jb-preset-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}
.bbi-jb-preset-name {
  min-width: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bbi-ink-soft);
  overflow-wrap: anywhere;
}
.bbi-jb-list {
  list-style: none;
  margin: 0 0 10px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 260px;
  overflow-y: auto;
}
.bbi-jb-item {
  padding: 8px 10px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
}
.bbi-jb-item.is-off {
  opacity: 0.7;
}
.bbi-jb-row {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}
.bbi-jb-name {
  min-width: 0;
  font-size: 12.5px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.bbi-jb-id {
  font-family: var(--bbi-font-mono);
  font-size: 11px;
  color: var(--bbi-ink-muted);
}
/* 条目字符数:143 KB 的噪声锚点这类要能一眼看出来 */
.bbi-jb-chars {
  margin-left: auto;
  font-family: var(--bbi-font-mono);
  font-size: 11px;
  color: var(--bbi-ink-muted);
  white-space: nowrap;
}
.bbi-jb-chars + .bbi-jb-badge {
  margin-left: 0;
}
/* 导入行的下拉 + 两个按钮:窄屏允许换行,别把删除挤出弹窗 */
.bbi-jb-preset .bbi-channel-bar {
  flex-wrap: wrap;
  justify-content: flex-start;
}
/* 来源切换(跟随当前 / 导入快照):比主分段小一号,避免和「自定义/跟随预设」抢视线 */
.bbi-jb-subseg {
  margin-bottom: 10px;
}
.bbi-jb-subseg .bbi-seg {
  font-size: 12px;
  padding: 4px 10px;
}
.bbi-jb-filter {
  margin-bottom: 8px;
}
.bbi-jb-filter .bbi-field-label {
  font-size: 12px;
  color: var(--bbi-ink-muted);
}
.bbi-jb-badge {
  margin-left: auto;
  padding: 2px 7px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-warning-soft);
  color: var(--bbi-warning);
  font-size: 11px;
  white-space: nowrap;
}
.bbi-jb-preview {
  margin: 5px 0 0 24px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--bbi-ink-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.bbi-jb-preview.is-empty {
  font-style: italic;
}
.bbi-jb-warn {
  color: var(--bbi-warning);
}
.bbi-jb-textlabel {
  margin: 12px 0 6px;
  font-size: 12px;
  color: var(--bbi-ink-muted);
}

/* ============ 排除名单(chips + 弹窗列表):与柏宝书同款交互,类名换 bbi 前缀 ============ */
.bbi-exclude-chips {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.bbi-exclude-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px 4px 11px;
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-accent-soft);
  color: var(--bbi-accent);
  font-size: 12px;
  font-weight: 600;
}
.bbi-exclude-chip-x {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 12px;
  opacity: 0.7;
}
.bbi-exclude-chip-x:hover {
  opacity: 1;
  background: oklch(0 0 0 / 0.08);
}
.bbi-striptag-bar {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 10px;
}
.bbi-striptag-bar .bbi-input {
  flex: 1;
  min-width: 0;
}
.bbi-striptag-bar .bbi-btn {
  flex: none;
}
.bbi-exclude-list {
  max-height: 46vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 2px 0;
  padding-right: 2px;
}
.bbi-exclude-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 8px;
  border-radius: var(--bbi-radius-sm);
  cursor: pointer;
}
.bbi-exclude-count {
  font-size: 12px;
  color: var(--bbi-ink-muted);
}

/* ============ 移动端:折叠区内部正文整体收一号,与窄屏标题节奏统一 ============ */
@media (max-width: 640px) {
  .bbi-auto-grid {
    grid-template-columns: 1fr;
  }
  /* 渠道参数四连:窄屏一行四个每个只剩几十 px,落成 2×2 */
  .bbi-channel-row {
    grid-template-columns: repeat(2, 1fr);
  }
  .bbi-channel-item-name {
    font-size: 13px;
  }
  .bbi-channel-item-model {
    font-size: 11px;
  }
  /* 渠道弹窗底部:测试按钮窄屏只显短版「测试」,PC 显完整「测试渠道」 */
  .bbi-btn-label-full {
    display: none;
  }
  .bbi-btn-label-short {
    display: inline;
  }
}
</style>
