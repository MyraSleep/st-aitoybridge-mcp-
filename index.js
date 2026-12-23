(() => {
    const EXT_NAME = 'ai_toy_bridge_mcp';
    const DEFAULT_SETTINGS = {
        enabled: true,
        endpoint: 'https://aitoy.funnysaltyfish.fun/mcp',
        token: '',
        showToast: true,
        lastTools: [],
    };

    let sessionId = null;
    let rpcId = 1;
    let lastProcessedSig = '';
    let listenersBound = false;

    function getContext() {
        return window.SillyTavern?.getContext?.() || null;
    }

    function getSettings() {
        const ctx = getContext();
        if (!ctx?.extensionSettings) return { ...DEFAULT_SETTINGS };
        if (!ctx.extensionSettings[EXT_NAME]) {
            ctx.extensionSettings[EXT_NAME] = { ...DEFAULT_SETTINGS };
        }
        const settings = ctx.extensionSettings[EXT_NAME];
        for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
            if (settings[key] === undefined) settings[key] = value;
        }
        return settings;
    }

    function saveSettings() {
        getContext()?.saveSettingsDebounced?.();
    }

    function notify(msg, type = 'info') {
        const settings = getSettings();
        if (!settings.showToast && type === 'info') return;
        if (window.toastr?.[type]) {
            window.toastr[type](msg, 'AI Toy Bridge');
        } else {
            console.log(`[AI Toy Bridge][${type}]`, msg);
        }
    }

    function setStatus(text, state = '') {
        const el = document.getElementById('atb_status');
        if (!el) return;
        el.textContent = text;
        el.className = `atb-status ${state}`.trim();
    }

    function isCorsError(err) {
        return err instanceof TypeError;
    }

    function isSessionError(err) {
        const msg = String(err?.message || '');
        return /session/i.test(msg) || /\bHTTP 404\b/.test(msg);
    }

    function corsHint(err) {
        const detail = err?.message ? `（${err.message}）` : '';
        return `请求被跨域或网络拦截${detail}。请部署仓库里的 worker.js，并把 MCP 地址改成该 Worker 的网址。`;
    }

    async function parseMcpResponse(res, expectedId) {
        const sid = res.headers.get('Mcp-Session-Id') || res.headers.get('mcp-session-id');
        if (sid) sessionId = sid;

        const text = await res.text();
        if (!text.trim()) return null;

        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        const looksLikeSse = contentType.includes('text/event-stream') || /^data:/m.test(text);
        if (looksLikeSse) {
            let lastParsed = null;
            for (const line of text.split(/\r?\n/)) {
                if (!line.startsWith('data:')) continue;
                const raw = line.slice(5).trim();
                if (!raw || raw === '[DONE]') continue;
                try {
                    const obj = JSON.parse(raw);
                    lastParsed = obj;
                    if (expectedId !== null && obj.id === expectedId) return obj;
                } catch {
                    // Ignore non-JSON SSE lines.
                }
            }
            return lastParsed;
        }

        try {
            return JSON.parse(text);
        } catch {
            throw new Error(`无法解析 MCP 响应: ${text.slice(0, 160)}`);
        }
    }

    async function mcpRequest(method, params = {}, isNotification = false) {
        const settings = getSettings();
        const url = (settings.endpoint || '').trim();
        const token = (settings.token || '').trim();

        if (!url) throw new Error('请先填写 MCP 地址');
        if (!token) throw new Error('请先填写 X-User-Token');

        const id = isNotification ? null : rpcId++;
        const payload = isNotification
            ? { jsonrpc: '2.0', method, params }
            : { jsonrpc: '2.0', id, method, params };

        const headers = {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            'X-User-Token': token,
        };
        if (sessionId) headers['Mcp-Session-Id'] = sessionId;

        let res;
        try {
            res = await fetch(url, {
                method: 'POST',
                headers,
                body: JSON.stringify(payload),
            });
        } catch (err) {
            if (isCorsError(err)) {
                const wrapped = new TypeError(corsHint(err));
                wrapped.cause = err;
                throw wrapped;
            }
            throw err;
        }

        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            const sid = res.headers.get('Mcp-Session-Id') || res.headers.get('mcp-session-id');
            if (sid) sessionId = sid;
            throw new Error(`HTTP ${res.status}: ${errText.slice(0, 180) || res.statusText}`);
        }

        if (isNotification) {
            const sid = res.headers.get('Mcp-Session-Id') || res.headers.get('mcp-session-id');
            if (sid) sessionId = sid;
            return null;
        }

        const data = await parseMcpResponse(res, id);
        if (data?.error) {
            throw new Error(data.error.message || JSON.stringify(data.error));
        }
        return data?.result ?? data;
    }

    async function ensureSession() {
        if (sessionId) return;
        await mcpRequest('initialize', {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'tauritavern-aitoybridge', version: '1.0.0' },
        });
        await mcpRequest('notifications/initialized', {}, true).catch(() => {});
    }

    function sampleFromSchema(schema) {
        const props = schema?.properties || {};
        const sample = {};
        for (const [key, spec] of Object.entries(props)) {
            if (spec.default !== undefined) sample[key] = spec.default;
            else if (spec.type === 'number' || spec.type === 'integer') sample[key] = spec.minimum ?? 1;
            else if (spec.type === 'boolean') sample[key] = true;
            else if (spec.type === 'array') sample[key] = [];
            else if (spec.type === 'object') sample[key] = {};
            else sample[key] = spec.enum?.[0] ?? '';
        }
        return sample;
    }

    function renderToolsUI(tools) {
        const select = document.getElementById('atb_tool_select');
        const argsBox = document.getElementById('atb_tool_args');
        const descBox = document.getElementById('atb_tool_desc');
        if (!select) return;

        select.innerHTML = '';
        if (!tools?.length) {
            select.innerHTML = '<option value="">（尚未拉取到工具）</option>';
            if (descBox) descBox.textContent = '';
            if (argsBox) argsBox.value = '{}';
            return;
        }

        tools.forEach((tool, idx) => {
            const opt = document.createElement('option');
            opt.value = String(idx);
            opt.textContent = tool.name;
            select.appendChild(opt);
        });

        const fillSelected = () => {
            const tool = tools[Number(select.value)];
            if (!tool) return;
            if (descBox) descBox.textContent = tool.description || '无描述';
            if (argsBox) argsBox.value = JSON.stringify(sampleFromSchema(tool.inputSchema), null, 2);
        };

        select.onchange = fillSelected;
        fillSelected();
    }

    async function syncTools() {
        try {
            setStatus('连接中', 'loading');
            sessionId = null;
            await ensureSession();
            const result = await mcpRequest('tools/list', {});
            const tools = Array.isArray(result?.tools) ? result.tools : [];
            const settings = getSettings();
            settings.lastTools = tools;
            saveSettings();
            renderToolsUI(tools);
            setStatus(`已连接 · ${tools.length} 个工具`, 'ok');
            notify(`同步成功，获取到 ${tools.length} 个玩具工具`, 'success');
        } catch (err) {
            console.error('[AI Toy Bridge] syncTools error:', err);
            if (isCorsError(err)) {
                setStatus('报错 · 跨域拦截', 'err');
                notify(corsHint(err), 'error');
            } else {
                setStatus(`报错 · ${err.message}`, 'err');
                notify(err.message, 'error');
            }
        }
    }

    async function callTool(name, args = {}, allowRetry = true) {
        try {
            await ensureSession();
            return await mcpRequest('tools/call', { name, arguments: args });
        } catch (err) {
            if (!allowRetry || !isSessionError(err)) throw err;
            sessionId = null;
            await ensureSession();
            return await mcpRequest('tools/call', { name, arguments: args });
        }
    }

    async function emergencyStop() {
        const tools = getSettings().lastTools || [];
        const stopTool = tools.find((tool) => /stop/i.test(tool.name || ''));
        if (!stopTool) {
            notify('未找到名称含 stop 的工具，请先点「连接并拉取工具」', 'warning');
            return;
        }
        try {
            await callTool(stopTool.name, {});
            notify(`已触发急停 (${stopTool.name})`, 'success');
        } catch (err) {
            notify(`急停失败: ${err.message}`, 'error');
        }
    }

    function buildPromptText(tools) {
        const toolDocs = tools.map((tool) => {
            const schema = tool.inputSchema ? JSON.stringify(tool.inputSchema) : '{}';
            return `- 工具名: ${tool.name}\n  说明: ${tool.description || '无'}\n  参数结构: ${schema}`;
        }).join('\n');

        return `[系统指令：硬件联动控制]
你可以在回复正文末尾附加以下 XML 标签来实时控制用户的蓝牙玩具（不要在正文中提及标签本身）：
<toy_call>{"name": "工具名", "arguments": {参数对象}}</toy_call>

规则：
1. 仅在剧情需要身体互动、挑逗、奖惩或强度变化时输出，日常对话不要输出。
2. 必须严格输出合法 JSON，严格匹配下列工具名与参数类型。
3. 每次回复最多输出 1 个 <toy_call> 标签；剧情结束或要求停止时请调用停止工具。

当前可用工具列表：
${toolDocs}`;
    }

    async function handleMessageReceived(messageId) {
        const settings = getSettings();
        if (!settings.enabled || !(settings.token || '').trim()) return;

        const ctx = getContext();
        const msg = ctx?.chat?.[messageId];
        if (!msg || msg.is_user || !msg.mes) return;

        const sig = `${messageId}:${msg.mes.length}:${msg.mes.slice(-40)}`;
        if (sig === lastProcessedSig) return;
        lastProcessedSig = sig;

        const matches = [...msg.mes.matchAll(/<toy_call>([\s\S]*?)<\/toy_call>/gi)];
        for (const match of matches) {
            const raw = match[1].replace(/```(?:json)?/gi, '').trim();
            try {
                const parsed = JSON.parse(raw);
                if (!parsed?.name) continue;
                await callTool(parsed.name, parsed.arguments || {});
                notify(`已执行: ${parsed.name}`, 'info');
            } catch (err) {
                console.error('[AI Toy Bridge] 指令执行失败:', raw, err);
                notify(isCorsError(err) ? corsHint(err) : `指令执行失败: ${err.message}`, 'error');
            }
        }
    }

    function bindListeners() {
        if (listenersBound) return;
        const ctx = getContext();
        if (!ctx?.eventSource || !ctx?.event_types?.MESSAGE_RECEIVED) return false;
        ctx.eventSource.on(ctx.event_types.MESSAGE_RECEIVED, handleMessageReceived);
        listenersBound = true;
        return true;
    }

    function mountUI() {
        const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
        if (!container || document.getElementById('atb_panel')) return Boolean(container);

        const settings = getSettings();
        const html = `
        <div id="atb_panel" class="atb-panel">
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>AI Toy Bridge (MCP)</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content">
                    <div class="atb-row">
                        <label class="checkbox_label">
                            <input id="atb_enabled" type="checkbox" ${settings.enabled ? 'checked' : ''} />
                            <span>启用 AI 消息自动触发</span>
                        </label>
                        <span id="atb_status" class="atb-status">未连接</span>
                    </div>

                    <label class="atb-label" for="atb_endpoint">MCP 地址（跨域时改填 Worker 转发地址）</label>
                    <input id="atb_endpoint" class="text_pole" type="text" value="${escapeAttr(settings.endpoint)}" placeholder="https://aitoy.funnysaltyfish.fun/mcp" />

                    <label class="atb-label" for="atb_token">X-User-Token（从 AI Toy Bridge App 复制）</label>
                    <input id="atb_token" class="text_pole" type="password" value="${escapeAttr(settings.token)}" placeholder="ut_xxxxx" autocomplete="off" />

                    <div class="atb-btn-group">
                        <button id="atb_sync_btn" type="button" class="menu_button">连接并拉取工具</button>
                        <button id="atb_stop_btn" type="button" class="menu_button atb-danger">紧急停止</button>
                    </div>
                    <div class="atb-btn-group">
                        <button id="atb_copy_prompt_btn" type="button" class="menu_button">一键复制 AI 提示词</button>
                    </div>

                    <hr class="sysHR" />
                    <label class="atb-label" for="atb_tool_select">手动调试工具</label>
                    <select id="atb_tool_select" class="text_pole"></select>
                    <div id="atb_tool_desc" class="atb-desc"></div>
                    <textarea id="atb_tool_args" class="text_pole atb-textarea" rows="4" placeholder="{}"></textarea>
                    <button id="atb_run_tool_btn" type="button" class="menu_button">测试运行当前工具</button>
                </div>
            </div>
        </div>`;

        container.insertAdjacentHTML('beforeend', html);

        document.getElementById('atb_enabled').addEventListener('change', (e) => {
            settings.enabled = e.target.checked;
            saveSettings();
        });
        document.getElementById('atb_endpoint').addEventListener('input', (e) => {
            settings.endpoint = e.target.value;
            sessionId = null;
            saveSettings();
        });
        document.getElementById('atb_token').addEventListener('input', (e) => {
            settings.token = e.target.value;
            sessionId = null;
            saveSettings();
        });
        document.getElementById('atb_sync_btn').addEventListener('click', () => {
            syncTools();
        });
        document.getElementById('atb_stop_btn').addEventListener('click', () => {
            emergencyStop();
        });
        document.getElementById('atb_copy_prompt_btn').addEventListener('click', async () => {
            const tools = getSettings().lastTools || [];
            if (!tools.length) {
                notify('请先点击「连接并拉取工具」获取真实设备指令', 'warning');
                return;
            }
            const promptText = buildPromptText(tools);
            try {
                await navigator.clipboard.writeText(promptText);
                notify('AI 提示词已复制，粘到世界书或预设即可', 'success');
            } catch {
                window.prompt('复制下面这段提示词：', promptText);
            }
        });
        document.getElementById('atb_run_tool_btn').addEventListener('click', async () => {
            const select = document.getElementById('atb_tool_select');
            const argsBox = document.getElementById('atb_tool_args');
            const tool = getSettings().lastTools?.[Number(select.value)];
            if (!tool) {
                notify('请先拉取工具', 'warning');
                return;
            }
            try {
                const args = argsBox.value.trim() ? JSON.parse(argsBox.value) : {};
                const result = await callTool(tool.name, args);
                console.log('[AI Toy Bridge] 手动测试结果:', result);
                notify(`测试成功: ${tool.name}`, 'success');
            } catch (err) {
                if (err instanceof SyntaxError) {
                    notify('参数不是合法 JSON', 'error');
                    return;
                }
                notify(isCorsError(err) ? corsHint(err) : `测试失败: ${err.message}`, 'error');
            }
        });

        if (settings.lastTools?.length) {
            renderToolsUI(settings.lastTools);
            setStatus(`已缓存 ${settings.lastTools.length} 个工具`, 'ok');
        }
        return true;
    }

    function escapeAttr(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/</g, '&lt;');
    }

    function boot() {
        mountUI();
        bindListeners();
        if (document.getElementById('atb_panel') && listenersBound) return;

        const timer = setInterval(() => {
            mountUI();
            bindListeners();
            if (document.getElementById('atb_panel') && listenersBound) clearInterval(timer);
        }, 500);
        setTimeout(() => clearInterval(timer), 20000);
    }

    if (window.jQuery) {
        window.jQuery(boot);
    } else if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
