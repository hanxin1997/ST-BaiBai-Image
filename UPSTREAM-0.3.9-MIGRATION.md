# 上游 0.3.9 → 本地 0.3.7 迁移清单（手工移植，保留本地结构）

> 本文只出方案，不改代码。执行前请逐模块确认。
>
> - 上游快照：`ST-BaiBai-Image-main/`（manifest 0.3.9，无 `.git`）
> - 本地分支：仓库根（manifest 0.3.7，HEAD `0f29044`）
> - 文中「上游 L123」指快照内该文件的行号；「本地 L123」指仓库根同名文件的行号
> - 未选模块：**MOSS 漫画方案**（本轮不做）
> - 已选模块：**A 精准参考 + activeCard / B 选段生成 / C 画师串选择器 / D 预设模式 / E 上游修复审查**

---

## 0. 总原则与红线

### 0.1 移植纪律

1. **只加不换**：新增字段、新增函数、新增组件一律追加；本地同名实现（哪怕上游有「更完整版」）不整体覆盖。
2. **每个模块独立可回滚**：A/B/C/D 各自成批，任何一批做完都能单独跑 `typecheck + test + build`。
3. **新文件先落、共同文件后改**：先拷无依赖冲突的新模块，再改 `settings.ts` / `runner.ts` / `client.ts` 这类枢纽文件。
4. **不碰本地提示词文本**：`DEFAULT_NAI_SPEC`、`DEFAULT_COMFY_SPEC`、`DEFAULT_LATENT_API_SPEC`、`DEFAULT_IMGROUTER_SPEC` 及其思维链是本地按三本世界书重写过的，上游版本是旧文本，**禁止覆盖**。
5. **不碰本地数据文件**：根目录 5 个世界书 JSON、`settings` 里的用户数据字段，只做 normalize 容错。

### 0.2 本地特色红线（禁止整体覆盖的文件）

| 文件 | 本地独有内容 |
|---|---|
| `src/state/settings.ts` | `BackendId` 含 `imgrouter`/`latentapi`；`SELECTABLE_BACKENDS`；`ImgRouterSettings`/`LatentApiSettings`/`LatentApiProfile`；`WorldbookChainSettings`；`ImportedPreset`；`JailbreakSource`；`TagGenTarget`；`ASSIGN_MAIN_API`；NAI 站点库「活值镜像」`url/key` |
| `src/backends/nai.ts` | 原生流式出图、站点镜像取 key、本地画师串/Vibe 拼装 |
| `src/api/client.ts` | `ApiError`、`normalizeUrl`/`alternateUrl`、`parseToolsJson`（渠道工具调用） |
| `src/autoTag/prompt.ts` | 三本世界书重写的内置规范/思维链、世界书链装配 |
| `src/autoTag/runner.ts` | 世界书链、角色外貌注入、生成门 |
| `src/pages/backend/panels/NaiPanel.vue` | 方案库、站点库、画师串库的本地 UI |
| `src/pages/backend/panels/ComfyUIPanel.vue` | 本地重构的工作流/简易模式 UI |
| `src/pages/settings/index.vue` | ImgRouter/Latent/世界书链设置区 |
| `src/floor/Card.vue` | 沉浸显示、显示大小封顶 |

### 0.3 上游新增文件总表（21 个，按模块归属）

| 模块 | 文件 |
|---|---|
| A 精准参考 | `src/state/activeCard.ts`、`src/backends/preciseRefImage.ts`、`src/backends/preciseRefResolve.ts`、`src/backends/preciseRefStore.ts`、`src/pages/backend/panels/NaiPreciseRefPanel.vue`、`src/state/activeCard.test.ts`、`src/backends/preciseRefImage.test.ts`、`src/backends/preciseRefResolve.test.ts`、`src/backends/preciseRefStore.test.ts` |
| B 选段 | `src/autoTag/focusPlan.ts`、`src/autoTag/focusPlan.test.ts`、`src/floor/SegmentPicker.vue`、`src/floor/segmentPicker.ts` |
| C 画师串选择器 | `src/pages/backend/panels/NaiArtistPicker.vue` |
| D 预设模式 | `src/autoTag/presetMode.ts`、`src/autoTag/presetMode.test.ts`、`src/api/currentPreset.test.ts`、`src/state/settings.presetMode.test.ts` |
| E 其他 | `src/state/settings.naiEndpointMigration.test.ts` |

---

## 1. 模块 A：NAI 精准参考 + activeCard

### A1 直接拷贝（新文件，无本地同名）

| 上游 | 本地目标 | 依赖检查 |
|---|---|---|
| `src/state/activeCard.ts`（86 行） | `src/state/activeCard.ts` | 依赖 `@/st/context` 的 `getContext`、`ctx.groups`、`ctx.characters`、`ctx.characterId`、`ctx.groupId`。本地 `st/context.ts` 已有 `characters/characterId/groupId/avatar`，**缺 `groups` 类型**，需补 `STGroup { id, name }` 与 `groups?: STGroup[]` |
| `src/backends/preciseRefImage.ts`（285 行） | 同名 | 纯函数 + canvas 缩放，无本地依赖 |
| `src/backends/preciseRefResolve.ts`（165 行） | 同名 | 依赖 `preciseRefStore` 的 `cardAvatarRefPath/cardAvatarUrl`、`settings` 的 `defaultCardAvatarRefOptions`/`NaiCardPreciseRefSet`/`NaiPreciseRef`（A2 补） |
| `src/backends/preciseRefStore.ts`（273 行） | 同名 | 依赖 `@/base64` 的 `bytesToBase64/utf8ToBase64`（本地有）、`@/floor/upload` 的 `uploadBase64File/deleteUploadedFile`（本地有）、`@/randomUuid`（本地有）、`settings` 的三个类型（A2 补） |
| `src/pages/backend/panels/NaiPreciseRefPanel.vue`（1231 行） | 同名 | 依赖 `ArtistTile`、`ModalMask`、`Icon`、`artistPreview`、`settings.nai.preciseRefs/cardPreciseRefs`（A2 补） |
| 4 个 `*.test.ts` | 同名 | 依赖 A2 的类型；`preciseRefStore.test.ts` 需要 `vi.stubGlobal` 造 `indexedDB` 替身 |

