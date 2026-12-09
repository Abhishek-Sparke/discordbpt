const COMMANDS_CATALOG = [
  {
    name: '/link',
    scope: 'Server & DM',
    desc: 'Link your Discord account to enable PC game, VC, and message tracking and open quick-action buttons.',
    usage: '/link [gamertag]',
  },
  {
    name: '/status',
    scope: 'Server & DM',
    desc: 'Show live online status, active PC game, current voice channel, custom status, and tracked messages.',
    usage: '/status [user]',
  },
  {
    name: '/recent',
    scope: 'Server & DM',
    desc: 'Show unique recently played PC games with total duration, session count, and date & time.',
    usage: '/recent [user]',
  },
  {
    name: '/rotation',
    scope: 'Server & DM',
    desc: 'Show mostly repetitive PC games ranked by session count and total time over a lookback window.',
    usage: '/rotation [user] [days]',
  },
  {
    name: '/hours',
    scope: 'Server & DM',
    desc: 'Show highest PC gaming hours played per game alongside the top PC gamers leaderboard.',
    usage: '/hours [user]',
  },
  {
    name: '/recvc',
    scope: 'Server & DM',
    desc: 'Show recent voice channel names, visit counts, total time spent, and timestamps.',
    usage: '/recvc [user]',
  },
  {
    name: '/mvc',
    scope: 'Server & DM',
    desc: 'Show most visited voice channels and peak VC timings by hour of day.',
    usage: '/mvc [user] [server]',
  },
  {
    name: '/xp',
    scope: 'Server Only',
    desc: 'Show the server XP Leaderboard with levels, medals, current EXP, and full page navigation.',
    usage: '/xp [user]',
  },
  {
    name: '/level',
    scope: 'Server Only',
    desc: 'Check your current server level, rank, total EXP, and progress bar toward the next level.',
    usage: '/level [user]',
  },
  {
    name: '/xpsettings',
    scope: 'Server Admin',
    desc: 'Configure level-up announcement channel, XP reward range, cooldown, and toggle announcements.',
    usage: '/xpsettings [channel] [announcements] [min_xp] [max_xp] [cooldown]',
  },
  {
    name: '/unlink',
    scope: 'Server & DM',
    desc: 'Pause tracking and unlink your Discord account, with an option to clear stored history.',
    usage: '/unlink [clear_data]',
  },
];

