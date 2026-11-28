/**
 * 「GitHub · 监视」面板。
 *
 * 只做三件事：看一眼现在是什么状态、手动催一次、把只读 Token 存进部署 `.env`。
 * 没有框架依赖，纯 ESM；宿主通过 `cortico.webUiClient` 加载。
 */

const STR = {
  zh: {
    title: 'GitHub · 监视',
    desc: '她在背景里替你看着 GitHub：自己的动态、别人给的反馈。这里能看到最近一次看到的东西，也能配一个只读 Token。',
    loading: '读取中…',
    watching: '监视中',
    paused: '已暂停',
    notSet: '缺用户名',
    error: '出错',
    check: '立刻检查',
    checking: '检查中…',
    pause: '暂停',
    resume: '继续',
    open: '打开 GitHub',
    reports: '已汇报',
    interval: '间隔',
    stars: '星标',
    forks: 'fork',
    issues: 'open issue',
    recent: '最近看到的',
    recentDesc: '最近一次检查里看到的动态和反馈；点条目可以打开 GitHub。',
    empty: '还没有看到任何东西。第一次检查完成后会出现在这里。',
    tokenTitle: 'Token（可选）',
    tokenDesc: 'Token 能让她读到未读通知、@ 和私有仓库；上传文件也需要它带写权限。读取只要 `notifications`（或 `repo` + `notifications`）；上传要 Contents 读写，建新仓库还要 Administration 写。',
    tokenLabel: 'GitHub Token',
    tokenPlaceholder: 'ghp_… 或 github_pat_…',
    tokenHelp: '保存前会先认一次身份；认不出就不写。Token 存在部署目录的 .env 里，不写进 config.json。不上传任何东西也可以只给读权限。',
    test: '测试',
    save: '保存',
    testing: '测试中…',
    saved: '已保存',
    belongs: (login) => `Token 属于 @${login}`,
    tokenMissing: '先粘贴 Token',
    pauseHint: '暂停后不再定时检查，工具和面板仍可用。',
    resumed: '已恢复定时检查',
    pausedToast: '已暂停定时检查',
    checked: '检查完成',
    openItem: '打开',
    api: 'API 余量',
    lastCheck: '上次检查',
    daily: '每日汇总',
    quiet: '免打扰',
    tokenOn: 'Token ✓',
  },
  en: {
    title: 'GitHub · watch',
    desc: 'She watches GitHub for you in the background: your activity and the feedback you get. This page shows what she last saw, and takes a read-only token.',
    loading: 'Loading…',
    watching: 'Watching',
    paused: 'Paused',
    notSet: 'No username',
    error: 'Error',
    check: 'Check now',
    checking: 'Checking…',
    pause: 'Pause',
    resume: 'Resume',
    open: 'Open GitHub',
    reports: 'Reports',
    interval: 'Every',
    stars: 'Stars',
    forks: 'Forks',
    issues: 'Open issues',
    recent: 'Seen recently',
    recentDesc: 'Activity and feedback from the last check; click an item to open GitHub.',
    empty: 'Nothing seen yet. It shows up here after the first check.',
    tokenTitle: 'Token (optional)',
    tokenDesc: 'The token lets her read unread notifications, mentions and private repositories; uploads need it with write access too. Reading needs `notifications` (or `repo` + `notifications`); uploads need Contents read/write, plus Administration write to create repositories.',
    tokenLabel: 'GitHub token',
    tokenPlaceholder: 'ghp_… or github_pat_…',
    tokenHelp: 'The token is verified before saving; a token that cannot identify itself is not written. It goes into the deployment .env, not config.json. A read-only token is fine if you never upload.',
    test: 'Test',
    save: 'Save',
    testing: 'Testing…',
    saved: 'Saved',
    belongs: (login) => `Token belongs to @${login}`,
    tokenMissing: 'Paste a token first',
    pauseHint: 'Timed checks stop while paused; tools and this panel still work.',
    resumed: 'Timed checks resumed',
    pausedToast: 'Timed checks paused',
    checked: 'Check finished',
    openItem: 'Open',
    api: 'API',
    lastCheck: 'Last check',
    daily: 'Daily digest',
    quiet: 'Quiet hours',
    tokenOn: 'Token ✓',
  },
};

