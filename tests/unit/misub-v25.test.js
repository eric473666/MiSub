import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import yaml from 'js-yaml';
import { renderClashFromIniTemplate } from '../../functions/modules/subscription/template-pipeline.js';
import { urlToClashProxy } from '../../functions/utils/url-to-clash.js';
import { convertClashProxyToUrl } from '../../functions/utils/clash-to-url.js';

const ini = fs.readFileSync('public/misub-custom-clash-25.ini', 'utf8');
const sg = '🇸🇬 手动节点 - SG-Neburst';
const dmit = '🇺🇸 手动节点 - US-LAX-DMIT';
const lax = '🇺🇸 手动节点 - US-LAX-Neburst';
const flag = 'support-x25519mlkem768';
// Reserved address and dummy values. This test never connects to a network.
const link = (name, suffix = '') => 'vless://00000000-0000-4000-8000-000000000001@192.0.2.1:443?security=reality&pbk=example&sid=0123&sni=example.com&fp=chrome&flow=xtls-rprx-vision' + suffix + '#' + encodeURIComponent(name);
function render(names, userAgent = 'Mihomo') {
    const nodeList = names.map(name => link(name, name === lax ? '&' + flag + '=true' : '')).join('\n');
    const result = yaml.load(renderClashFromIniTemplate(ini, { nodeList, userAgent }));
    const groups = Object.fromEntries(result['proxy-groups'].map(g => [g.name, g]));
    return { ...result, groups };
}

describe('MiSub three-node profile', () => {
    it.each([['true',true],['1',true],['false',false],['0',false],['invalid',undefined],['',undefined]])('round-trips explicit option %s', (value, expected) => {
        const proxy = urlToClashProxy(link(lax, value ? '&' + flag + '=' + value : ''));
        expect(proxy['reality-opts'][flag]).toBe(expected);
        const url = convertClashProxyToUrl(proxy);
        expect(urlToClashProxy(url)['reality-opts'][flag]).toBe(expected);
        if (expected === undefined) expect(url).not.toContain(flag);
    });
    it.each(['Stash/3', 'Mihomo'])('renders the same groups in %s', userAgent => {
        const { groups, proxies, rules } = render([lax, sg, 'HK-VMISS', 'USCOX1-via-DMIT', 'Test-US-LAX-DMIT', dmit], userAgent);
        expect(Object.keys(groups)).toHaveLength(10);
        expect(groups['🔄 故障转移']).toMatchObject({type:'fallback', proxies:[dmit,sg,lax], interval:300});
        expect(groups['🇺🇸 美国线路'].proxies).toEqual([dmit,lax]);
        expect(groups['🚀 日常代理'].proxies[0]).toBe('🔄 故障转移');
        expect(groups['🤖 AI 服务']).toMatchObject({type:'select', proxies:[dmit,lax,sg]});
        expect(groups['📥 大流量下载'].proxies).toEqual([dmit,lax,sg]);
        expect(groups['🇸🇬 新加坡服务'].proxies.slice(0,2)).toEqual([sg,'DIRECT']);
        for (const name of ['🛠 开发服务','🎬 海外媒体','🐟 漏网之鱼']) {
            expect(groups[name].proxies[0]).toBe('🚀 日常代理');
        }
        expect(proxies.find(p => p.name === lax)['reality-opts'][flag]).toBe(true);
        expect(proxies.find(p => p.name === sg)['reality-opts'][flag]).toBeUndefined();
        expect(rules.at(-1)).toEqual('MATCH,🐟 漏网之鱼');
    });
    it('handles aliases, absent nodes and the previous two-node subscription', () => {
        const { groups } = render(['Neburst-SG','LA-DMIT']);
        expect(groups['🔄 故障转移'].proxies).toEqual(['🇱🇦 LA-DMIT','🇸🇬 Neburst-SG']);
        expect(groups['🇸🇬 新加坡服务'].proxies[0]).toBe('🇸🇬 Neburst-SG');
        expect(render([sg]).groups['🇺🇸 美国线路']).toBeUndefined();
        expect(render([dmit,lax]).groups['🇸🇬 新加坡服务'].proxies[0]).toBe('DIRECT');
        expect(render([sg,lax]).groups['🤖 AI 服务'].proxies[0]).toBe(lax);
    });
    it('orders application and asset rules before broad domain rules', () => {
        const { rules } = render([sg,dmit,lax]);
        const first = host => rules.find(line => {
            const [kind,domain] = line.split(',');
            return (kind === 'DOMAIN' && host === domain) || (kind === 'DOMAIN-SUFFIX' && (host === domain || host.endsWith('.' + domain)));
        })?.split(',')[2];
        for (const host of ['chatgpt.com','auth.openai.com','cdn.oaistatic.com','files.oaiusercontent.com','copilot.github.com','api.githubcopilot.com']) expect(first(host)).toBe('🤖 AI 服务');
        for (const host of ['release-assets.githubusercontent.com','download.geofabrik.de','cdn-lfs.hf.co','download.blender.org','drive.usercontent.google.com']) expect(first(host)).toBe('📥 大流量下载');
        for (const host of ['github.com','raw.githubusercontent.com','huggingface.co','cesium.com']) expect(first(host)).toBe('🛠 开发服务');
        expect(first('portal.ntu.edu.sg')).toBe('🇸🇬 新加坡服务');
        expect(first('homeassistant.local')).toBe('DIRECT');
        expect(first('mirrors.aliyun.com')).toBe('DIRECT');
        expect(first('www.googlevideo.com')).toBe('🎬 海外媒体');
        expect(first('shared.cloudfront.net')).toBeUndefined();
    });
});