> 拷贝后先跑一次 `pnpm typecheck`，此时会报 `settings` 缺类型——属预期，A2 补完即消失。

### A2 `src/state/settings.ts` 增量（只加字段，不动本地结构）

**类型段**（插在本地 `NaiArtistPreset` 定义之前，本地约 L280）：

```ts
// 上游 L243-334 原样搬：
export type NaiPreciseRefType = 'character&style' | 'character' | 'style' | 'costume';
export interface NaiPreciseRefData { image: string; thumbnail: string }
export interface NaiPreciseRef { id, name, dataPath, thumbnailPath, enabled, refType, preferSameOutfit, strength, fidelity, matchName, group }
export interface NaiCardAvatarRefOptions { refType, preferSameOutfit, strength, fidelity, matchName }
export function defaultCardAvatarRefOptions(): NaiCardAvatarRefOptions   // 上游 L303-311
export interface NaiCardPreciseRefSet { cardName, enabled, ignoreGlobal, useCardAvatar, avatarRef, refs }
```

**`NaiSettings`**（本地 L432-498）追加两个字段：

```ts
preciseRefs: NaiPreciseRef[];
cardPreciseRefs: Record<string, NaiCardPreciseRefSet>;
```

**`NaiPlan`**（本地 L337-367）追加：

```ts
usePreciseRefs: boolean;   // 默认 true
```

**`NaiRunConfig`**（本地约 L400）追加：

```ts
preciseRefs?: NaiPreciseRef[];
usePreciseRefs?: boolean;
```

**`defaults()` / `newNaiPlan()`**（本地 L2245、L2294 附近）追加：

```ts
preciseRefs: [],
cardPreciseRefs: {},
// newNaiPlan：
usePreciseRefs: true,
```

**`effectiveNai()`**（本地 L2300 附近）追加 `usePreciseRefs: plan.usePreciseRefs`。

**`normalizeNai()`** 收尾追加清洗（口径照上游 `settings.naiPlans.test.ts` L280-368）：

- `preciseRefs`：逐条 `normalizePreciseRef`——`refType` 走 `normalizePreciseRefType`，`strength` 走 `clampPreciseRefStrength`（0–5），`fidelity` 走 `clampPreciseRefFidelity`（0–1），`enabled` 缺省 true，`dataPath` 空则丢弃该条，`id` 去重。
- `cardPreciseRefs`：键必须匹配 `^(char:.+|group:.+)$`；值里 `refs` 逐条清洗、`avatarRef` 走 `defaultCardAvatarRefOptions` 合并；`cardName` 空则用键兜底。
- `plans[].usePreciseRefs`：非 boolean 一律 `true`。

> ⚠ 本地 `NaiSettings extends BackendConn` 且 `url/key` 是当前站点镜像；A2 只加字段，**不要**把上游的「纯引用式」结构搬进来，否则站点库整套逻辑要重写。

### A3 `src/backends/nai.ts` 增量

| 上游位置 | 内容 | 本地落点 |
|---|---|---|
| L171-240 | `NaiPreciseRefCaps`、`naiSupportsPreciseRef`、`naiPreciseRefCaps`、`resolvePreciseRefCaption` | 本地 `naiSupportsVibes` 附近 |
| L642-720 | `PreciseRefSkipped`、`PreciseRefApplication`、`applyPreciseRefs` | 本地 `applyVibes` 之后 |
| L900-940 | `generateNaiImage` 里预加载参考图（`loadPreciseRefData` + `preparePreciseRefImage`）与 `applyPreciseRefs` 调用 | 本地 `generateNaiImage` 组装参数之后、发请求之前 |
| L860-880 | `generationMeta` 的 `preciseRefs` 字段与 `summarizePreciseRefSkips` | 本地 `generationMeta.ts` |

关键口径（照抄上游注释，勿自创）：

- 支持模型：`nai-diffusion-5-full` / `5-curated` / `4-5-full` / `4-5-curated`；Medium 档与 4/3 系不支持。
- V5：强度 0–5、`preferSameOutfit` 仅 `character`/`character&style`、fidelity 恒发 0。
- V4.5：强度夹 0–1、fidelity 0–1、`costume` 不支持；**V4.5 精准参考与 Vibe 互斥**，启用时整批跳过 Vibe。
- 每张生效参考额外扣 5 Anlas，提示文案照上游。

> 本地 `nai.ts` 是流式实现：`applyPreciseRefs` 只改 `params` 对象，不碰流式循环，插入点选在 `buildNaiParameters` 返回后。