const text = (language) => (language === 'zh' || language === 'zh-Hant' ? STR.zh : STR.en);

/** 宿主把扩展抛的错包成 `NameError: message`；面板上只留 message。 */
const errText = (error) => (error instanceof Error ? error.message : String(error)).replace(/^[A-Za-z_$][\w$]*Error:\s*/, '');

const PANEL = {
  mount(ctx) {
    const { ui, root } = ctx;
    const t = text(ctx.language);
    let state = null;
    let busy = false;

    const head = ui.sheet({ title: t.title, desc: t.desc });
    const bar = ui.rowbar();
    const lampHost = ui.h('span', 'gh-lamp');
    const profile = ui.h('a', 'gh-link', t.open);
    profile.target = '_blank';
    profile.rel = 'noopener noreferrer';
    profile.href = 'https://github.com';
    const checkBtn = ui.button(t.check, { size: 'sm', variant: 'primary', onClick: () => void run('check') });
    const pauseBtn = ui.button(t.pause, { size: 'sm', onClick: () => void run(state && state.paused ? 'resume' : 'pause') });
    bar.append(lampHost, ui.h('span', 'grow'), profile, checkBtn, pauseBtn);
    const stats = ui.statgrid();
    const note = ui.h('div', 'gh-note', '');
    const msg = ui.msgline('');
    head.body.append(bar, stats, note, msg);

    const recent = ui.sheet({ title: t.recent, desc: t.recentDesc });
    const list = ui.h('div', 'gh-items');
    recent.body.append(list);

    const tokenSheet = ui.sheet({ title: t.tokenTitle, desc: t.tokenDesc });
    const tokenInput = ui.input({ type: 'password', cls: 'mono', placeholder: t.tokenPlaceholder });
    const testBtn = ui.button(t.test, { size: 'sm', onClick: () => void testToken() });
    const saveBtn = ui.button(t.save, { size: 'sm', variant: 'primary', onClick: () => void saveToken() });
    const tokenRow = ui.h('div', 'gh-tokenrow');
    tokenRow.append(tokenInput, testBtn, saveBtn);
    const tokenMsg = ui.msgline('');
    tokenSheet.body.append(ui.field(t.tokenLabel, tokenRow), ui.h('div', 'gh-note', t.tokenHelp), tokenMsg);

    root.append(head.el, recent.el, tokenSheet.el);

    const flash = (message, bad = false) => {
      msg.textContent = message;
      msg.className = bad ? 'msgline bad' : 'msgline';
    };

    function paintLamp() {
      const mode = !state || !state.configured ? 'off' : state.paused ? 'plain' : state.error ? 'off' : 'on';
      const label = !state ? t.loading
        : state.error ? t.error
          : state.paused ? t.paused
            : state.configured ? t.watching : t.notSet;
      lampHost.replaceChildren(ui.pill(label, mode));
    }

    function paintStats() {
      const s = state || {};
      const counts = s.stats || { stars: 0, forks: 0, openIssues: 0 };
      stats.replaceChildren(
        ui.stat({ k: t.stars, v: counts.stars }),
        ui.stat({ k: t.forks, v: counts.forks }),
        ui.stat({ k: t.issues, v: counts.openIssues }),
        ui.stat({ k: t.reports, v: s.reports ?? 0 }),
        ui.stat({ k: t.interval, v: s.intervalMinutes ?? '–', unit: 'm' }),
      );
    }

    function paintItems() {
      const items = (state && state.items) || [];
      if (!items.length) {
        list.replaceChildren(ui.placeholder(t.empty));
        return;
      }
      const rows = items.map((item) => {
        const row = ui.h('div', 'gh-item');
        const when = ui.h('span', 'gh-when', item.when || '');
        const body = ui.h('div', 'gh-body');
        body.append(ui.h('div', 'gh-text', item.text || ''));
        if (item.detail) body.append(ui.h('div', 'gh-detail', `「${item.detail}」`));
        if (item.url) {
          const link = ui.h('a', 'gh-link', t.openItem);
          link.href = item.url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          body.append(link);
        }
        row.append(when, body);
        return row;
      });
      list.replaceChildren(...rows);
    }

    function render(next) {
      if (!next) return;
      state = next;
      if (next.profileUrl) profile.href = next.profileUrl;
      pauseBtn.textContent = next.paused ? t.resume : t.pause;
      const bits = [];
      if (next.lastCheckAt) bits.push(`${t.lastCheck}：${next.lastCheckLabel}`);
      if (next.dailyAt) bits.push(`${t.daily} ${next.dailyAt}`);
      if (next.quiet && next.quiet.from !== next.quiet.to) bits.push(`${t.quiet} ${next.quiet.from}–${next.quiet.to}`);
      if (next.token && next.token.configured) bits.push(t.tokenOn);
      if (next.rate && next.rate.limit) bits.push(`${t.api} ${next.rate.remaining}/${next.rate.limit}`);
      note.textContent = bits.join(' · ');
      paintLamp();
      paintStats();
      paintItems();
    }

    async function load() {
      try {
        render(await ctx.invoke('state'));
      } catch (error) {
        flash(errText(error), true);
      }
    }

    async function run(method) {
      if (busy) return;
      busy = true;
      const lock = ui.disable(checkBtn, pauseBtn);
      try {
        const next = await ctx.invoke(method);
        render(next);
        if (method === 'pause') ui.toast(t.pausedToast);
        if (method === 'resume') ui.toast(t.resumed);
        if (method === 'check') {
          flash(next && next.message ? next.message : t.checked);
          ui.toast(t.checked);
        }
      } catch (error) {
        flash(errText(error), true);
        ui.toast(errText(error), 'bad');
      } finally {
        lock.dispose();
        busy = false;
      }
    }

    async function testToken() {
      const value = tokenInput.value.trim();
      if (!value) {
        tokenMsg.textContent = t.tokenMissing;
        tokenMsg.className = 'msgline bad';
        return;
      }
      tokenMsg.textContent = t.testing;
      tokenMsg.className = 'msgline';
      const lock = ui.disable(testBtn, saveBtn);
      try {
        const result = await ctx.invoke('testToken', [value]);
        tokenMsg.textContent = t.belongs(result.login || '?');
      } catch (error) {
        tokenMsg.textContent = errText(error);
        tokenMsg.className = 'msgline bad';
      } finally {
        lock.dispose();
      }
    }

    async function saveToken() {
      const value = tokenInput.value.trim();
      if (!value) {
        tokenMsg.textContent = t.tokenMissing;
        tokenMsg.className = 'msgline bad';
        return;
      }
      tokenMsg.textContent = t.testing;
      tokenMsg.className = 'msgline';
      const lock = ui.disable(testBtn, saveBtn, tokenInput);
      try {
        const next = await ctx.invoke('saveToken', [value]);
        tokenInput.value = '';
        render(next);
        tokenMsg.textContent = (next && next.message) || t.saved;
        ui.toast(t.saved);
        await load();
      } catch (error) {
        tokenMsg.textContent = errText(error);
        tokenMsg.className = 'msgline bad';
        ui.toast(errText(error), 'bad');
      } finally {
        lock.dispose();
      }
    }

    void load().then(() => {
      if (state && state.paused) flash(t.pauseHint);
    });
    ctx.interval(() => void load(), 15000);
  },
};

export default { panels: { live: PANEL } };
