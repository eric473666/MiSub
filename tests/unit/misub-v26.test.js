import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import yaml from 'js-yaml';
import { renderClashFromIniTemplate } from '../../functions/modules/subscription/template-pipeline.js';
import { previewClashTemplate, buildManagedConfigUrl } from '../../functions/modules/subscription/main-handler.js';

const ini = fs.readFileSync('public/misub-custom-clash-26.ini', 'utf8');
const old = fs.readFileSync('public/misub-custom-clash-25.ini', 'utf8');
const sg = '🇸🇬 手动节点 - SG-Neburst';
const dm = '🇺🇸 手动节点 - US-LAX-DMIT';
const la = '🇺🇸 手动节点 - US-LAX-Neburst';
const names = [dm, la, sg, 'Other-SG-Neburst', 'USCOX1-via-DMIT'];
const daily = '⚡ 日常优选';
const ai = '🛡 AI 故障转移';
const us = '🇺🇸 美国线路';
const sample = 'https://example.org/profiles/sample?clash&v26=1';
const render = (userAgent, nodes = names, managedConfigUrl = sample, template = ini) => {
    const proxies = nodes.map(name => ({ name, type: 'http', server: '192.0.2.1', port: 443 }));
    const body = renderClashFromIniTemplate(template, { userAgent, proxies, managedConfigUrl });
    expect(body).not.toMatch(/stash-smart:|stash-priority:|mihomo-first:/);
    const result = yaml.load(body);
    const groups = Object.fromEntries(result['proxy-groups'].map(g => [g.name, g]));
    return { ...result, groups };
};

describe('V26 per-client policy', () => {
    it.each(['mihomo/1.19.34', 'Nikki', 'curl/8.7.1'])('keeps real probes and typed values for %s', ua => {
        const { groups, proxies } = render(ua);
        expect(groups[daily]).toMatchObject({
            type: 'url-test', proxies: [la, sg, dm], interval: 20, tolerance: 50
        });
        for (const group of [daily, ai, us]) {
            expect(groups[group]).toMatchObject({
                lazy: true, timeout: 3000, 'max-failed-times': 2, 'expected-status': '204',
                url: 'https://www.gstatic.com/generate_204'
            });
        }
        expect(proxies.every(p => !('benchmark-timeout' in p))).toBe(true);
    });

    it.each(['Stash/5.1.0', 'Stash Mac/5.1.2 CFNetwork/1.0', 'Stash/6.0'])('sends Smart only to capable %s', ua => {
        const { groups, proxies } = render(ua);
        expect(groups[daily]).toEqual({
            name: daily, type: 'smart', proxies: [sg, dm, la], 'policy-priority': 'SG-Neburst|Neburst-SG:0.90'
        });
        expect(groups['🚀 日常线路'].interval).toBe(-1);
        expect(proxies[0]['benchmark-timeout']).toBe(3);
        expect(proxies[3]['benchmark-timeout']).toBeUndefined();
        expect(groups[ai]['max-failed-times']).toBeUndefined();
    });

    it.each(['Stash/3.3.3', 'Stash/5.0.9', 'Stash/1152 CFNetwork/1.0', 'Stash'])('defaults to url-test for %s', ua => {
        const { groups, proxies } = render(ua);
        expect(groups[daily]).toEqual({
            name: daily, type: 'url-test', proxies: [sg, dm, la], url: 'https://www.gstatic.com/generate_204',
            lazy: true, interval: 20, tolerance: 50
        });
        expect(proxies[0]['benchmark-url']).toBe(groups[daily].url);
        expect(proxies[0]['benchmark-timeout']).toBe(3);
    });

    it('allows a versionless Stash client to opt in without upgrading explicit old versions', () => {
        const smart = sample + '&client=stash-smart';
        expect(render('Stash/1152', names, smart).groups[daily].type).toBe('smart');
        expect(render('Stash/3.3.3', names, smart).groups[daily].type).toBe('url-test');
        expect(render('Stash/5.1.1', names, sample + '&client=stash').groups[daily].type).toBe('url-test');
    });

    it.each(['Stash/3.3.3', 'Stash/5.1.0', 'mihomo'])('preserves V25 routing and isolates AI and downloads for %s', ua => {
        const cfg = render(ua);
        const prev = render(ua, names, sample, old);
        expect(prev.groups['🔄 故障转移'].interval).toBe(300);
        expect(prev.groups['🔄 故障转移'].lazy).toBeUndefined();
        expect(prev.proxies[0]['benchmark-url']).toBeUndefined();
        expect(cfg.rules).toEqual(prev.rules.map(r => r.replace('🚀 日常代理', '🚀 日常线路')
            .replace('🤖 AI 服务', '🤖 AI 稳定出口').replace('📥 大流量下载', '📥 下载线路')));
        expect(cfg['rule-providers']).toEqual(prev['rule-providers']);
        const {groups} = cfg;
        expect(groups[ai]).toMatchObject({type:'fallback', proxies:[dm, la, sg], interval:60, lazy:true});
        expect(groups[us]).toMatchObject({type:'fallback', proxies:[dm, la], interval:90, lazy:true});
        expect(groups['🚀 日常线路'].proxies[0]).toBe(daily);
        expect(groups['🤖 AI 稳定出口'].proxies[0]).toBe(ai);
        expect(groups['📥 下载线路'].proxies[0]).toBe(us);
        expect(groups['🇸🇬 新加坡服务'].proxies.slice(0,2)).toEqual([sg, 'DIRECT']);
        for (const group of ['🛠 开发服务', '🎬 海外媒体', '🐟 漏网之鱼']) {
            expect(groups[group].proxies[0]).toBe('🚀 日常线路');
        }
    });

    it('supports old aliases, missing candidates and no orphaned references', () => {
        const alias = render('mihomo', ['Neburst-SG', 'LA-DMIT']).groups;
        expect(alias[ai].proxies).toEqual(['LA-DMIT','Neburst-SG']);
        for (const nodes of [[sg], [dm], [la], [sg,la], [dm,la], [sg,dm], names]) {
            const {groups, rules} = render('Stash/5.1.0', nodes);
            const valid = new Set([...nodes, ...Object.keys(groups), 'REJECT', 'DIRECT']);
            for (const g of Object.values(groups)) {
                expect(g.proxies.length).toBeGreaterThan(0);
                expect(g.proxies.every(n => valid.has(n))).toBe(true);
            }
            expect(rules.every(r => valid.has(r.replace(/,no-resolve$/, '').split(',').at(-1)))).toBe(true);
        }
    });

    it('limits preview to a fixed same-origin V25 sibling without passing credentials', () => {
        const req = new URL(sample);
        const base = 'https://example.org/misub-custom-clash-25.ini?rev=test';
        expect(previewClashTemplate(base, req)).toBe('https://example.org/misub-custom-clash-26.ini');
        expect(previewClashTemplate(base, new URL('https://example.org/profiles/sample?clash'))).toBe(base);
        for (const t of ['', 'builtin:x', 'https://other.org/misub-custom-clash-25.ini', 'https://example.org/other.ini']) {
            expect(previewClashTemplate(t, req)).toBe(t);
        }
        expect(buildManagedConfigUrl(sample + '&refresh=1&client=stash-smart')).toBe(sample.replace('?clash&','?clash=&')+'&client=stash-smart');
    });
});
