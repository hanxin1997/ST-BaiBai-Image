import { describe, expect, it } from 'vitest';

import { LATENT_API_MODEL, latentApiPrompt } from '@/backends/latentApi';
import { LATENT_API_ART_STYLES } from '@/state/settings';

describe('Latent 原生 API（MOSS-Image）提示词组装', () => {
  const anime = LATENT_API_ART_STYLES[0].prefix;

  it('模型名与提示词上限跟随最新接口文档', () => {
    expect(LATENT_API_MODEL).toBe('MOSS-Image');
  });

  it('画风句开头 + 中文自然语言主体 + 去重后的英文标签补充,不再出现 Anima 包装', () => {
    const prompt = latentApiPrompt(
      { positivePrefix: anime },
      {
        prompt: 'nsfw, 1girl, solo, classroom, sunset, 1girl',
        nl: '一位银发女孩坐在窗边，侧身回望。',
        characters: [
          {
            name: '小雪',
            tag: 'girl, 小雪 (original), long silver hair, red eyes, source#leaning forward, red eyes',
            nl: '',
          },
        ],
      },
    );
    expect(prompt.startsWith(anime)).toBe(true);
    expect(prompt).toContain('一位银发女孩坐在窗边，侧身回望。');
    expect(prompt).toContain('nsfw, 1girl, solo, classroom, sunset');
    expect(prompt).toContain('girl, 小雪 (original), long silver hair, red eyes, leaning forward');
    expect(prompt).not.toContain('Scene:');
    expect(prompt).not.toContain('Char1:');
    expect(prompt).not.toContain('Description:');
    expect(prompt).not.toContain('source#');
    expect(prompt.match(/red eyes/gi)).toHaveLength(1);
    expect(prompt.match(/1girl/gi)).toHaveLength(1);
  });

  it('画风句已有句末标点时不重复追加', () => {
    const prompt = latentApiPrompt(
      { positivePrefix: '日系动画插画风格，带有彩色线稿与分层赛璐璐阴影。' },
      { prompt: 'nsfw, 1girl', nl: '一位女孩站在窗边。', characters: [] },
    );
    expect(prompt.startsWith('日系动画插画风格，带有彩色线稿与分层赛璐璐阴影。一位女孩站在窗边。')).toBe(true);
    expect(prompt).not.toContain('。。');
  });

  it('关闭自然语言时输出画风句 + 标签串', () => {
    const prompt = latentApiPrompt(
      { positivePrefix: anime.replace(/。$/, '') },
      { prompt: 'nsfw, 1girl', nl: '', characters: [] },
    );
    expect(prompt).toBe(`${anime} nsfw, 1girl`);
  });

  it('旧数据带角色 nl 时接在 Base nl 后面', () => {
    const prompt = latentApiPrompt(
      { positivePrefix: anime },
      {
        prompt: 'nsfw, 1girl',
        nl: '一位女孩坐在床边。',
        characters: [{ name: '小雪', tag: 'girl, white dress', nl: 'She looks back over her shoulder.' }],
      },
    );
    expect(prompt).toContain('一位女孩坐在床边。 She looks back over her shoulder.');
  });

  it('自定义画风句原样作为前缀；空前缀时直接输出画面内容', () => {
    const custom = '水彩手绘质感，柔和晕染与细腻铅笔线稿。';
    const withCustom = latentApiPrompt(
      { positivePrefix: custom },
      { prompt: 'general, 1girl', nl: '一位女孩站在窗边。', characters: [] },
    );
    expect(withCustom.startsWith(custom)).toBe(true);
    expect(withCustom).toContain('一位女孩站在窗边。');
    expect(withCustom).toContain('general, 1girl');

    const withoutPrefix = latentApiPrompt(
      { positivePrefix: '' },
      { prompt: 'general, 1girl', nl: '一位女孩站在窗边。', characters: [] },
    );
    expect(withoutPrefix).toBe('一位女孩站在窗边。 general, 1girl');
  });
});
