// Only used by templates with misub_adaptive=true. A build number alone (e.g.
// Stash/1152) does not identify the app version. Never infer Smart from it.
export function adaptiveClient({ userAgent = '', managedConfigUrl = '' }) {
    let hint;
    try {
        hint = new URL(managedConfigUrl).searchParams.get('client');
    } catch {
        // Offline rendering can omit the subscription URL.
    }
    const match = /\bStash(?:[ -]?(?:Mac|iOS|tvOS|Desktop))?[\s/]+v?(\d{1,2})\.(\d+)\b/i.exec(userAgent);
    const supportsSmart = match && (+match[1] > 5 || (+match[1] === 5 && +match[2] >= 1));
    const stash = /stash/i.test(userAgent) || hint === 'stash' || hint === 'stash-smart';
    return {
        stash,
        smart: stash && hint !== 'stash' && (match ? supportsSmart : hint === 'stash-smart')
    };
}

export function applyAdaptivePolicy(config, client) {
    const checks = new Map();
    const nodes = new Set(config.proxies.map(p => p.name));
    for (const group of config['proxy-groups']) {
        const smart = group['stash-smart'];
        const priority = group['stash-priority'];
        const first = group['mihomo-first'];
        delete group['mihomo-first'];
        delete group['stash-smart'];
        delete group['stash-priority'];
        if (!client.stash) {
            // Only reorder the test pool. Fallback order and manual menus stay intact.
            if (first && group.type === 'url-test') {
                const i = group.proxies.findIndex(name => name === first || name.endsWith(' ' + first));
                if (i > 0) group.proxies.unshift(...group.proxies.splice(i, 1));
            }
            continue;
        }

        if (group.type === 'select') {
            // Avoid recursive periodic tests from every parent selector.
            if (client.smart) group.interval = -1;
            else group.lazy = true;
            continue;
        }
        if (group.type !== 'url-test' && group.type !== 'fallback') continue;

        // Stash shares one benchmark per real proxy. First declaration wins.
        for (const name of group.proxies) {
            if (!nodes.has(name) || checks.has(name)) continue;
            const benchmark = {};
            if (group.url) benchmark['benchmark-url'] = group.url;
            if (group.timeout) benchmark['benchmark-timeout'] = Math.ceil(group.timeout / 1000);
            checks.set(name, benchmark);
        }
        delete group.timeout;
        delete group['max-failed-times'];
        delete group['expected-status'];
        if (smart && client.smart && group.type === 'url-test'
            && group.proxies.length && group.proxies.every(name => nodes.has(name))) {
            group.type = 'smart';
            if (priority) group['policy-priority'] = priority;
            delete group.url;
            delete group.interval;
            delete group.lazy;
            delete group.tolerance;
        }
    }
    if (client.stash) {
        config.proxies = config.proxies.map(p => checks.has(p.name) ? { ...checks.get(p.name), ...p } : p);
    }
}