### A4 `src/generate.ts` 增量

上游 L247-262：在 `effectiveNai()` 之后、`generateNaiImage` 之前解算：

```ts
const card = readCurrentCardInfo();                       // 或 activeCard
const cardSet = card.key ? settings.nai.cardPreciseRefs[card.key] : undefined;
const resolvedRefs = resolveActivePreciseRefs({
  planEnabled: runConfig.usePreciseRefs !== false,
  cardSet,
  cardAvatar: card.avatar,
  charName: card.name,
  globalRefs: settings.nai.preciseRefs,
  characters: input.characters ?? [],
  prompt: input.prompt,
  nl: input.nl,
  userName: ...,
  charNameForMacro: ...,
});
runConfig = { ...runConfig, preciseRefs: resolvedRefs };
```

落点：本地 `generateImage` 的 NAI 分支，`effectiveNai()` 调用之后。

### A5 `src/index.ts`

上游 L7/L102：`import { bindActiveCardSync } from '@/state/activeCard'`，在 `initGlobalCharTags()` 之后调用 `bindActiveCardSync()`。

### A6 UI 落点

| 上游 | 本地落点 | 说明 |
|---|---|---|
| `NaiPanel.vue` L1003-1120（精准参考折叠区：全局画廊 + 已配置角色卡清理）、L1695-1711（方案编辑里的总开关）、L326-410（摘要/清理逻辑） | 本地 `NaiPanel.vue` 的方案编辑弹窗与「Vibe」区之后 | 本地 NaiPanel 已有方案库 UI，新折叠区作为独立 `Collapsible` 追加；不重排现有区块 |
| `characters/index.vue` L431-490（当前角色卡精准参考区块）、L1182 CSS | 本地 `characters/index.vue` 角色详情区 | 本地该页已有角色库管理，新块放「外貌」区之后 |
| `NaiPreciseRefPanel.vue` | 直接拷 | 由 NaiPanel 与 characters 页共同引用 |

### A7 测试

- 拷 `activeCard.test.ts`、`preciseRefImage.test.ts`、`preciseRefResolve.test.ts`、`preciseRefStore.test.ts`。
- 把上游 `settings.naiPlans.test.ts` L280-368 的 preciseRefs 段补进本地同名测试（本地该文件已存在，只追加用例）。
- `generate.test.ts` 上游 L426-545 的精准参考用例补进本地同名测试。

### A8 验收

1. `pnpm typecheck` 通过。
2. `pnpm test` 通过（新增 4 个测试文件 + 追加用例）。
3. 手工冒烟：
   - 角色卡封面作参考（`useCardAvatar`）出图，请求体 `reference_image_multiple` 有 1 张。
   - 全局参考 + `matchName: '{{user}}'`，用户未出场时整批跳过且 toast 提示。
   - V5 强度填 5 生效、填 9 被夹到 5；V4.5 强度 5 被夹到 1。
   - V4.5 同时开 Vibe 与精准参考：Vibe 被跳过并提示。
   - 方案 `usePreciseRefs=false` 时整批不发。
4. `pnpm build`，`dist/` 重建。

### A9 风险

| 风险 | 处理 |
|---|---|
| 本地 `st/context.ts` 缺 `groups` 类型 | A1 补类型（只加字段） |
| 本地 `NaiRunConfig` 是 `effectiveNai` 产出、`nai.ts` 只吃它 | A3 只加可选字段，旧调用方零影响 |
| 精准参考与本地 Vibe 分组逻辑交叉 | 互斥判断放 `nai.ts` 的 `applyVibes` 前，照上游口径 |
| 参考图上传走 ST `user/files`，本地 `upload.ts` 已有 | 无需改存储层 |

---

## 2. 模块 B：选段生成

### B1 直接拷贝（新文件）

| 上游 | 本地目标 | 依赖 |
|---|---|---|
| `src/autoTag/focusPlan.ts`（326 行） | 同名 | `@/autoTag/clean` 的 `prepareTargetText/TargetSegment`（本地有）、`@/autoTag/protocol` 的 `injectImageTags/ImageInsertion`（本地有）、`@/st/imageTagRegex` 的 `IMAGE_TAG_FIND_REGEX/parseImageTags/serializeImageTag`（本地有） |
| `src/autoTag/focusPlan.test.ts` | 同名 | 同上 |
| `src/floor/SegmentPicker.vue`（744 行） | 同名 | `@/components/*`、`@/state/settings`、`@/autoTag/focusPlan` 的 `FocusRow` |
| `src/floor/segmentPicker.ts`（125 行） | 同名 | `focusRows`、`autoTagProfile().comic`、`confirmDialog`、`getContext`、`hasImageTagTrace`、`parseImageTags`、`settings`（本地全有） |

> `segmentPicker.ts` 里 `comic` 来自 `autoTagProfile().comic`；本地 `autoTagProfile` 没有 `comic` 字段（漫画未移植），拷贝时把 `comic` 固定为 `false`，或给本地 `AutoTagProfile` 加 `comic: false`（推荐后者，后续接漫画时零改动）。

### B2 `src/autoTag/runner.ts`（改动最大，逐段合）

