import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Latent 原生 API 配置库的存量迁移与镜像。
 *
 * 关键点:
 * 1. 老配置没有 profiles 键 → 平铺字段折成唯一一套「默认配置」;
 * 2. profiles 恒非空;activeProfileId 悬空回落第一条;
 * 3. 切配置一次性刷新平铺镜像(出图侧仍读镜像);
 * 4. spec/thinking 留空 = 回落设置页全局(本文件只锁存储,回落链在 prompt.ts)。
 */

const mocks = vi.hoisted(() => ({
  context: null as Record<string, any> | null,
}));

vi.mock('@/st/context', () => ({
  getContext: () => mocks.context,
}));

async function hydrate(stored: Record<string, unknown>) {
  mocks.context = {
    extensionSettings: { baibai_image: stored },
    saveSettingsDebounced: vi.fn(),
  };
  const mod = await import('@/state/settings');
  await mod.hydrateSettings();
  return mod;
}

describe('Latent 配置库迁移', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('toastr', { info: vi.fn(), success: vi.fn(), error: vi.fn() });
    vi.stubGlobal('window', { addEventListener: vi.fn(), dispatchEvent: vi.fn() });
  });

  it('老配置没有 profiles → 平铺字段折成「默认配置」,旧枚举回落新接口值', async () => {
    const { settings } = await hydrate({
      latentApi: {
        url: 'https://latent.moe',
        key: 'k',
        positivePrefix: 'my prefix',
        negativePrompt: 'my negative',
        steps: 10,
        sampler: 'res_multistep',
        scheduler: 'beta',
        seed: 42,
        naturalLanguage: false,
        orientationLock: 'square',
      },
    });
    expect(settings.latentApi.profiles).toHaveLength(1);
    expect(settings.latentApi.profiles[0].name).toBe('默认配置');
    expect(settings.latentApi.profiles[0].artStyle).toBe('anime');
    expect(settings.latentApi.profiles[0].customArtStyle).toBe('');
    expect(settings.latentApi.profiles[0].positivePrefix).toBe('my prefix');
    expect(settings.latentApi.profiles[0].negativePrompt).toBe('my negative');
    expect(settings.latentApi.profiles[0].steps).toBe(8);
    expect(settings.latentApi.profiles[0].sampler).toBe('euler');
    expect(settings.latentApi.profiles[0].scheduler).toBe('moss');
    expect(settings.latentApi.profiles[0].seed).toBe(42);
    expect(settings.latentApi.profiles[0].naturalLanguage).toBe(false);
    expect(settings.latentApi.profiles[0].forcedNsfw).toBe(true);
    expect(settings.latentApi.profiles[0].orientationLock).toBe('square');
    expect(settings.latentApi.activeProfileId).toBe(settings.latentApi.profiles[0].id);
  });

  it('新默认值:动漫四选一、MOSS 步数/采样器/调度器、无负面词、强制 NSFW 开', async () => {
    const { settings, LATENT_API_ART_STYLES, latentArtStylePrefix } = await hydrate({});
    const profile = settings.latentApi.profiles[0];
    expect(profile.artStyle).toBe('anime');
    expect(profile.customArtStyle).toBe('');
    expect(profile.positivePrefix).toBe(LATENT_API_ART_STYLES[0].prefix);
    expect(profile.negativePrompt).toBe('');
    expect(profile.steps).toBe(4);
    expect(profile.sampler).toBe('euler');
    expect(profile.scheduler).toBe('moss');
    expect(profile.forcedNsfw).toBe(true);
    expect(latentArtStylePrefix('custom')).toBe('');
  });

  it('旧默认质量前缀/负面词迁移为画风句;预设 artStyle 各自同步前缀,手调前缀保留', async () => {
    const { settings, LATENT_API_ART_STYLES } = await hydrate({
      latentApi: {
        profiles: [
          {
            id: 'lap_old',
            name: '旧默认',
            positivePrefix: 'masterpiece, best quality, score_7',
            negativePrompt:
              'worst quality, low quality, score_1, score_2, score_3, artist name, blurry, jpeg artifacts, chromatic aberration',
            steps: 12,
            sampler: 'res_multistep',
            scheduler: 'beta',
          },
          { id: 'lap_3d', name: '3D', artStyle: '3d', steps: 7 },
          {
            id: 'lap_real',
            name: '真人',
            artStyle: 'realistic',
            positivePrefix: '自定义前缀，',
            negativePrompt: 'custom negative',
          },
        ],
        activeProfileId: 'lap_old',
      },
    });
    const [oldDefault, threeD, realistic] = settings.latentApi.profiles;
    expect(oldDefault.artStyle).toBe('anime');
    expect(oldDefault.positivePrefix).toBe(LATENT_API_ART_STYLES[0].prefix);
    expect(oldDefault.negativePrompt).toBe('');
    expect(oldDefault.steps).toBe(8);
    expect(oldDefault.sampler).toBe('euler');
    expect(oldDefault.scheduler).toBe('moss');
    expect(threeD.artStyle).toBe('3d');
    expect(threeD.positivePrefix).toBe(LATENT_API_ART_STYLES[1].prefix);
    expect(threeD.steps).toBe(7);
    expect(realistic.artStyle).toBe('realistic');
    expect(realistic.positivePrefix).toBe('自定义前缀，');
    expect(realistic.negativePrompt).toBe('custom negative');
    expect(LATENT_API_ART_STYLES.map(item => item.value)).toEqual(['anime', '3d', 'realistic', 'custom']);
  });

  it('自定义画风：使用 customArtStyle 作为前缀，切到预设后仍保留，失效时回落动漫', async () => {
    const { settings, LATENT_API_ART_STYLES } = await hydrate({
      latentApi: {
        profiles: [
          {
            id: 'lap_custom',
            name: '自定义',
            artStyle: 'custom',
            customArtStyle: '水彩手绘质感，柔和晕染与细腻铅笔线稿。',
            positivePrefix: '这条旧前缀会被自定义画风句替换。',
            forcedNsfw: false,
          },
          {
            id: 'lap_custom_prefix',
            name: '旧手调前缀转自定义',
            artStyle: 'custom',
            positivePrefix: '像素画质感，有限调色板。',
          },
          {
            id: 'lap_custom_empty',
            name: '空自定义',
            artStyle: 'custom',
            customArtStyle: '   ',
            positivePrefix: '',
          },
          {
            id: 'lap_saved_custom',
            name: '预设保留自定义',
            artStyle: '3d',
            customArtStyle: '水彩手绘质感，柔和晕染与细腻铅笔线稿。',
          },
          {
            id: 'lap_custom_salvaged',
            name: '预设带无效自定义',
            artStyle: 'realistic',
            customArtStyle: '   ',
          },
        ],
      },
    });
    const [custom, customFromPrefix, customEmpty, savedCustom, savedEmpty] = settings.latentApi.profiles;
    expect(custom.artStyle).toBe('custom');
    expect(custom.customArtStyle).toBe('水彩手绘质感，柔和晕染与细腻铅笔线稿。');
    expect(custom.positivePrefix).toBe('水彩手绘质感，柔和晕染与细腻铅笔线稿。');
    expect(custom.forcedNsfw).toBe(false);
    expect(customFromPrefix.artStyle).toBe('custom');
    expect(customFromPrefix.customArtStyle).toBe('像素画质感，有限调色板。');
    expect(customFromPrefix.positivePrefix).toBe('像素画质感，有限调色板。');
    expect(customEmpty.artStyle).toBe('anime');
    expect(customEmpty.customArtStyle).toBe('   ');
    expect(customEmpty.positivePrefix).toBe(LATENT_API_ART_STYLES[0].prefix);
    expect(savedCustom.artStyle).toBe('3d');
    expect(savedCustom.customArtStyle).toBe('水彩手绘质感，柔和晕染与细腻铅笔线稿。');
    expect(savedCustom.positivePrefix).toBe(LATENT_API_ART_STYLES[1].prefix);
    expect(savedEmpty.artStyle).toBe('realistic');
    expect(savedEmpty.positivePrefix).toBe(LATENT_API_ART_STYLES[2].prefix);
  });

  it('强制 NSFW 字段逐配置保存；缺省按开迁移，脏值回落开', async () => {
    const { settings } = await hydrate({
      latentApi: {
        profiles: [
          { id: 'lap_on', name: '开', forcedNsfw: true },
          { id: 'lap_off', name: '关', forcedNsfw: false },
          { id: 'lap_missing', name: '缺省' },
          { id: 'lap_bad', name: '脏值', forcedNsfw: 'false' },
        ],
      },
    });
    expect(settings.latentApi.profiles.map(profile => profile.forcedNsfw)).toEqual([
      true,
      false,
      true,
      true,
    ]);
  });

  it('profiles 是空数组(脏数据)→ 补一条,不抛', async () => {
    const { settings } = await hydrate({ latentApi: { profiles: [] } });
    expect(settings.latentApi.profiles).toHaveLength(1);
  });

  it('activeProfileId 悬空 → 回落第一条', async () => {
    const { settings } = await hydrate({
      latentApi: {
        profiles: [
          { id: 'lap_a', name: 'A', steps: 8 },
          { id: 'lap_b', name: 'B', steps: 12 },
        ],
        activeProfileId: 'lap_gone',
      },
    });
    expect(settings.latentApi.activeProfileId).toBe('lap_a');
  });

  it('切配置刷新平铺镜像', async () => {
    const { settings, setActiveLatentApiProfile } = await hydrate({
      latentApi: {
        profiles: [
          { id: 'lap_a', name: 'A', positivePrefix: 'pa', steps: 8, sampler: 'euler' },
          { id: 'lap_b', name: 'B', positivePrefix: 'pb', steps: 4, sampler: 'euler' },
        ],
        activeProfileId: 'lap_a',
      },
    });
    expect(settings.latentApi.positivePrefix).toBe('pa');
    expect(settings.latentApi.steps).toBe(8);
    setActiveLatentApiProfile('lap_b');
    expect(settings.latentApi.positivePrefix).toBe('pb');
    expect(settings.latentApi.steps).toBe(4);
    expect(settings.latentApi.sampler).toBe('euler');
  });

  it('配置的 spec/thinking 留空,预览图路径保留', async () => {
    const { settings } = await hydrate({
      latentApi: {
        profiles: [
          {
            id: 'lap_a',
            name: 'A',
            spec: '',
            thinking: '',
            previewPath: '/user/images/柏宝绘_Latent配置/lap_a.jpg',
          },
        ],
        activeProfileId: 'lap_a',
      },
    });
    expect(settings.latentApi.profiles[0].spec).toBe('');
    expect(settings.latentApi.profiles[0].thinking).toBe('');
    expect(settings.latentApi.profiles[0].previewPath).toBe('/user/images/柏宝绘_Latent配置/lap_a.jpg');
  });

  it('预览图路径是脏数据 → 视为无预览', async () => {
    const { settings } = await hydrate({
      latentApi: {
        profiles: [{ id: 'lap_a', name: 'A', previewPath: 42 }],
        activeProfileId: 'lap_a',
      },
    });
    expect(settings.latentApi.profiles[0].previewPath).toBeUndefined();
  });

  it('latentApiProfileToConn 保留 url/key,其余字段取自配置', async () => {
    const { settings, latentApiProfileToConn } = await hydrate({
      latentApi: {
        url: 'https://latent.moe',
        key: 'k',
        profiles: [{ id: 'lap_a', name: 'A', positivePrefix: 'px', steps: 7, sampler: 'euler' }],
        activeProfileId: 'lap_a',
      },
    });
    const conn = latentApiProfileToConn(settings.latentApi.profiles[0]);
    expect(conn.url).toBe('https://latent.moe');
    expect(conn.key).toBe('k');
    expect(conn.positivePrefix).toBe('px');
    expect(conn.steps).toBe(7);
  });
});
