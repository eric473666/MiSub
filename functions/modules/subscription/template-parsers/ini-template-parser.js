import { createUnifiedTemplateModel } from '../template-model.js';

function parseIniSections(templateText) {
    const lines = String(templateText || '').split(/\r?\n/);
    const sections = new Map();
    let currentSection = 'custom'; // Default to custom if no section headers are found

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith(';') || line.startsWith('#')) continue;

        const sectionMatch = line.match(/^\[(.+)]$/);
        if (sectionMatch) {
            currentSection = sectionMatch[1].trim().toLowerCase();
            if (!sections.has(currentSection)) sections.set(currentSection, []);
            continue;
        }

        if (!sections.has(currentSection)) sections.set(currentSection, []);
        sections.get(currentSection).push(rawLine);
    }

    return sections;
}

function parseGroupLine(line) {
    const parts = line.split('=');
    if (parts.length < 2) return null;

    const name = parts[0].trim();
    const bodyParts = parts.slice(1).join('=').split(',').map(part => part.trim()).filter(Boolean);
    if (bodyParts.length === 0) return null;

    const type = bodyParts[0];
    const members = [];
    const options = {};

    for (const part of bodyParts.slice(1)) {
        if (part.includes('=')) {
            const [key, value] = part.split(/=(.*)/, 2);
            options[key.trim()] = (value || '').trim();
        } else {
            members.push(part);
        }
    }

    return { name, type, members, options };
}

function parseRuleLine(line) {
    const parts = line.split(',').map(part => part.trim()).filter(Boolean);
    if (parts.length < 2) return null;

    return {
        type: parts[0].toLowerCase(),
        value: parts.length > 2 ? parts[1] : '',
        policy: parts.length > 2 ? parts[2] : parts[1],
        extras: parts.length > 3 ? parts.slice(3) : []
    };
}

function parseAclRuleSetLine(line) {
    const raw = line.replace(/^ruleset=/i, '');
    const parts = raw.split(',').map(part => part.trim());
    if (parts.length < 2) return null;

    const policy = parts[0];
    let source = parts[1] || '';
    
    // Clean up protocol prefixes like clash-classic:, surge:, etc.
    source = source.replace(/^(clash-classic|surge|quanx|loon|sing-box|singbox):/i, '');
    
    if (source.startsWith('[]')) {
        const inlineValue = parts.slice(1).join(',').slice(2);
        const inlineParts = inlineValue.split(',').map(part => part.trim()).filter(Boolean);
        const type = (inlineParts[0] || '').toLowerCase();
        return {
            type,
            value: inlineParts[1] || '',
            policy,
            source: 'inline',
            extras: inlineParts.slice(2)
        };
    }

    return {
        type: 'rule-set',
        value: source,
        policy,
        source: 'remote',
        extras: parts.slice(2).filter(Boolean)
    };
}

// Only opted-in Clash templates accept these extra fields. Never merge arbitrary
// key=value parts into the output (especially name, type, proxies or use).
function parseHealthOption(part, options) {
    const key = part.slice(0, part.indexOf('='));
    const value = part.slice(key.length + 1);
    if (key === 'lazy' || key === 'stash-smart') {
        if (/^(true|false)$/.test(value)) options[key] = value === 'true';
    } else if (key === 'timeout' || key === 'max-failed-times') {
        if (/^[1-9]\d{0,5}$/.test(value)) options[key] = Number(value);
    } else if (key === 'expected-status') {
        if (/^[1-5]\d{2}$/.test(value)) options[key] = value;
    } else if ((key === 'stash-priority' || key === 'mihomo-first') && value) {
        options[key] = value;
    }
}

function parseAclProxyGroupLine(line, adaptive) {
    const raw = line.replace(/^custom_proxy_group=/i, '');
    const parts = raw.split('`').map(part => part.trim()).filter(Boolean);
    if (parts.length < 2) return null;

    const name = parts[0];
    const type = parts[1];
    const members = [];
    const filters = [];
    const options = {};

    for (const part of parts.slice(2)) {
        if (part.startsWith('[]')) {
            members.push(part.slice(2));
            continue;
        }
        if (/^https?:\/\//i.test(part)) {
            options.url = part;
            continue;
        }
        if (adaptive && /^[a-z-]+=/.test(part)) {
            parseHealthOption(part, options);
            continue;
        }
        // 支持纯数字或带逗号的数字序列（如 300 或 300,,50）
        if (/^\d+(?:,\s*\d*)*$/.test(part)) {
            const nums = part.split(',').map(s => s.trim()).filter(Boolean).map(Number);
            if (nums.length > 0) {
                if (!options.interval) options.interval = nums[0];
                if (nums.length > 1 && !options.tolerance) options.tolerance = nums[1];
            }
            continue;
        }
        // 支持 ACL4SSR 正则过滤器，如 .* 或 (HK|TW|SG)
        if (part === '.*' || (part.startsWith('(') && part.endsWith(')'))) {
            const filterValue = part === '.*' ? '.*' : part.slice(1, -1);
            filters.push(filterValue);
            continue;
        }
        if (part === ',') continue;
        
        // 兜底：如果既不是特殊的 [] 开头也不是已知格式，尝试作为成员或正则识别
        if (part && !part.includes('=')) {
            // 如果包含正则特殊字符，视为过滤器
            if (/[*+[\]?|]/.test(part)) {
                filters.push(part);
            } else {
                members.push(part);
            }
        }
    }

    return { name, type, members, filters, options };
}

export function parseIniTemplate(templateText, options = {}) {
    const sections = parseIniSections(templateText);
    const aclCustomLines = sections.get('custom') || [];
    const adaptive = (options.targetFormat || 'clash') === 'clash'
        && aclCustomLines.some(line => /^misub_adaptive\s*=\s*true$/i.test(line));
    const parsedAclGroups = aclCustomLines
        .filter(line => /^custom_proxy_group=/i.test(line.trim()))
        .map(line => parseAclProxyGroupLine(line, adaptive))
        .filter(Boolean);
    const parsedAclRules = aclCustomLines
        .filter(line => /^ruleset=/i.test(line.trim()))
        .map(parseAclRuleSetLine)
        .filter(Boolean);

    const groups = (sections.get('proxy group') || [])
        .map(parseGroupLine)
        .filter(Boolean)
        .concat(parsedAclGroups);
    const rules = (sections.get('rule') || [])
        .map(parseRuleLine)
        .filter(Boolean)
        .concat(parsedAclRules);

    return createUnifiedTemplateModel({
        meta: {
            name: options.fileName || 'MiSub',
            source: 'ini',
            target: options.targetFormat || 'clash',
            // Explicit templates own their group list. Keep auto-regions for existing INI files.
            ruleLevel: aclCustomLines.some(line => /^misub_auto_groups\s*=\s*false$/i.test(line))
                ? 'base'
                : options.ruleLevel || 'std',
            isMeta: Boolean(options.isMeta)
        },
        extras: adaptive ? { adaptive: true } : {},
        proxies: options.proxies || [],
        groups,
        rules,
        settings: {
            managedConfigUrl: options.managedConfigUrl || '',
            interval: options.interval || 86400,
            skipCertVerify: Boolean(options.skipCertVerify),
            enableUdp: Boolean(options.enableUdp)
        }
    });
}