| 上游 | 内容 | 本地落点 |
|---|---|---|
| L11-19 | 从 `focusPlan` 导入 6 个符号 | 顶部 import 区 |
| L139-142 | `RunOptions.focus?: FocusSelection` | 本地 `RunOptions`（L129 附近） |
| L297-300 | 开跑核对 `focus.snapshot` 与正文，不一致 `abort(floor, 'focus-stale', ...)` | 本地 `runForFloor` 装配上下文前 |
| L306 | 已有 tag 的闸门条件加 `&& !focus` | 本地同位置 |
| L324-325 | `targetStripTags` 在 focus 时用 `focusStripTags(...)` | 本地同位置 |
| L338-346 | `groupFocusSegments` + 空选/失效提示 | 本地同位置 |
| L380-390 | `focusState`（注入结果/失败原因）与 `releaseFocusMarks` | 本地 try 外声明 |
| L405-407 | `promptOptions` 的 min/max 取 `focusGroups.length` | 本地同位置 |
| L427-432 | `buildFocusTaskNote(focusGroups, profile.comic)` 作为 taskNote | 本地 `buildAutoTagMessages` 调用处 |
| L456-467 | `validate` 里 focus 走 `assignFocusImages`，min/max 放开 | 本地 `validate` 闭包 |
| L483-484 | 请求历史 source 文案「选段 tag(第 N 楼 · M 组)」 | 本地 source 三元 |
| L638 | 自动出图标记加 `&& !focusGroups` | 本地 `markForAutoGenerate` 处 |
| L669-687 | 写回时 focus 走 `injectFocusedTags`，失败置 `focusState.failure` | 本地写回段 |
| L716-741 | 写回后 `storage.mutateStore(remapSlotSeqs)` + 折叠态平移 | 本地写回成功段 |
| L743-772 | 成功/失败 toast 文案 | 本地 toast 段 |
| L829-833 | 导出 `requestFocusedFloorTags(floor, selection)` | 文件尾部 |

> 本地 `runner.ts` 已有「世界书链 + 角色外貌注入 + 生成门」三段上游没有的逻辑；合并时以本地结构为主，focus 分支按上游语义插入，**不要整段替换**。

### B3 `src/floor/storage.ts`

追加 `remapSlotSeqs(store, swipeId, seqMap, added)`（上游 L198-219，约 22 行），依赖本地已有的 `entrySeq`。

### B4 配套小改

| 文件 | 上游 | 本地落点 |
|---|---|---|
| `src/floor/collapseState.ts` | L33 起「插入后折叠态平移」 | 本地 `collapseState.ts` 追加同款函数 |
| `src/floor/genState.ts` | L195-196「在途任务时选段插入让路」 | 本地 `genState.ts` 追加 `hasInFlightForFloor` 类判据，`runner` 写回前检查 |
| `src/floor/actionButton.ts` | L1-3、L40-67：`onActivate` 改为 `openSegmentPicker` + `requestFocusedFloorTags` | 本地 `actionButton.ts` 的 `onActivate`（L41-74）整体替换为上游版本，`createButton` 的 title 改「生成生图 tag（可选段落；不选则整楼由 AI 自选）」 |

### B5 `src/autoTag/prompt.ts`

上游在 `buildAutoTagMessages` 里多两个参数：`tagGenMode` 与 `focusCount`（L305 附近）。本地只需：

- 追加可选参数 `focusCount = 0`，在协议文案里说明「恰好 N 张」时用 `focusCount || minImages`。
- `buildFocusTaskNote` / `buildWholeTaskNote` 由 `focusPlan.ts` 提供，prompt.ts 只负责拼进 user 消息（本地已有 taskNote 拼接位）。
- **不要**动本地 `comicContract` 不存在这件事——B 模块不引入漫画协议。

### B6 `src/floor/Card.vue`

上游 Card 的改动集中在「漫画渲染」与「显示/状态」，选段入口在 `actionButton.ts`，**B 模块不需要改 Card**。

### B7 验收

1. 选 2 组相邻段落 → 出 1 张；选 3 段不相邻 → 出 3 张。
2. 本楼已有 2 张旧图：选段插入后旧图仍在原卡片、新图在对应锚点，`slotSeq` 平移正确（图库/卡片不错位）。
3. 选段后正文被别的插件改写 → 开跑前 `focus-stale` 提示重选，不写入。
4. 取消弹窗、Esc、连点、重复打开只留一个窗。
5. 选段生成期间该楼有在途生成 → 拒绝插入并提示。

---

## 3. 模块 C：画师串选择器

### C1 直接拷贝

`src/pages/backend/panels/NaiArtistPicker.vue`（243 行）→ 同名。

依赖检查（本地全部已有）：

- `@/backends/naiArtistLib` 的 `matchArtist`
- `@/backends/nai` 的 `BUILTIN_NAI_ARTISTS`
- `@/components/Icon.vue`、`@/components/ModalMask.vue`
- `@/pages/backend/panels/ArtistTile.vue`
- `@/state/settings` 的 `activeNaiPlan`、`naiArtistFor`、`newNaiArtist`、`NaiArtistPreset`、`NaiPlan`

### C2 `NaiPanel.vue` 接入

本地方案编辑弹窗里「画师串」那一行改为：点击打开 `NaiArtistPicker`（`:open` / `:plan-id`），不再内嵌下拉。

上游对应片段：`NaiPanel.vue` L1496 起是方案编辑弹窗，L1539-1565 是「画师串」选择行（触发器外观在 L2153 起）。本地对应位置在 `NaiPlanLibrary.vue` 或 NaiPanel 的方案编辑区——**按本地现有弹窗结构插入**，不重排。