const state = {
  route: 'home',
  overview: null,
  selectedUserId: null,
  selectedGuildId: '',
  rotationDays: 30,
  search: '',
  autoRefresh: true,
  refreshTimer: null,
  lbGuildId: '',
  lbPage: 1,
  lbTotalPages: 1,
  lbSearch: '',
  lbData: null,
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDuration(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function formatHours(totalSeconds) {
  return `${(Math.max(0, totalSeconds || 0) / 3600).toFixed(1)} hrs`;
}

function formatDateTime(epochMs) {
  if (!epochMs) return 'Never';
  return new Date(epochMs).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatHourRange(hour24) {
  const fmt = (h) => {
    const norm = ((h % 24) + 24) % 24;
    const suffix = norm >= 12 ? 'PM' : 'AM';
    const h12 = norm % 12 === 0 ? 12 : norm % 12;
    return `${h12}:00 ${suffix}`;
  };
  return `${fmt(hour24)} - ${fmt(hour24 + 1)}`;
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}

function setRoute(route, { pushHistory = true } = {}) {
  const normalized =
    route === 'dashboard'
      ? 'dashboard'
      : route === 'servers'
        ? 'servers'
        : route === 'leaderboard'
          ? 'leaderboard'
          : 'home';
  state.route = normalized;

  document.getElementById('view-home').classList.toggle('active', normalized === 'home');
  document.getElementById('view-leaderboard').classList.toggle('active', normalized === 'leaderboard');
  document.getElementById('view-servers').classList.toggle('active', normalized === 'servers');
  document.getElementById('view-dashboard').classList.toggle('active', normalized === 'dashboard');

  for (const btn of document.querySelectorAll('.nav-link[data-route]')) {
    btn.classList.toggle('active', btn.dataset.route === normalized);
  }

  if (pushHistory) {
    let targetPath = '/';
    if (normalized === 'dashboard') targetPath = '/dashboard';
    else if (normalized === 'servers') targetPath = '/servers';
    else if (normalized === 'leaderboard') {
      targetPath = state.lbGuildId
        ? `/leaderboard?guildId=${encodeURIComponent(state.lbGuildId)}`
        : '/leaderboard';
    }
    if (`${window.location.pathname}${window.location.search}` !== targetPath) {
      window.history.pushState({ route: normalized }, '', targetPath);
    }
  }

  if (normalized === 'dashboard') {
    loadSelectedPlayer();
  } else if (normalized === 'leaderboard') {
    loadCompleteLeaderboard();
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderCommandsCatalog() {
  const grid = document.getElementById('commands-grid');
  grid.innerHTML = COMMANDS_CATALOG.map(
    (cmd) => `
      <article class="cmd-card">
        <div class="cmd-card-head">
          <span class="cmd-name">${escapeHtml(cmd.name)}</span>
          <span class="cmd-scope">${escapeHtml(cmd.scope)}</span>
        </div>
        <p class="cmd-desc">${escapeHtml(cmd.desc)}</p>
        <div class="cmd-usage">Usage: <code>${escapeHtml(cmd.usage)}</code></div>
      </article>
    `
  ).join('');
}

function renderHomeStatsAndPreview(data) {
  document.getElementById('home-kpi-players').textContent = data.summary.linkedPlayers.toLocaleString();
  document.getElementById('home-kpi-active').textContent = data.summary.activeGamersNow.toLocaleString();
  document.getElementById('home-kpi-hours').textContent = formatHours(data.summary.totalGameSeconds);
  document.getElementById('home-kpi-vc').textContent = formatDuration(data.summary.totalVcSeconds);
  document.getElementById('home-kpi-messages').textContent = data.summary.totalMessages.toLocaleString();

  const heroInviteBtn = document.getElementById('hero-invite-btn');
  const heroOauthBtn = document.getElementById('hero-oauth-btn');
  if (data.bot.inviteUrl) {
    heroInviteBtn.href = data.bot.inviteUrl;
    heroInviteBtn.classList.remove('hidden');
  }
  if (data.auth?.loggedIn) {
    heroOauthBtn.textContent = 'My Servers';
    heroOauthBtn.href = '/servers';
  } else {
    heroOauthBtn.textContent = 'Login with Discord';
    heroOauthBtn.href = '/auth/login';
  }

  if (!data.auth?.loggedIn) return;

  const featured =
    data.players.find((p) => p.activeGames.length > 0 || p.activeVc) || data.players[0] || null;
  if (!featured) return;

  const gameText = featured.activeGames[0]
    ? `🎮 ${escapeHtml(featured.activeGames[0].gameName)} • <code>${escapeHtml(formatDuration(featured.activeGames[0].durationSeconds))}</code>`
    : 'No PC game running right now';
  const vcText = featured.activeVc
    ? `🔊 ${escapeHtml(featured.activeVc.channelName)} • <code>${escapeHtml(formatDuration(featured.activeVc.durationSeconds))}</code>`
    : 'Not in a voice channel';
  const statusLabel = featured.live?.presenceStatus === 'online' ? '🟢 Online' : '⚫ Offline';

  document.getElementById('preview-embed-title').textContent = `Current Activity • ${featured.username}`;
  document.getElementById('preview-embed-desc').innerHTML =
    `<strong>Status:</strong> ${statusLabel}<br />` +
    `<strong>Current PC Game:</strong> ${gameText}<br />` +
    `<strong>Voice Channel:</strong> ${vcText}<br />` +
    `<strong>Messages Tracked:</strong> ${featured.messageCount.toLocaleString()}`;
}

function renderAuthAndServers(data) {
  const auth = data.auth || { loggedIn: false, user: null, servers: [] };
  const userChip = document.getElementById('nav-user-chip');
  const userAvatar = document.getElementById('nav-user-avatar');
  const userName = document.getElementById('nav-user-name');
  const oauthBtn = document.getElementById('oauth-login-btn');
  const serversLoginBtn = document.getElementById('servers-login-btn');
  const serversGenericInvite = document.getElementById('servers-generic-invite');
  const serversGrid = document.getElementById('servers-grid');

  if (data.bot.inviteUrl) {
    serversGenericInvite.href = data.bot.inviteUrl;
    serversGenericInvite.classList.remove('hidden');
  }

  if (auth.loggedIn && auth.user) {
    userChip.classList.remove('hidden');
    oauthBtn.classList.add('hidden');
    serversLoginBtn.classList.add('hidden');
    userName.textContent = auth.user.displayName || auth.user.username;
    if (auth.user.avatarUrl) {
      userAvatar.src = auth.user.avatarUrl;
      userAvatar.classList.remove('hidden');
    } else {
      userAvatar.classList.add('hidden');
    }
  } else {
    userChip.classList.add('hidden');
    oauthBtn.classList.remove('hidden');
    serversLoginBtn.classList.remove('hidden');
  }

  if (!auth.loggedIn) {
    serversGrid.innerHTML = `
      <div class="card" style="grid-column: 1 / -1;">
        <h3 style="margin-top:0;">Log in to manage your Discord servers</h3>
        <p class="muted-lg">
          Sign in with Discord to see every server where you have <strong>Manage Server</strong> or
          <strong>Administrator</strong> permissions, check whether Monitor is installed, and add the bot with one click.
        </p>
        <div style="display:flex; gap:10px; flex-wrap:wrap;">
          <a class="btn btn-secondary" href="/auth/login">Login with Discord</a>
          ${data.bot.inviteUrl ? `<a class="btn btn-primary" href="${escapeHtml(data.bot.inviteUrl)}" target="_blank" rel="noopener noreferrer">Add to Discord Directly</a>` : ''}
        </div>
      </div>
    `;
    return;
  }

  if (!auth.servers || auth.servers.length === 0) {
    serversGrid.innerHTML = `
      <div class="card" style="grid-column: 1 / -1;">
        <h3 style="margin-top:0;">No manageable servers found</h3>
        <p class="muted-lg">
          You need <strong>Manage Server</strong> or <strong>Administrator</strong> permissions on a Discord server to add Monitor.
        </p>
      </div>
    `;
    return;
  }

  serversGrid.innerHTML = auth.servers
    .map((srv) => {
      const iconHtml = srv.iconUrl
        ? `<img src="${escapeHtml(srv.iconUrl)}" alt="" />`
        : escapeHtml((srv.name || 'S').slice(0, 2).toUpperCase());
      const badgeClass = srv.botInstalled ? 'pill pill-live online' : 'pill';
      const badgeLabel = srv.botInstalled ? 'Installed' : 'Not Installed';
      const actionHtml = srv.botInstalled
        ? `<button class="btn btn-surface open-server-dash" data-guild-id="${escapeHtml(srv.id)}" type="button">Open Dashboard</button>`
        : `<a class="btn btn-primary" href="${escapeHtml(srv.inviteUrl)}" target="_blank" rel="noopener noreferrer">Add Monitor</a>`;

      return `
        <article class="server-card">
          <div class="server-card-head">
            <div class="server-icon">${iconHtml}</div>
            <div class="server-meta">
              <div class="server-name">${escapeHtml(srv.name)}</div>
              <div class="muted">${srv.owner ? 'Owner' : 'Manager'}</div>
            </div>
          </div>
          <div class="server-card-actions">
            <span class="${badgeClass}">${badgeLabel}</span>
            ${actionHtml}
          </div>
        </article>
      `;
    })
    .join('');

  for (const btn of serversGrid.querySelectorAll('.open-server-dash')) {
    btn.addEventListener('click', () => {
      state.selectedGuildId = btn.dataset.guildId || '';
      setRoute('dashboard');
      refreshAll();
    });
  }
}

function renderOverview(data) {
  state.overview = data;

  const botNameEl = document.getElementById('bot-name');
  const botAvatarEl = document.getElementById('bot-avatar');
  const statusPill = document.getElementById('bot-status-pill');
  const inviteBtn = document.getElementById('invite-btn');

  botNameEl.textContent = data.bot.tag ? data.bot.tag.split('#')[0] : 'Monitor';
  const botLogo = data.bot.avatarUrl || '/logo.jpg';
  botAvatarEl.innerHTML = `<img src="${escapeHtml(botLogo)}" alt="Bot avatar" />`;
  statusPill.textContent = data.bot.ready
    ? 'Online'
    : data.bot.cloudMode
      ? 'Cloud Sync'
      : 'Offline';
  statusPill.classList.toggle('online', Boolean(data.bot.ready || data.bot.cloudMode));

  if (data.bot.inviteUrl) {
    inviteBtn.href = data.bot.inviteUrl;
    inviteBtn.classList.remove('hidden');
  }

  renderAuthAndServers(data);
  renderHomeStatsAndPreview(data);

  const authGate = document.getElementById('dashboard-auth-gate');
  const dashContent = document.getElementById('dashboard-content');
  const isLoggedIn = Boolean(data.auth?.loggedIn);
  authGate.classList.toggle('hidden', isLoggedIn);
  dashContent.classList.toggle('hidden', !isLoggedIn);

  if (!isLoggedIn) {
    return;
  }

  if (!state.selectedGuildId && data.bot.guilds && data.bot.guilds.length > 0) {
    state.selectedGuildId = data.bot.guilds[0].id;
    if (!state.lbGuildId) state.lbGuildId = state.selectedGuildId;
    refreshAll();
    return;
  }

  if (!state.lbGuildId && data.bot.guilds && data.bot.guilds.length > 0) {
    state.lbGuildId = data.bot.guilds[0].id;
  }

  if (!state.selectedUserId && data.auth?.user?.userId) {
    state.selectedUserId = data.auth.user.userId;
  }

  const guildSelect = document.getElementById('guild-select');
  const currentGuild = state.selectedGuildId;
  guildSelect.innerHTML = '<option value="">All Servers & DMs</option>';
  for (const g of data.bot.guilds || []) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = `${g.name} (${g.memberCount})`;
    if (g.id === currentGuild) opt.selected = true;
    guildSelect.appendChild(opt);
  }

  document.getElementById('kpi-players').textContent = data.summary.linkedPlayers.toLocaleString();
  document.getElementById('kpi-active-gamers').textContent = `${data.summary.activeGamersNow} playing PC right now`;
  document.getElementById('kpi-game-hours').textContent = formatHours(data.summary.totalGameSeconds);
  document.getElementById('kpi-top-game-name').textContent = data.topGames[0]
    ? `Top: ${data.topGames[0].gameName} (${formatHours(data.topGames[0].totalSeconds)})`
    : 'No PC games tracked yet';
  document.getElementById('kpi-vc-time').textContent = formatDuration(data.summary.totalVcSeconds);
  document.getElementById('kpi-active-vc').textContent = `${data.summary.activeVcNow} in VC right now`;
  document.getElementById('kpi-messages').textContent = data.summary.totalMessages.toLocaleString();

  renderPlayersList();
  renderLeaderboards(data);
}

function renderPlayersList() {
  const listEl = document.getElementById('player-list');
  const badgeEl = document.getElementById('players-count-badge');
  const players = state.overview?.players || [];
  const query = state.search.trim().toLowerCase();

  const filtered = players.filter((p) => {
    if (!query) return true;
    return (
      p.username.toLowerCase().includes(query) ||
      p.displayName.toLowerCase().includes(query) ||
      (p.gamerTag && p.gamerTag.toLowerCase().includes(query))
    );
  });

  badgeEl.textContent = String(filtered.length);

  if (filtered.length === 0) {
    listEl.innerHTML = '<div class="empty-state">No matching linked players. Run <code>/link</code> in Discord!</div>';
    return;
  }

  if (!state.selectedUserId || !players.some((p) => p.userId === state.selectedUserId)) {
    state.selectedUserId = filtered[0].userId;
  }

  listEl.innerHTML = filtered
    .map((p) => {
      const isSelected = p.userId === state.selectedUserId;
      const status = p.live?.presenceStatus || 'offline';
      const avatar = p.live?.avatarUrl
        ? `<img src="${escapeHtml(p.live.avatarUrl)}" alt="" />`
        : escapeHtml((p.displayName || p.username).slice(0, 2).toUpperCase());

      let sub = `${p.messageCount.toLocaleString()} msgs`;
      if (p.activeGames.length > 0) {
        sub = `🎮 ${p.activeGames[0].gameName}`;
      } else if (p.activeVc) {
        sub = `🔊 ${p.activeVc.channelName}`;
      } else if (p.gamerTag) {
        sub = `Tag: ${p.gamerTag}`;
      }

      return `
        <button class="player-item ${isSelected ? 'active' : ''}" data-user-id="${escapeHtml(p.userId)}" type="button">
          <div class="avatar-wrap">
            ${avatar}
            <span class="status-dot ${escapeHtml(status)}"></span>
          </div>
          <div class="player-meta">
            <div class="player-name">${escapeHtml(p.displayName || p.username)}</div>
            <div class="player-activity-sub">${escapeHtml(sub)}</div>
          </div>
        </button>
      `;
    })
    .join('');

  for (const btn of listEl.querySelectorAll('.player-item')) {
    btn.addEventListener('click', () => {
      state.selectedUserId = btn.dataset.userId;
      renderPlayersList();
      loadSelectedPlayer();
    });
  }
}

function renderLeaderboards(data) {
  const gamersEl = document.getElementById('lb-gamers');
  const gamesEl = document.getElementById('lb-games');
  const msgEl = document.getElementById('lb-messages');

  gamersEl.innerHTML =
    data.topGamers.length > 0
      ? data.topGamers
          .map(
            (u, i) => `
          <div class="list-row">
            <div class="list-row-main">
              <div class="list-row-title">${i + 1}. ${escapeHtml(u.displayName || u.username)}</div>
              <div class="list-row-sub">@${escapeHtml(u.username)}</div>
            </div>
            <span class="list-row-metric">${escapeHtml(formatHours(u.totalSeconds))}</span>
          </div>`
          )
          .join('')
      : '<div class="empty-state">No PC gaming hours yet.</div>';

  gamesEl.innerHTML =
    data.topGames.length > 0
      ? data.topGames
          .map(
            (g, i) => `
          <div class="list-row">
            <div class="list-row-main">
              <div class="list-row-title">${i + 1}. ${escapeHtml(g.gameName)}</div>
              <div class="list-row-sub">${g.playerCount} player(s)</div>
            </div>
            <span class="list-row-metric">${escapeHtml(formatHours(g.totalSeconds))}</span>
          </div>`
          )
          .join('')
      : '<div class="empty-state">No PC games tracked yet.</div>';

  msgEl.innerHTML =
    data.topMessagers.length > 0
      ? data.topMessagers
          .map(
            (m, i) => `
          <div class="list-row">
            <div class="list-row-main">
              <div class="list-row-title">${i + 1}. ${escapeHtml(m.display_name || m.username || m.user_id)} · Lvl ${m.level || 0}</div>
              <div class="list-row-sub">EXP: ${(m.total_xp || 0).toLocaleString()} / ${(m.next_level_xp || 35).toLocaleString()}</div>
            </div>
            <span class="list-row-metric">Lvl ${m.level || 0}</span>
          </div>`
          )
          .join('')
      : '<div class="empty-state">No messages tracked yet.</div>';
}

function renderPlayerDetail(data) {
  const heroEl = document.getElementById('player-hero');
  const u = data.user;
  const live = u.live;
  const snap = data.snapshot;

  const avatar = live?.avatarUrl
    ? `<img src="${escapeHtml(live.avatarUrl)}" alt="" />`
    : escapeHtml((u.displayName || u.username).slice(0, 2).toUpperCase());

  const statusText = live?.presenceStatus ? live.presenceStatus.toUpperCase() : 'OFFLINE';
  const platforms = live?.platforms?.length ? ` (${live.platforms.join(', ')})` : '';
  const tagPart = u.gamerTag ? ` • Gamer Tag: ${escapeHtml(u.gamerTag)}` : '';
  const customPart = live?.customStatus ? ` • "${escapeHtml(live.customStatus)}"` : '';

  const activeGame = snap.activeGames[0];
  const gameTitle = activeGame ? `🎮 ${escapeHtml(activeGame.gameName)}` : 'Idle (No PC Game)';
  const gameSub = activeGame
    ? `Playing for ${formatDuration(activeGame.durationSeconds)} • Started ${formatDateTime(activeGame.startedAt)}`
    : live?.otherActivities?.[0]
      ? `${live.otherActivities[0].type}: ${live.otherActivities[0].name}`
      : 'Waiting for PC game activity';

  const activeVc = snap.activeVc;
  const vcTitle = activeVc ? `🔊 ${escapeHtml(activeVc.channelName)}` : 'Not in Voice';
  const vcSub = activeVc
    ? `In VC for ${formatDuration(activeVc.durationSeconds)} • Joined ${formatDateTime(activeVc.startedAt)}`
    : 'No active voice session';

  heroEl.innerHTML = `
    <div class="hero-top">
      <div class="hero-identity">
        <div class="hero-avatar">${avatar}</div>
        <div>
          <h2>${escapeHtml(u.displayName || u.username)}</h2>
          <div class="hero-sub">@${escapeHtml(u.username)}${tagPart}${customPart}</div>
        </div>
      </div>
      <span class="pill pill-live ${live?.presenceStatus === 'online' ? 'online' : ''}">
        ${escapeHtml(statusText)}${escapeHtml(platforms)}
      </span>
    </div>
    <div class="hero-grid">
      <div class="hero-box">
        <div class="hero-box-label">Current PC Game</div>
        <div class="hero-box-value">${gameTitle}</div>
        <div class="hero-box-detail">${escapeHtml(gameSub)}</div>
      </div>
      <div class="hero-box">
        <div class="hero-box-label">Voice Channel</div>
        <div class="hero-box-value">${vcTitle}</div>
        <div class="hero-box-detail">${escapeHtml(vcSub)}</div>
      </div>
      <div class="hero-box">
        <div class="hero-box-label">${data.xpStats ? 'Server Level &amp; EXP' : 'Tracked Messages'}</div>
        <div class="hero-box-value">${
          data.xpStats
            ? `Level ${data.xpStats.level} (${data.xpStats.rank ? `Rank #${data.xpStats.rank}` : 'Unranked'})`
            : `${data.messageStats.message_count.toLocaleString()} messages`
        }</div>
        <div class="hero-box-detail">${
          data.xpStats
            ? `${data.xpStats.totalXp.toLocaleString()} / ${data.xpStats.nextLevelTotalXp.toLocaleString()} EXP · ${data.xpStats.progressPercent}%`
            : `Last message: ${escapeHtml(formatDateTime(data.messageStats.last_message_at))}`
        }</div>
      </div>
    </div>
  `;

  const recentGamesEl = document.getElementById('recent-games-list');
  recentGamesEl.innerHTML =
    data.recentGames.length > 0
      ? data.recentGames
          .map(
            (g, i) => `
          <div class="list-row">
            <div class="list-row-main">
              <div class="list-row-title">${i + 1}. ${escapeHtml(g.gameName)} ${g.playCount > 1 ? `(${g.playCount}x)` : ''}</div>
              <div class="list-row-sub">
                ${g.isActive ? '<span class="live-tag">Playing now</span> · ' : ''}${escapeHtml(formatDateTime(g.isActive ? g.startedAt : g.endedAt))}
              </div>
            </div>
            <span class="list-row-metric">${escapeHtml(formatDuration(g.totalSeconds))}</span>
          </div>`
          )
          .join('')
      : '<div class="empty-state">No PC game sessions recorded yet.</div>';

  const recentVcEl = document.getElementById('recent-vc-list');
  recentVcEl.innerHTML =
    data.recentVc.length > 0
      ? data.recentVc
          .map(
            (v, i) => `
          <div class="list-row">
            <div class="list-row-main">
              <div class="list-row-title">${i + 1}. ${escapeHtml(v.channelName)} ${v.visitCount > 1 ? `(${v.visitCount}x)` : ''}</div>
              <div class="list-row-sub">
                ${v.isActive ? '<span class="live-tag">In VC now</span> · ' : ''}${escapeHtml(formatDateTime(v.isActive ? v.startedAt : v.endedAt))}
              </div>
            </div>
            <span class="list-row-metric">${escapeHtml(formatDuration(v.totalSeconds))}</span>
          </div>`
          )
          .join('')
      : '<div class="empty-state">No voice sessions recorded yet.</div>';

  const rotationEl = document.getElementById('rotation-list');
  rotationEl.innerHTML =
    data.rotation.length > 0
      ? data.rotation
          .map(
            (g, i) => `
          <div class="list-row">
            <div class="list-row-main">
              <div class="list-row-title">${i + 1}. ${escapeHtml(g.gameName)}</div>
              <div class="list-row-sub">Total Played: ${escapeHtml(formatHours(g.totalSeconds))} · Last: ${escapeHtml(formatDateTime(g.lastPlayedAt))}</div>
            </div>
            <span class="list-row-metric">${escapeHtml(formatDuration(g.totalSeconds))}</span>
          </div>`
          )
          .join('')
      : '<div class="empty-state">No games in this rotation window.</div>';

  const hoursEl = document.getElementById('hours-bars');
  const maxGameSec = Math.max(1, ...(data.highestHours.map((g) => g.totalSeconds) || [1]));
  hoursEl.innerHTML =
    data.highestHours.length > 0
      ? data.highestHours
          .map((g) => {
            const pct = Math.max(4, Math.round((g.totalSeconds / maxGameSec) * 100));
            return `
            <div>
              <div class="bar-item-head">
                <strong>${escapeHtml(g.gameName)}</strong>
                <span>${escapeHtml(formatHours(g.totalSeconds))} (${g.playCount}x)</span>
              </div>
              <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
            </div>`;
          })
          .join('')
      : '<div class="empty-state">No PC gaming hours yet.</div>';

  const mvc = data.mostVc;
  document.getElementById('mvc-summary-badge').textContent = `${mvc.sessionCount} sessions · ${formatDuration(mvc.totalSeconds)}`;
  const mvcChannelsEl = document.getElementById('mvc-channels-list');
  const maxVcSec = Math.max(1, ...(mvc.topChannels.map((c) => c.totalSeconds) || [1]));
  mvcChannelsEl.innerHTML =
    mvc.topChannels.length > 0
      ? mvc.topChannels
          .map((c) => {
            const pct = Math.max(4, Math.round((c.totalSeconds / maxVcSec) * 100));
            return `
            <div>
              <div class="bar-item-head">
                <strong>${escapeHtml(c.channelName)}</strong>
                <span>${escapeHtml(formatDuration(c.totalSeconds))} (${c.visitCount} visits)</span>
              </div>
              <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
            </div>`;
          })
          .join('')
      : '<div class="empty-state">No VC channels recorded yet.</div>';

  const chartEl = document.getElementById('peak-hours-chart');
  const buckets = mvc.hourBuckets || [];
  const maxHourSec = Math.max(1, ...(buckets.map((b) => b.totalSeconds) || [1]));
  chartEl.innerHTML = buckets
    .map((b) => {
      const hasData = b.totalSeconds > 0;
      const heightPct = hasData ? Math.max(10, Math.round((b.totalSeconds / maxHourSec) * 100)) : 4;
      const title = `${formatHourRange(b.hour)}: ${formatDuration(b.totalSeconds)} (${b.sessionCount} sessions)`;
      return `
        <div class="hour-col" title="${escapeHtml(title)}">
          <div class="hour-bar ${hasData ? '' : 'empty'}" style="height:${heightPct}%"></div>
          <span class="hour-label">${b.hour % 3 === 0 ? b.hour : ''}</span>
        </div>`;
    })
    .join('');

  const topPeakEl = document.getElementById('peak-hours-top');
  topPeakEl.innerHTML =
    mvc.peakHours.length > 0
      ? mvc.peakHours
          .slice(0, 4)
          .map(
            (h, i) => `
          <div class="list-row">
            <div class="list-row-main">
              <div class="list-row-title">${i + 1}. ${escapeHtml(formatHourRange(h.hour))}</div>
              <div class="list-row-sub">${h.sessionCount} session(s)</div>
            </div>
            <span class="list-row-metric">${escapeHtml(formatDuration(h.totalSeconds))}</span>
          </div>`
          )
          .join('')
      : '';
}

async function loadSelectedPlayer() {
  if (!state.selectedUserId || !state.overview?.auth?.loggedIn) return;
  const params = new URLSearchParams({
    days: String(state.rotationDays),
  });
  if (state.selectedGuildId) params.set('guildId', state.selectedGuildId);
  try {
    const data = await fetchJson(`/api/player/${encodeURIComponent(state.selectedUserId)}?${params.toString()}`);
    renderPlayerDetail(data);
  } catch (err) {
    console.error('Failed to load player:', err);
  }
}

async function loadCompleteLeaderboard() {
  const params = new URLSearchParams({
    page: String(state.lbPage),
    pageSize: '10',
  });
  if (state.lbGuildId) params.set('guildId', state.lbGuildId);
  if (state.lbSearch.trim()) params.set('q', state.lbSearch.trim());

  try {
    const data = await fetchJson(`/api/leaderboard?${params.toString()}`);
    state.lbData = data;
    if (data.guild?.id && !state.lbGuildId) {
      state.lbGuildId = data.guild.id;
    }
    state.lbPage = data.page || 1;
    state.lbTotalPages = data.totalPages || 1;
    renderCompleteLeaderboard(data);
  } catch (err) {
    console.error('Failed to load complete leaderboard:', err);
  }
}

function renderCompleteLeaderboard(data) {
  const guildSelect = document.getElementById('lb-guild-select');
  const guilds = data.guilds || [];
  guildSelect.innerHTML = '';

  if (guilds.length === 0 && !data.guild) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Select a server...';
    guildSelect.appendChild(opt);
  } else {
    const optionsList = [...guilds];
    if (data.guild && !optionsList.some((g) => g.id === data.guild.id)) {
      optionsList.unshift(data.guild);
    }
    for (const g of optionsList) {
      const opt = document.createElement('option');
      opt.value = g.id;
      opt.textContent = g.name || g.id;
      if (g.id === (data.guild?.id || state.lbGuildId)) opt.selected = true;
      guildSelect.appendChild(opt);
    }
  }

  const titleEl = document.getElementById('lb-view-title');
  const subEl = document.getElementById('lb-view-subtitle');
  titleEl.textContent = data.guild ? `XP Leaderboard • ${data.guild.name}` : 'XP Leaderboard';
  subEl.textContent = data.guild
    ? 'Complete server EXP leaderboard • Automatic tracking (no /link required)'
    : 'Log in with Discord or open a server leaderboard link to view EXP rankings';

  const summary = data.summary || { totalMembers: 0, totalXp: 0, topMember: null };
  document.getElementById('lb-kpi-members').textContent = (summary.totalMembers || 0).toLocaleString();
  document.getElementById('lb-kpi-xp').textContent = (summary.totalXp || 0).toLocaleString();
  document.getElementById('lb-kpi-top-name').textContent = summary.topMember
    ? summary.topMember.displayName || summary.topMember.username || summary.topMember.userId
    : '—';
  document.getElementById('lb-kpi-top-sub').textContent = summary.topMember
    ? `Level ${summary.topMember.level} · ${summary.topMember.totalXp.toLocaleString()} EXP`
    : 'No EXP earned yet';

  const pageText = `Page ${state.lbPage} / ${state.lbTotalPages}`;
  document.getElementById('lb-page-status').textContent = `${pageText} · ${data.totalItems || 0} member(s)`;
  document.getElementById('lb-page-indicator').textContent = pageText;

  document.getElementById('lb-first-btn').disabled = state.lbPage <= 1;
  document.getElementById('lb-prev-btn').disabled = state.lbPage <= 1;
  document.getElementById('lb-next-btn').disabled = state.lbPage >= state.lbTotalPages;
  document.getElementById('lb-last-btn').disabled = state.lbPage >= state.lbTotalPages;

  const listEl = document.getElementById('lb-complete-list');
  if (!data.guild) {
    listEl.innerHTML = `
      <div class="empty-state">
        No server selected yet. <a class="link-accent" href="/auth/login">Login with Discord</a> to browse your servers,
        or run <code>/xp</code> in Discord and click <strong>Click here for the complete leaderboard</strong>.
      </div>`;
    return;
  }

  const entries = data.entries || [];
  if (entries.length === 0) {
    listEl.innerHTML =
      '<div class="empty-state">No EXP earned in this server yet (or no matching members found).</div>';
    return;
  }

  listEl.innerHTML = entries
    .map((u) => {
      const rankBadge =
        u.rank === 1 ? '🥇' : u.rank === 2 ? '🥈' : u.rank === 3 ? '🥉' : `#${u.rank}`;
      const rankClass =
        u.rank === 1 ? 'top-1' : u.rank === 2 ? 'top-2' : u.rank === 3 ? 'top-3' : '';
      const name = u.displayName || u.username || `Member ${u.userId.slice(-4)}`;
      const handle = u.username ? `@${u.username}` : '';
      const avatar = u.avatarUrl
        ? `<img src="${escapeHtml(u.avatarUrl)}" alt="" />`
        : escapeHtml(name.slice(0, 2).toUpperCase());

      return `
        <div class="lb-entry ${rankClass}">
          <div class="lb-entry-left">
            <span class="lb-rank-badge">${rankBadge}</span>
            <div class="lb-avatar">${avatar}</div>
            <div class="lb-member-meta">
              <div class="lb-member-name">${escapeHtml(name)}</div>
              <div class="lb-member-sub">${escapeHtml(handle)}</div>
            </div>
          </div>
          <div class="lb-entry-right">
            <div class="lb-level-row">
              <span class="lb-level-pill">Level ${u.level}</span>
              <span class="lb-exp-text">${u.totalXp.toLocaleString()} / ${u.nextLevelTotalXp.toLocaleString()} EXP</span>
            </div>
            <div class="bar-track lb-progress-track">
              <div class="bar-fill" style="width:${Math.max(3, u.progressPercent || 0)}%"></div>
            </div>
          </div>
        </div>
      `;
    })
    .join('');
}

async function refreshAll() {
  const params = new URLSearchParams();
  if (state.selectedGuildId) params.set('guildId', state.selectedGuildId);
  try {
    const overview = await fetchJson(`/api/overview?${params.toString()}`);
    renderOverview(overview);
    if (state.route === 'dashboard') {
      await loadSelectedPlayer();
    } else if (state.route === 'leaderboard') {
      await loadCompleteLeaderboard();
    }
  } catch (err) {
    console.error('Failed to refresh dashboard:', err);
  }
}

function setupUiEvents() {
  renderCommandsCatalog();

  // Route buttons
  for (const btn of document.querySelectorAll('[data-route]')) {
    btn.addEventListener('click', () => {
      setRoute(btn.dataset.route);
    });
  }

  document.getElementById('nav-home-brand').addEventListener('click', (e) => {
    e.preventDefault();
    setRoute('home');
  });

  document.getElementById('hero-dashboard-btn').addEventListener('click', () => {
    setRoute('dashboard');
  });

  document.getElementById('feature-open-dash').addEventListener('click', () => {
    setRoute('dashboard');
  });

  document.getElementById('feature-open-lb').addEventListener('click', () => {
    setRoute('leaderboard');
  });

  const scrollToHomeSection = (id) => (e) => {
    if (state.route !== 'home') {
      e.preventDefault();
      setRoute('home');
      setTimeout(() => {
        document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
      }, 60);
    }
  };
  document.getElementById('nav-features-link').addEventListener('click', scrollToHomeSection('features'));
  document.getElementById('nav-commands-link').addEventListener('click', scrollToHomeSection('commands'));
  document.getElementById('footer-commands-link').addEventListener('click', scrollToHomeSection('commands'));

  document.getElementById('hero-oauth-btn').addEventListener('click', (e) => {
    if (state.overview?.auth?.loggedIn) {
      e.preventDefault();
      setRoute('servers');
    }
  });

  window.addEventListener('popstate', () => {
    const p = window.location.pathname;
    const target = p.startsWith('/dashboard')
      ? 'dashboard'
      : p.startsWith('/servers')
        ? 'servers'
        : p.startsWith('/leaderboard')
          ? 'leaderboard'
          : 'home';
    setRoute(target, { pushHistory: false });
  });

  document.getElementById('lb-guild-select').addEventListener('change', (e) => {
    state.lbGuildId = e.target.value || '';
    state.lbPage = 1;
    loadCompleteLeaderboard();
  });

  document.getElementById('lb-search').addEventListener('input', (e) => {
    state.lbSearch = e.target.value || '';
    state.lbPage = 1;
    loadCompleteLeaderboard();
  });

  document.getElementById('lb-refresh-btn').addEventListener('click', () => {
    loadCompleteLeaderboard();
  });

  document.getElementById('lb-first-btn').addEventListener('click', () => {
    state.lbPage = 1;
    loadCompleteLeaderboard();
  });

  document.getElementById('lb-prev-btn').addEventListener('click', () => {
    state.lbPage = Math.max(1, state.lbPage - 1);
    loadCompleteLeaderboard();
  });

  document.getElementById('lb-next-btn').addEventListener('click', () => {
    state.lbPage = Math.min(state.lbTotalPages, state.lbPage + 1);
    loadCompleteLeaderboard();
  });

  document.getElementById('lb-last-btn').addEventListener('click', () => {
    state.lbPage = Math.max(1, state.lbTotalPages);
    loadCompleteLeaderboard();
  });

  // Dashboard tabs
  for (const tabBtn of document.querySelectorAll('.tab')) {
    tabBtn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach((c) => c.classList.remove('active'));
      tabBtn.classList.add('active');
      document.getElementById(`tab-${tabBtn.dataset.tab}`).classList.add('active');
    });
  }

  document.getElementById('player-search').addEventListener('input', (e) => {
    state.search = e.target.value || '';
    renderPlayersList();
  });

  document.getElementById('guild-select').addEventListener('change', (e) => {
    state.selectedGuildId = e.target.value || '';
    refreshAll();
  });

  document.getElementById('rotation-days').addEventListener('change', (e) => {
    state.rotationDays = Number.parseInt(e.target.value, 10);
    loadSelectedPlayer();
  });

  document.getElementById('refresh-btn').addEventListener('click', () => {
    refreshAll();
  });

  const autoBtn = document.getElementById('auto-refresh-btn');
  const syncAutoBtn = () => {
    autoBtn.textContent = state.autoRefresh ? 'Live: ON' : 'Live: OFF';
    autoBtn.classList.toggle('active-live', state.autoRefresh);
  };
  syncAutoBtn();

  autoBtn.addEventListener('click', () => {
    state.autoRefresh = !state.autoRefresh;
    syncAutoBtn();
  });

  const urlParams = new URLSearchParams(window.location.search);
  const linkedId = urlParams.get('linked');
  const authError = urlParams.get('auth_error');
  const queryGuildId = (urlParams.get('guildId') || '').trim();
  const banner = document.getElementById('linked-banner');

  if (queryGuildId) {
    state.lbGuildId = queryGuildId;
    state.selectedGuildId = queryGuildId;
  }

  if (authError) {
    const errorMessages = {
      oauth_unconfigured:
        'Discord Login needs CLIENT_SECRET set in .env (and your callback URL added under Discord Developer Portal → OAuth2 → Redirects).',
      invalid_state: 'Discord login session expired. Please click Login with Discord again.',
      token_exchange_failed:
        'Discord OAuth2 code exchange failed. Make sure this exact URL + /auth/callback is listed in Discord Developer Portal → OAuth2 → Redirects.',
      user_fetch_failed: 'Could not read your Discord profile. Please try logging in again.',
    };
    banner.textContent = errorMessages[authError] || 'Discord login failed. Please try again.';
    banner.classList.add('error');
    banner.classList.remove('hidden');
    window.history.replaceState({ route: 'home' }, document.title, '/');
  } else if (linkedId) {
    state.selectedUserId = linkedId;
    banner.textContent =
      'Logged in with Discord! Your account is linked—choose a server below to add Monitor or open its dashboard.';
    banner.classList.remove('error');
    banner.classList.remove('hidden');
    setRoute('servers', { pushHistory: false });
    window.history.replaceState({ route: 'servers' }, document.title, '/servers');
  } else if (window.location.pathname.startsWith('/dashboard')) {
    setRoute('dashboard', { pushHistory: false });
  } else if (window.location.pathname.startsWith('/servers')) {
    setRoute('servers', { pushHistory: false });
  } else if (window.location.pathname.startsWith('/leaderboard') || window.location.hash === '#leaderboard') {
    setRoute('leaderboard', { pushHistory: false });
  }

  state.refreshTimer = setInterval(() => {
    if (state.autoRefresh) refreshAll();
  }, 10000);
}

setupUiEvents();
refreshAll();