### C3 可选吸收

上游 `ArtistTile.vue` / `NaiArtistLibrary.vue` 的差异（本地版本更大，已有预览图/批量删除）——只对照 `NaiArtistPicker` 用到的 props 是否齐全；不整体替换。

### C4 验收

- 方案编辑点「画风」→ 弹窗列出内置 + 用户画师串，搜索可过滤，点一张写回方案并关窗。
- 库里没有时「新建并选用」生成一条空画师串并选中。
- 悬空 `artistId` 显示为「不使用」。

---

## 4. 模块 D：预设模式（工作量最大，风险最高）

### D1 `src/state/settings.ts`

| 上游 | 内容 | 本地落点 |
|---|---|---|
| L1247-1264 | `TagGenMode`、`PresetModePref`、`SharedApiPresetSettings` | 本地 `ApiChannel` 之后 |
| L1282 | `ImageSettings.apiPresets: SharedApiPresetSettings` | 本地 `ImageSettings`（L2008 起） |
| L1297-1327 | `apiPresetsDefaults`、`normalizePresetModePref`、`normalizeApiPresets` | 本地 `excludesDefaults` 附近 |
| L1628 | `defaults()` 里 `apiPresets: apiPresetsDefaults()` | 本地 `defaults()` |
| L2552 | `normalize` 合并 `apiPresets` | 本地 `normalize` |
| L2750-2850 | `SharedApiPresetsStore` 共享存储（`baibai_api_preset_settings`，含 revision/fingerprint/事件监听） | 本地已有 `baibai_api_channels` 共享存储（L3866-3930），**照同一模式复制一份**，键改 `baibai_api_preset_settings`、事件改 `st-baibai-api-preset-settings:changed` |
| L2707-2708 | 清理悬空渠道的预设模式 | 本地渠道清理处 |

### D2 `src/api/client.ts`

需要追加约 1000 行，分四段：

| 上游 | 内容 | 说明 |
|---|---|---|
| L1-2 | `randomUuid` import | 本地 `client.ts` 未引 |
| L32-56 | `TavernHelperGenerateApi` + `getTavernHelperGenerate` | 酒馆助手适配层 |
| L58-250 | `PendingRawApiResponse` + fetch 包装器（clone 原始响应、认领 messages、剥离标记） | 依赖 `patchLlmMessages`（本地 `history.ts` 需补） |
| L260-408 | `currentPresetAvailable` / `listStPresetNames` / `isStPresetAvailable` | 预设可用性查询 |
| L769-985 | `CURRENT_PRESET_CHANNEL`、`SavedExtensionPromptEntry`、`SavedMacroHandler`（组装期护盾/宏覆盖） | 预设模式下屏蔽插件注入 |
| L986-1501 | `requestViaPreset`（约 515 行） | 核心 |

本地 `history.ts` 需补 `patchLlmMessages(id, messages)`（上游 `state/history.ts` 有，本地没有——先确认，若无则照上游实现追加）。

> ⚠ 本地 `client.ts` 的 `buildRequestBody` 带 `tools`/`parseToolsJson`（渠道工具调用）。`requestViaPreset` 不经过它，两套并存：**独立模式用本地 tools，预设模式由 ST 预设决定**。不要为了统一而删本地 tools 支持。

### D3 `src/autoTag/presetMode.ts`

直接拷（187 行），依赖 `isStPresetAvailable`（D2）与 `settings.apiPresets`（D1）。

### D4 `src/autoTag/runner.ts`

| 上游 | 内容 | 本地落点 |
|---|---|---|
| L1 | `requestViaPreset` import | 本地 import |
| L20 | `resolveTagGenSelection` import | 同上 |
| L411-417 | 开跑快照 `selection`/`tagGenMode`/`usePreset`/`presetName`，失效预设 toast | 本地请求前 |
| L434-436 | `buildPresetWorldInfoScanPrompts` | 同上 |
| L488-496 | `requestViaPreset(messages, { presetName, channel, worldInfoScanPrompts, ... })` | 本地请求分支 |
| L497-508 | 独立模式分支保持本地现状 | 不动 |

### D5 `src/autoTag/prompt.ts`

| 上游 | 内容 | 本地落点 |
|---|---|---|
| L305 起 | `buildAutoTagMessages` 增加 `tagGenMode` 参数：预设模式跳过插件破限/角色卡/persona/世界书，只留规范/协议/思维链/user | 本地函数签名追加可选参数，默认 `'independent'` |
| L284 起 | `buildPresetWorldInfoScanPrompts` | 追加导出函数 |
| L213-227 | `contextMessages` 在预设模式下的取舍 | 本地已有 `contextMessages` 字段，按上游口径 |

> 预设模式的「剩余消息合成一条 user_input」在 `requestViaPreset` 内部完成；prompt.ts 只负责产出 `contextMessages` 那几条。

### D6 UI

| 上游 | 本地落点 |
|---|---|
| `settings/index.vue` L109-167（模式下拉 + 指定预设选择 + 失效回退 toast）、L731-736、L1149-1158（渠道弹窗里的预设模式）、L1132（思考强度 auto 提示） | 本地 `settings/index.vue` 的主 API 区与渠道编辑弹窗，按本地字段布局插入 |
| `settings/index.vue` L853（排除名单说明：仅独立模式生效） | 本地排除名单区文案追加一句 |

### D7 测试

- 拷 `presetMode.test.ts`、`currentPreset.test.ts`、`settings.presetMode.test.ts`。
- `settings.presetMode.test.ts` 里断言 `baibai_api_channels` 渠道对象**不含** `presetMode` 键——本地渠道共享存储同样要满足（预设模式走独立键）。

### D8 风险与前置决策

| 风险 | 说明 | 建议 |
|---|---|---|
| 酒馆助手硬依赖 | 未安装时预设模式直接报错，不静默降级 | 默认 `independent`，UI 明确提示 |
| 与本地「破限词跟随预设」（`stPreset.ts`）重叠 | `stPreset` 只取破限词文本；预设模式是整请求复用 ST 预设 | 两者并存：`stPreset` 留在独立模式，预设模式隐藏该选项 |
| 世界书扫描额外请求 | `buildPresetWorldInfoScanPrompts` 会多一次扫描 | 照上游口径，可关 |
| 本地 `client.ts` 已有 `ApiError` | 上游也用 `ApiError`（本地已有，复用即可） | 不新增类 |
| `patchLlmMessages` 缺失 | 请求历史会缺「实际发给 ST 的 messages」 | D2 先补 |

---

## 5. 模块 E：上游修复逐文件审查

### E1 方法

```powershell
# 单文件对照（a=上游，b=本地）
git diff --no-index -U3 "ST-BaiBai-Image-main\src\state\history.ts" "src\state\history.ts"
```

判据：

1. **纯修复**（本地没有对应实现、差异只涉及本地也有的函数）→ 吸收。
2. **依赖上游新结构**（`ComfyKind`、`NaiPreciseRef`、`apiPresets`、`comic`）→ 随 A/B/C/D 模块一起进。
3. **本地重写**（本地版本明显更大、结构不同）→ 跳过，只挑其中独立的小修复。

### E2 79 个共同文件分类

**随 A/B/C/D 一起进（新功能配套，不单独审）**

`state/settings.ts`、`api/client.ts`、`backends/nai.ts`、`autoTag/prompt.ts`、`autoTag/protocol.ts`、`autoTag/runner.ts`、`floor/storage.ts`、`floor/actionButton.ts`、`floor/collapseState.ts`、`floor/genState.ts`、`generate.ts`、`index.ts`、`NaiPanel.vue`、`characters/index.vue`、`settings/index.vue`、`NaiArtistLibrary.vue`、`ArtistTile.vue`、`artistPreview.ts`

> `backends/comfyTemplates.ts`、`backends/comfyui.ts`、`ComfyUIPanel.vue` 的差异主要是漫画方案，本轮暂不做，保持本地版本。

**纯修复候选（建议逐个看，逐个吸收）**

| 文件 | 上游/本地大小 | 优先看什么 |
|---|---|---|
| `src/st/imageTagRegex.ts` | 18.0K / 15.8K | 标签解析边界（残缺标签、多标签同行） |
| `src/st/context.ts` | 9.7K / 10.6K | `groups` 类型（A1 需要） |
| `src/st/images.ts` | 6.8K / 7.3K | 图片列举/上传边界 |
| `src/st/messageEdit.ts` | 6.3K / 5.6K | CAS 写回竞态 |
| `src/floor/hydrate.ts` | 17.7K / 17.6K | 自愈/重水合 |
| `src/floor/genQueue.ts` | 5.3K / 6.8K | 本地更大，只挑闸门修复 |
| `src/floor/promptEditor.ts` / `PromptEditor.vue` | 14.9K/18.9K vs 14.7K/19.0K | 编辑器细节 |
| `src/state/history.ts` | 11.3K / 10.5K | `patchLlmMessages`（D2 需要） |
| `src/backends/naiRateLimit.ts` | 12.2K / 12.1K | 429 退避口径 |
| `src/backends/size.ts` | 4.5K / 5.5K | 本地更大，只挑方向解析修复 |
| `src/generationMeta.ts` | 7.8K / 6.7K | 精准参考元数据（A3 需要） |
| `src/backends/chatu8Vibe.ts` | 17.1K / 17.1K | 智绘姬迁移细节 |
| `src/backends/vibeGroups.ts` / `vibeStore.ts` | 小差异 | 分组/存储修复 |
| `src/backends/naiArtistLib.ts` | 2.1K / 3.7K | 本地更大，只挑 `matchArtist` 修复 |
| `src/components/BbiCombo.vue` | 8.4K / 8.3K | 输入组件细节 |
| `src/floor/card.css` | 19.4K / 21.5K | 本地更大，只挑布局修复 |
| `src/pages/backend/index.vue` | 2.8K / 3.2K | 面板注册 |
| `src/pages/history/index.vue` | 18.2K / 18.3K | 请求历史展示 |
| `src/public/api.ts` / `types.ts` / `api.test.ts` | 小差异 | 公开接口字段（A 若加字段要同步） |
| `src/shims-vue.d.ts` | 150B / 225B | 类型声明 |

**测试文件（随对应功能一起拷，不单独审）**

`api/client.test.ts`、`autoTag/prompt.test.ts`、`autoTag/protocol.test.ts`、`backends/nai.test.ts`、`backends/naiArtistLib.test.ts`、`backends/naiRateLimit.test.ts`、`backends/comfyTemplates.test.ts`、`backends/vibeGroups.test.ts`、`backends/vibeStore.test.ts`、`floor/collapseState.test.ts`、`floor/genQueue.test.ts`、`floor/genState.test.ts`、`floor/storage.test.ts`、`generate.test.ts`、`generationMeta.test.ts`、`pages/gallery/index.test.ts`、`public/api.test.ts`、`state/history.test.ts`、`state/settings.comfyLibraries.test.ts`、`state/settings.naiArtistMigration.test.ts`、`state/settings.naiModelRetire.test.ts`、`state/settings.naiNegativeMigration.test.ts`、`state/settings.naiPlans.test.ts`、`state/settings.orientationDisplay.test.ts`、`state/settings.vibeMigration.test.ts`

**本地重写、不动**

`ComfyUIPanel.vue`（本地 44.9K vs 上游 69.7K）、`NaiPanel.vue` 的非精准参考区、`settings/index.vue` 的 ImgRouter/Latent/世界书链区、`Card.vue`（本地 36.3K vs 上游 33.4K）。

### E3 建议先审的 10 个

1. `src/st/imageTagRegex.ts`（所有 tag 解析的地基）
2. `src/st/context.ts`（A1 的 `groups` 类型）
3. `src/state/history.ts`（D2 的 `patchLlmMessages`）
4. `src/floor/hydrate.ts`（卡片自愈）
5. `src/floor/storage.ts`（选段 remap 之外的历史修复）
6. `src/backends/naiRateLimit.ts`（429 退避）
7. `src/backends/size.ts`（画幅方向）
8. `src/generationMeta.ts`（A3 元数据）
9. `src/public/api.ts` + `types.ts`（A 加字段后公开接口是否要跟）
10. `src/floor/genQueue.ts`（本地版更大，确认闸门口径没漂）

---

## 6. 执行顺序与验收

### 6.1 顺序

```
A（精准参考 + activeCard）
  → typecheck + test + build + 手工冒烟
B（选段）
  → typecheck + test + build + 手工冒烟
C（画师串选择器）
  → typecheck + build
D（预设模式）
  → typecheck + test + build + 手工冒烟（需要酒馆助手）
E（修复逐文件）
  → 每个文件单独 typecheck + test
```

### 6.2 每模块命令

```powershell
pnpm typecheck
pnpm test
pnpm build
```

`pnpm build` 会跑 `scripts/sync-version.mjs` 把 `package.json` 版本写进 `manifest.json`；版本号改动见 §7。

### 6.3 回归清单（每次 build 后）

- 楼层卡片正常水合、沉浸显示/显示大小仍生效。
- NAI 独立模式出图正常（站点库切换、方案切换、画师串、Vibe）。
- ImgRouter / Latent API 渠道出图正常。
- 世界书链出图正常。
- 自动 tag（含世界书链）正常。
- 公开接口 `globalThis.STBaiBaiImage.generate()` 正常。

---

## 7. 需要你拍板的点

| # | 决策 | 选项 | 我的建议 |
|---|---|---|---|
| 1 | 版本号 | 0.3.8 / 0.3.9 / 0.4.0 | 0.4.0（本地功能已远超 0.3.7，且这次是大功能合入） |
| 2 | 预设模式是否接受「酒馆助手」硬依赖 | 接受 / 只做当前预设不做指定预设 / 暂不做 | 接受；默认 `independent`，UI 明确提示 |
| 3 | 精准参考默认开关 | `usePreciseRefs` 默认 true / 默认 false | 默认 true（与上游一致），但新方案首次配置时才提示 |
| 4 | 上游修复吸收范围 | 全部 / 只吸收 E3 十个 / 逐个确认 | 先 E3 十个，其余按 diff 逐个确认 |
| 5 | 漫画方案 | 本轮不做 / 下轮做 | 本轮不做，B 模块给 `AutoTagProfile.comic` 留 `false` 占位，下轮零改动接入 |

---

## 8. 附：本地与上游的结构差异速查

| 维度 | 上游 0.3.9 | 本地 0.3.7 |
|---|---|---|
| NAI 参数归属 | 方案引用接入点（`endpointId`），`url/key` 由 `effectiveNai` 解出 | 站点库 + 活值镜像（`url/key` 恒等于当前站点） |
| NAI 方案 UI | NaiPanel 内「出图方案」区 | 独立 `NaiPlanLibrary.vue` |
| 画师串选择 | `NaiArtistPicker.vue` 独立弹窗 | 库页面内选择 |
| 后端 | webui / comfyui / nai | + imgrouter / latentapi |
| 提示词 | 上游默认文本 | 按三本世界书重写 |
| 自动 tag 请求 | 独立 / 当前预设 / 指定预设 | 独立（副渠道或主 API）+ 破限词跟随预设 |
| 漫画 | MOSS 漫画方案 | 无 |
| 精准参考 | 有 | 无 |
| 选段 | 有 | 无 |
| 世界书链 | 无 | 有 |
| 导入预设 | 无 | 有 |

---

## 9. 执行记录（2026-12-03）

### 9.1 已合入

| 模块 | 内容 | 状态 |
|---|---|---|
| A 精准参考 + activeCard | 新增 `activeCard.ts`、`preciseRefImage.ts`、`preciseRefResolve.ts`、`preciseRefStore.ts`、`NaiPreciseRefPanel.vue` + 4 个测试；`settings.ts` 加类型/字段/defaults/normalize/`effectiveNai`（`usePreciseRefs` 默认 **false**）；`nai.ts` 加 caps/`applyPreciseRefs`/参考图预加载/`buildNaiRequestInit`；`generationMeta.ts` 加 `preciseRefs`；`generate.ts` 解算注入；`index.ts` 挂 `bindActiveCardSync`；`NaiPanel` 精准参考折叠区 + `characters` 页角色卡参考区块 + `NaiPlanLibrary` 方案开关 | ✅ |
| B 选段 | 新增 `focusPlan.ts` + 测试、`SegmentPicker.vue`、`segmentPicker.ts`；`runner.ts` focus 分支（快照核对/分组/张数/`assignFocusImages`/`injectFocusedTags`）；`storage.remapSlotSeqs`；`collapseState.remapCollapsedSeqs`；`genState.hasActiveGenInSwipe`；`actionButton` 改选段入口；`requestFocusedFloorTags` | ✅ |
| C 画师串选择器 | 新增 `NaiArtistPicker.vue`（支持 `planId` 与 `v-model` 两种模式）；`NaiPlanLibrary` 方案编辑加「挑选」按钮；`settings.naiArtistFor` | ✅ |
| D 预设模式 | **独立开关** `settings.autoTag.presetMode`（默认 false，关着时现有链路一字不改）；新增 `api/presetClient.ts`（TH 适配层 + `requestViaPreset`，与 `api/client.ts` 完全隔离）；`presetMode.ts` 先看总开关；`settings.ts` 加 `apiPresets` + 共享存储 `baibai_api_preset_settings`；`prompt.ts` 加 `mode` 参数与 `buildPresetWorldInfoScanPrompts`；`runner.ts` 预设分支；设置页总开关 + 主 API/渠道模式选择 | ✅ |
| E 修复 | 吸收 `history.truncate` 首尾保留截断、`messageEdit` 函数式 extra（选段图片存储与正文同一次写回，原子）；其余 79 个文件逐个核对后**以本地为准跳过**（漫画相关、本地重写、注释差异） | ✅ |

### 9.2 未做（按你的决定）

- MOSS 漫画方案：不做，也没有给 `AutoTagProfile.comic` 占位。
- 上游「漫画/精准参考」相关的 Card/ComfyUI 面板改动：不做。

### 9.3 验证

- `vue-tsc --noEmit`：通过（0 错误）。
- `vitest run`：本机沙箱下 esbuild 子进程被拦（`spawn EPERM`），需要你本地跑。
- `vite build`：同上，需要你本地跑。

本地验证命令：

```powershell
cd D:\Download\ST-BaiBai-Image-main
.\node_modules\.bin\vitest.CMD run
.\node_modules\.bin\vite.CMD build
```

（若你本机装了 pnpm，直接 `pnpm test` / `pnpm build` 亦可。）

### 9.4 需要手工冒烟的点

1. NAI 精准参考：角色卡封面参考、全局参考、`matchName` 触发、V5 强度 5 / V4.5 夹 1、V4.5 与 Vibe 互斥、方案总开关关闭时整批不发。
2. 选段：相邻段落一组、不相邻各一组、旧图 seq 平移、正文变动快照校验、在途任务让路、取消/Esc。
3. 画师串挑选：方案编辑点「挑选」→ 选一张写回草稿 → 保存生效。
4. 预设模式：总开关关着时行为与之前完全一致；打开后（需酒馆助手）当前/指定预设生成 tag；未装酒馆助手时报错不降级。
5. 回归：ImgRouter / Latent API / 世界书链 / 沉浸显示 / 显示大小 / 公开接口。

---

## 10. 追加：tag 失败回退 + 两颗楼层按钮（2026-12-03）

### 10.1 新开关

`settings.autoTag.fallbackWorldbookImages`（默认 **true**，设置页「自动生成 tag」区可关）：

- 自动 tag 请求打光（所有渠道所有轮次失败）后，若本楼正文里已有 `image###…###` 生图词，
  直接按它转 `<bbi_image>` 卡片并出图，不再只弹错误。
- 只兜「生成失败」，不兜 `replace`（用户显式要新 tag 时拿旧生图词顶上等于骗人），
  也不兜单槽重写与选段。
- 关掉则失败只弹错误，等用户手动点楼层按钮。

### 10.2 楼层按钮（三颗）

`src/floor/actionButton.ts` 从一颗调色板扩成三颗，均只给 `isAiStoryMessage` 的剧情楼：

| 按钮 | class | 图标 | 行为 |
|---|---|---|---|
| 生成 tag | `bbi-tag-action` | `fa-palette` | 打开选段弹窗（原有行为） |
| 重新请求 | `bbi-tag-retry` | `fa-rotate` | 直接对本楼再请求一次 tag；已有 tag（含残缺）时先清掉重写，旧图留在历史 |
| 按世界书出图 | `bbi-tag-worldbook` | `fa-book-open` | 不请求副 API，直接读正文 `image###…###` 出图；**只在正文确实有生图词时出现** |

手动入口：`runner.requestWorldbookImage(floor)`（与自动兜底共用 `runWorldbookImages`）。

### 10.3 验证

- `vue-tsc --noEmit` 通过。
- 本地跑 `vitest run` / `vite build`。
- 冒烟：关掉副 API 渠道让 tag 必失败 → 正文有 `image###` 时自动出图；无生图词时只弹错误；
  楼层三颗按钮显隐与各自转圈；「重新请求」能救回卡断的楼层。


