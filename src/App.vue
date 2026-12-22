<template>
  <el-config-provider :locale="zhCn">
    <!-- PAGE 1: SPLIT ARCHITECTURAL LOGIN -->
    <div v-if="!authenticated" class="auth-split">
      <aside class="auth-showcase">
        <div class="auth-brand">
          <BrandIcon :size="44" />
          <div class="auth-brand-text">
            <strong>AnyRouter</strong>
            <span>INSIGHTS CONSOLE</span>
          </div>
        </div>

        <div class="auth-hero">
          <span class="auth-kicker"><i></i>本地私有部署 · 实时遥测</span>
          <h1>掌控每一次 API 调用与额度脉动</h1>
          <p>在一个极简高速的本地控制台里，统一追踪多账号额度余额、消费热力分布、每日定时签到与版本升级。</p>

          <div class="auth-pillars">
            <div class="auth-pillar">
              <span class="auth-pillar-icon"><el-icon><DataLine /></el-icon></span>
              <div>
                <strong>消费热力图与多维统计</strong>
                <span>支持日/周/月与额度/请求双维度切换，点击格子直达当日明细。</span>
              </div>
            </div>
            <div class="auth-pillar">
              <span class="auth-pillar-icon"><el-icon><Calendar /></el-icon></span>
              <div>
                <strong>北京时间自动签到调度</strong>
                <span>按账号独立安排每日签到计划，自动校验奖励与前后余额变动。</span>
              </div>
            </div>
            <div class="auth-pillar">
              <span class="auth-pillar-icon"><el-icon><Lock /></el-icon></span>
              <div>
                <strong>凭据全程本地加密存储</strong>
                <span>访问令牌与验证 Cookie 仅加密保存在本机服务端，不经过任何第三方。</span>
              </div>
            </div>
          </div>
        </div>

        <div class="auth-footnote">
          <el-icon><Lock /></el-icon>
          <span>AnyRouter Insights · Local Encrypted Telemetry</span>
        </div>
      </aside>

      <main class="auth-stage">
        <section class="auth-card">
          <p class="auth-card-eyebrow">Admin Sign In</p>
          <h2>登录管理台</h2>
          <p class="auth-card-sub">输入管理账号和密码以进入工作区。</p>

          <div v-if="localLoginUsername" class="local-login-password">
            <div class="local-login-password-top">
              <span>检测到本机管理账号</span>
              <el-button text type="primary" size="small" @click="loginUsername = localLoginUsername">填入账号</el-button>
            </div>
            <code>{{ localLoginUsername }}</code>
          </div>

          <el-form label-position="top" @submit.prevent="login">
            <el-form-item label="管理账号">
              <el-input
                v-model="loginUsername"
                autocomplete="username"
                placeholder="输入管理账号（默认 admin）"
              />
            </el-form-item>
            <el-form-item label="管理密码">
              <el-input
                v-model="loginPassword"
                type="password"
                show-password
                autocomplete="current-password"
                placeholder="输入管理密码"
                @keyup.enter="login"
              />
            </el-form-item>
            <el-button type="primary" class="wide-button" :loading="loginBusy" @click="login">进入控制台</el-button>
          </el-form>
          <p v-if="loginError" class="form-error" role="alert">{{ loginError }}</p>
          <p class="auth-card-note">凭据仅保存于此电脑的服务端数据目录。</p>
        </section>
      </main>
    </div>

    <!-- MAIN SHELL: TOP COMMAND HEADER + CANVAS -->
    <div v-else class="shell">
      <header class="command-header">
        <div class="command-header-inner">
          <button type="button" class="header-brand" @click="selectView('overview')">
            <BrandIcon :size="34" />
            <div>
              <strong>AnyRouter</strong>
              <span>INSIGHTS</span>
            </div>
          </button>

          <nav class="top-nav" aria-label="主导航">
            <button
              v-for="item in navItems"
              :key="item.key"
              type="button"
              class="top-nav-item"
              :class="{ 'is-active': activeView === item.key }"
              @click="selectView(item.key)"
            >
              <el-icon><component :is="item.icon" /></el-icon>
              <span>{{ item.label }}</span>
            </button>
          </nav>

          <div class="header-controls">
            <div v-if="activeView !== 'updates'" class="scope-pill">
              <span class="status-dot" :class="summary && !summary.stale && accounts.length ? 'connected' : ''"></span>
              <el-select
                v-model="activeAccountId"
                clearable
                placeholder="全部账号"
                class="account-switcher"
                aria-label="当前账号"
                @change="switchAccount"
              >
                <el-option label="全部账号" value="" />
                <el-option v-for="account in accounts" :key="account.id" :label="account.name" :value="account.id" />
              </el-select>
            </div>

            <el-tooltip v-if="activeView !== 'updates'" :content="activeAccountId ? '编辑账号资料' : '添加账号'" placement="bottom">
              <button
                type="button"
                class="header-icon-btn"
                :aria-label="activeAccountId ? '账号资料' : '添加账号'"
                @click="currentAccount ? editAccount(currentAccount) : openSettings()"
              >
                <el-icon><component :is="activeAccountId ? EditPen : Plus" /></el-icon>
              </button>
            </el-tooltip>

            <el-button
              v-if="activeView !== 'updates'"
              type="primary"
              class="header-refresh-btn"
              :icon="Refresh"
              :loading="refreshing || loadingSummary || loadingLogs"
              :disabled="!accounts.length"
              @click="refreshData()"
            >
              <span>{{ activeAccountId ? '刷新' : '刷新全部' }}</span>
            </el-button>

            <el-tooltip content="退出管理台" placement="bottom">
              <button type="button" class="header-icon-btn is-danger" aria-label="退出管理台" @click="logout">
                <el-icon><SwitchButton /></el-icon>
              </button>
            </el-tooltip>
          </div>
        </div>
      </header>

      <nav class="mobile-dock" aria-label="移动导航">
        <button
          v-for="item in navItems"
          :key="item.key"
          type="button"
          class="mobile-dock-item"
          :class="{ 'is-active': activeView === item.key }"
          @click="selectView(item.key)"
        >
          <el-icon><component :is="item.icon" /></el-icon>
          <span>{{ item.shortLabel }}</span>
        </button>
      </nav>

      <main class="workspace-main">
        <header class="page-banner">
          <div class="page-banner-copy">
            <h1>{{ pageTitle }}</h1>
            <p>{{ pageDescription }}</p>
          </div>
          <div class="page-banner-meta">
            <span v-if="activeView === 'requests' && loadingUsage && usageStatistics" class="sync-badge" role="status">正在更新消耗统计</span>
            <span v-else-if="!['updates', 'requests'].includes(activeView) && summary?.fetchedAt" class="sync-badge" role="status">
              <span class="status-dot" :class="{ connected: !summary.stale && !summary.partial }"></span>
              <span>{{ syncLabel }} · {{ formatTime(summary.fetchedAt) }}</span>
            </span>
            <el-button v-if="activeView === 'accounts'" type="primary" :icon="Plus" @click="openSettings()">添加账号</el-button>
          </div>
        </header>

        <div v-if="pageError && activeView !== 'updates'" class="page-alert">
          <el-icon><WarningFilled /></el-icon>
          <span>{{ pageError }}</span>
          <el-button text type="primary" @click="currentAccount ? editAccount(currentAccount) : selectView('accounts')">检查凭据</el-button>
        </div>

        <div v-if="shownIssues.length && activeView !== 'updates'" class="account-issues" role="status">
          <strong v-if="activeView !== 'requests' && summary?.stale">同步失败，正在显示上次保存的数据</strong>
          <strong v-else>{{ activeAccountId ? '该账号数据读取未完成' : '部分账号读取未完成，汇总仅包含可用数据' }}</strong>
          <div v-for="issue in shownIssues" :key="issue.accountId" class="account-issue">
            <span>
              {{ issue.accountName }} · {{ issue.error }}
              <small v-if="issue.diagnostic">上游 HTTP {{ issue.diagnostic.upstreamStatus }} · {{ issue.diagnostic.endpoint }} · 检测于 {{ formatTime(issue.diagnostic.observedAt) }}</small>
            </span>
            <div class="account-issue-actions">
              <el-button v-if="issue.diagnostic?.kind !== 'rate-limit'" text type="primary" @click="editAccount(accounts.find(account => account.id === issue.accountId))">补充凭据</el-button>
              <el-button v-if="issue.diagnostic?.kind === 'captcha'" tag="a" :href="accounts.find(account => account.id === issue.accountId)?.origin" target="_blank" rel="noopener noreferrer" text type="primary">打开站点手动验证</el-button>
            </div>
          </div>
        </div>

        <Transition name="page" mode="out-in">
          <div :key="activeView" class="view-content">
            <!-- PAGE 2: OVERVIEW — BENTO COMMAND BOARD -->
            <template v-if="activeView === 'overview'">
              <section v-if="!accounts.length && !loadingSummary" class="welcome-hero">
                <div class="welcome-hero-left">
                  <div class="welcome-hero-icon"><el-icon><Connection /></el-icon></div>
                  <div>
                    <h2>连接你的第一个账号</h2>
                    <p>添加 AnyRouter / New-API 或 Sub2API 账号，统一查看可用余额和每日签到奖励。</p>
                  </div>
                </div>
                <el-button type="primary" size="large" @click="openSettings">配置账号<el-icon class="el-icon--right"><ArrowRight /></el-icon></el-button>
              </section>

              <template v-if="summary?.user && accounts.length">
                <section class="bento-top">
                  <article class="hero-balance-panel">
                    <div class="hero-balance-top">
                      <span class="hero-scope-chip">
                        <el-icon><UserFilled /></el-icon>
                        <template v-if="activeAccountId">
                          {{ summary.user.username || `账号 ${summary.user.id}` }}
                          <small>ID {{ summary.user.id }}<template v-if="summary.user.group"> · {{ summary.user.group }}</template></small>
                        </template>
                        <template v-else>
                          全部账号汇总
                          <small>{{ summary.loadedAccountCount }} / {{ summary.accountCount }} 已读取</small>
                        </template>
                      </span>

                      <span v-if="activeAccountId" class="hero-auth-badge">
                        {{ authLabel(summary.authSource) }}
                      </span>
                      <span v-else-if="summary.stale" class="hero-auth-badge is-warn">历史快照</span>
                      <span v-else-if="summary.partial" class="hero-auth-badge is-warn">部分数据</span>
                      <span v-else class="hero-auth-badge">{{ summary.cached ? '已保存快照' : '全部在线' }}</span>
                    </div>

                    <div class="hero-balance-figure">
                      <span>当前可用总额度</span>
                      <strong>{{ currency(summary.user.quota) }}</strong>
                    </div>

                    <div class="hero-telemetry-strip">
                      <div class="hero-stat-item">
                        <span>历史累计消耗</span>
                        <strong>{{ currency(summary.user.usedQuota) }}</strong>
                      </div>
                      <div class="hero-stat-item">
                        <span>累计 API 请求</span>
                        <strong>{{ number(summary.user.requestCount) }}</strong>
                      </div>
                      <div class="hero-stat-item">
                        <span>{{ checkinPeriod }}签到状态</span>
                        <strong>{{ checkinTodayLabel }}</strong>
                      </div>
                    </div>
                  </article>

                  <div class="bento-side-stack">
                    <article class="bento-tile">
                      <div class="bento-tile-head">
                        <span class="bento-tile-label">
                          <span class="bento-icon-badge emerald"><el-icon><Calendar /></el-icon></span>
                          本月签到完成度
                        </span>
                        <el-tag size="small" :type="checkinProgressPercent === 100 ? 'success' : 'info'" effect="light" round>{{ checkinTodayLabel }}</el-tag>
                      </div>
                      <div class="bento-big-row">
                        <strong>{{ summary.checkin?.checkinCount ?? '—' }}<small v-if="summary.checkin?.checkinCount != null">次签到</small></strong>
                        <span class="reward-amount" v-if="summary.checkin?.totalQuota != null">+{{ currency(summary.checkin.totalQuota) }}</span>
                      </div>
                      <div class="progress-track">
                        <div class="progress-fill emerald" :style="{ width: checkinProgressPercent + '%' }"></div>
                      </div>
                      <div class="bento-foot">
                        <span>{{ summary.checkin?.month || currentMonth }} 奖励统计</span>
                        <button type="button" class="text-link-btn" @click="selectView('checkins')">进入签到台<el-icon><ArrowRight /></el-icon></button>
                      </div>
                    </article>

                    <article class="bento-tile">
                      <div class="bento-tile-head">
                        <span class="bento-tile-label">
                          <span class="bento-icon-badge cobalt"><el-icon><DataLine /></el-icon></span>
                          {{ activeAccountId ? '额度换算与连接' : '账号接入健康度' }}
                        </span>
                        <el-tag size="small" type="primary" effect="light" round>{{ siteHost || '多站点' }}</el-tag>
                      </div>
                      <div class="bento-big-row">
                        <strong v-if="activeAccountId">{{ summary.user.quotaPerUnit ? `1 : ${number(summary.user.quotaPerUnit)}` : '未获取' }}</strong>
                        <strong v-else>{{ summary.loadedAccountCount }}<small>/ {{ summary.accountCount }} 个在线</small></strong>
                      </div>
                      <div class="progress-track">
                        <div class="progress-fill" :style="{ width: activeAccountId ? '100%' : accountHealthPercent + '%' }"></div>
                      </div>
                      <div class="bento-foot">
                        <span v-if="isSub2Api">Sub2API · 美元余额</span>
                        <span v-else>{{ activeAccountId ? '按站点额度比例换算' : '支持多站点独立换算比例' }}</span>
                        <button type="button" class="text-link-btn" @click="selectView('requests')">查看消耗热力图<el-icon><ArrowRight /></el-icon></button>
                      </div>
                    </article>
                  </div>
                </section>

                <section class="bento-bottom">
                  <article class="panel-card">
                    <div class="panel-card-head">
                      <div>
                        <h3>{{ activeAccountId ? '账户详情规格' : '各账号可用额度分布' }}</h3>
                        <p>{{ activeAccountId ? `来自 ${siteLabel(currentAccount)} 的最近快照` : '点击任意账号可直接切换至单账号视图' }}</p>
                      </div>
                      <button type="button" class="text-link-btn" @click="selectView(activeAccountId ? 'requests' : 'accounts')">
                        {{ activeAccountId ? '请求记录' : '全部账号' }}<el-icon><ArrowRight /></el-icon>
                      </button>
                    </div>

                    <div v-if="!activeAccountId" class="share-list">
                      <button
                        v-for="item in accountShareRows"
                        :key="item.id"
                        type="button"
                        class="share-row"
                        @click="activateAccount(item.id)"
                      >
                        <div class="share-row-top">
                          <span class="share-row-name">
                            <span class="status-dot" :class="{ connected: !item.lastSyncError && item.summary }"></span>
                            <span>{{ item.name }}</span>
                          </span>
                          <span class="share-row-value">{{ currency(item.quota) }}</span>
                        </div>
                        <div class="progress-track">
                          <div class="progress-fill" :style="{ width: item.percent + '%' }"></div>
                        </div>
                        <div class="share-row-meta">
                          <span>{{ item.siteType === 'sub2api' ? 'Sub2API · ' : '' }}累计消耗 {{ currency(item.usedQuota) }} · {{ number(item.requestCount) }} 次请求</span>
                          <span>占比 {{ item.percent }}%</span>
                        </div>
                      </button>
                    </div>

                    <div v-else class="spec-list">
                      <div class="spec-row"><span>可用额度</span><strong>{{ currency(summary.user.quota) }}</strong></div>
                      <div class="spec-row" v-if="isSub2Api"><span>站点类型</span><strong>Sub2API</strong></div>
                      <div class="spec-row"><span>历史累计消耗</span><strong>{{ currency(summary.user.usedQuota) }}</strong></div>
                      <div class="spec-row" v-if="isSub2Api"><span>账号状态</span><strong>{{ summary.user.status ?? '—' }}</strong></div>
                      <div class="spec-row" v-else><span>用户套餐分组</span><strong>{{ summary.user.group || '—' }}</strong></div>
                      <div class="spec-row"><span>额度换算比例</span><strong>{{ summary.user.quotaPerUnit ? `1 / ${number(summary.user.quotaPerUnit)}` : '未获取' }}</strong></div>
                      <div class="spec-row"><span>认证方式</span><strong>{{ authLabel(summary.authSource) }}</strong></div>
                      <div class="spec-row"><span>{{ checkinPeriod }}签到</span><el-tag size="small" :type="checkedInCount ? 'success' : 'info'" effect="light">{{ checkinTodayLabel }}</el-tag></div>
                    </div>
                  </article>

                  <article class="panel-card">
                    <div class="panel-card-head">
                      <div>
                        <h3>近期签到动态</h3>
                        <p>{{ summary.checkin?.month || currentMonth }} 奖励入账记录</p>
                      </div>
                      <button type="button" class="text-link-btn" @click="selectView('checkins')">全部记录<el-icon><ArrowRight /></el-icon></button>
                    </div>

                    <div v-if="summary.checkin?.records?.length" class="feed-list">
                      <div v-for="record in summary.checkin.records.slice(0, 6)" :key="(record.accountId || activeAccountId) + record.date" class="feed-item">
                        <div class="feed-item-left">
                          <span class="feed-dot"><el-icon><Check /></el-icon></span>
                          <div class="feed-item-meta">
                            <strong>{{ !activeAccountId ? record.accountName : '每日签到奖励' }}</strong>
                            <span>{{ record.date }}</span>
                          </div>
                        </div>
                        <span class="feed-reward">+{{ currency(record.reward) }}</span>
                      </div>
                    </div>
                    <el-empty v-else :description="summary.checkin?.protocol === 'none' ? '站点不支持签到' : summary.checkin?.available ? '本月暂无签到记录' : '暂时无法读取签到信息'" :image-size="64" />
                  </article>
                </section>

                <p v-if="hasMissingTotals" class="source-note">部分账号未返回累计数据，累计消耗和请求次数仅汇总已获取的数值。</p>
                <p v-else class="source-note">{{ activeAccountId ? '显示上次同步的账号数据，点击刷新可立即重新读取。' : '汇总已按各账号站点额度换算比例统一折算，点击任意账号可下钻查看明细。' }}</p>
              </template>

              <div v-if="loadingSummary && !summary" class="skeleton-bento" role="status" aria-label="正在读取账号数据">
                <el-skeleton :rows="5" animated />
                <el-skeleton :rows="5" animated />
              </div>
            </template>

            <!-- PAGE 3: ACCOUNTS MONITOR — PORTFOLIO KPI + RICH SPLIT CARDS -->
            <template v-else-if="activeView === 'accounts'">
              <template v-if="accounts.length">
                <section class="portfolio-kpi-bar">
                  <div class="portfolio-kpi">
                    <span>接入账号总数</span>
                    <strong>{{ visibleAccounts.length }}</strong>
                  </div>
                  <div class="portfolio-kpi is-emerald">
                    <span>在线已连接</span>
                    <strong>{{ connectedAccountCount }} / {{ visibleAccounts.length }}</strong>
                  </div>
                  <div class="portfolio-kpi is-accent">
                    <span>汇总可用额度</span>
                    <strong>{{ currency(portfolioTotalQuota) }}</strong>
                  </div>
                  <div class="portfolio-kpi">
                    <span>已开启自动签到</span>
                    <strong>{{ scheduledAccountCount }} / {{ visibleAccounts.length }}</strong>
                  </div>
                </section>

                <TransitionGroup name="card-list" tag="section" class="account-grid">
                  <article
                    v-for="(account, index) in visibleAccounts"
                    :key="account.id"
                    class="account-card"
                    :class="{ 'account-card-active': account.id === activeAccountId }"
                    :style="{ '--card-delay': Math.min(index, 6) * 40 + 'ms' }"
                  >
                    <div class="account-card-head">
                      <div class="account-identity">
                        <span class="account-monogram">{{ account.name.slice(0, 1).toUpperCase() }}</span>
                        <div>
                          <h3>{{ account.name }}</h3>
                          <p>{{ siteLabel(account) }} · ID {{ account.userId || '—' }} · {{ hostOf(account.origin) }}</p>
                        </div>
                      </div>
                      <el-tag v-if="account.lastSyncError" size="small" type="warning" effect="light" round>需检查</el-tag>
                      <el-tag v-else-if="account.summary" size="small" type="success" effect="light" round>已连接</el-tag>
                      <el-tag v-else size="small" effect="plain" round>待读取</el-tag>
                    </div>

                    <div class="account-split-body">
                      <div class="account-balance-col" :class="{ 'account-balance-empty': !account.summary }">
                        <span>可用额度</span>
                        <strong>{{ currency(account.summary?.user?.quota) }}</strong>
                      </div>
                      <div class="account-mini-stats">
                        <template v-if="account.siteType === 'sub2api'">
                          <div class="account-mini-row"><span>账号状态</span><strong>{{ account.summary?.user?.status ?? '—' }}</strong></div>
                          <div class="account-mini-row"><span>累计签到</span><strong>{{ number(account.summary?.checkin?.totalCheckins) }}</strong></div>
                        </template>
                        <template v-else>
                          <div class="account-mini-row"><span>累计消耗</span><strong>{{ currency(account.summary?.user?.usedQuota) }}</strong></div>
                          <div class="account-mini-row"><span>API 请求</span><strong>{{ number(account.summary?.user?.requestCount) }}</strong></div>
                        </template>
                        <div class="account-mini-row"><span>本月签到</span><strong>{{ account.summary?.checkin?.month === currentMonth ? account.summary.checkin.checkinCount ?? '—' : '—' }}</strong></div>
                      </div>
                    </div>

                    <div v-if="account.summary?.fetchedAt" class="account-meta-line">
                      <span>{{ account.lastSyncError ? '上次成功读取' : '最近同步' }} {{ formatTime(account.summary.fetchedAt) }}</span>
                      <span>{{ authLabel(account.summary.authSource) }}</span>
                    </div>

                    <p v-if="account.lastSyncError" class="account-sync-error">{{ account.lastSyncError }}</p>
                    <el-button
                      v-if="account.lastSyncDiagnostic?.kind === 'captcha'"
                      tag="a"
                      :href="account.origin"
                      target="_blank"
                      rel="noopener noreferrer"
                      text
                      type="primary"
                      style="align-self: flex-start; margin-top: 6px"
                    >打开站点手动验证</el-button>

                    <div v-if="account.summary?.checkin?.protocol === 'none'" class="account-meta-line">站点不支持签到</div>
                    <button v-else type="button" class="account-schedule-btn" :aria-label="account.name + ' 签到设置'" @click="openCheckinSettings(account)">
                      <span class="schedule-btn-icon"><el-icon><Clock /></el-icon></span>
                      <div>
                        <strong>{{ account.checkinSchedule?.enabled ? '每日 ' + account.checkinSchedule.time + ' 自动签到' : '定时签到未开启' }}</strong>
                        <small v-if="account.todayCheckin?.status === 'confirmed'">{{ account.summary?.checkin?.resetHour ? '本周期' : '今日' }}已签到 · 点击调整计划</small>
                        <small v-else>点击配置北京时间签到计划</small>
                      </div>
                      <el-icon class="schedule-btn-arrow"><ArrowRight /></el-icon>
                    </button>

                    <div class="account-card-foot">
                      <el-button text type="primary" @click="activateAccount(account.id)">进入账号总览<el-icon class="el-icon--right"><ArrowRight /></el-icon></el-button>
                      <div class="account-foot-tools">
                        <el-button text :icon="EditPen" @click="editAccount(account)">资料</el-button>
                        <el-tooltip content="刷新账号" placement="top">
                          <el-button text circle :icon="Refresh" :aria-label="'刷新 ' + account.name" :disabled="refreshing" @click="refreshData(account.id)" />
                        </el-tooltip>
                        <el-tooltip content="删除账号" placement="top">
                          <el-button text circle class="delete-account-button" :icon="Delete" :aria-label="'删除 ' + account.name" @click="deleteAccount(account)" />
                        </el-tooltip>
                      </div>
                    </div>
                  </article>
                </TransitionGroup>
              </template>

              <el-empty v-else description="添加账号以开始监控">
                <el-button type="primary" :icon="Plus" @click="openSettings()">添加账号</el-button>
              </el-empty>
            </template>

            <!-- PAGE 4: REQUEST LOGS — HEATMAP-FIRST WORKSPACE -->
            <template v-else-if="activeView === 'requests'">
              <section class="requests-toolbar">
                <div class="range-presets" aria-label="快捷时间范围">
                  <button
                    v-for="preset in rangePresets"
                    :key="preset.days"
                    type="button"
                    class="preset-pill"
                    :class="{ 'is-active': activePresetDays === preset.days }"
                    @click="applyRangePreset(preset.days)"
                  >
                    {{ preset.label }}
                  </button>
                </div>
                <div class="requests-date-controls">
                  <div v-if="isMobile" class="mobile-date-range">
                    <el-date-picker
                      v-model="dateRange[0]"
                      type="date"
                      value-format="YYYY-MM-DD"
                      :clearable="false"
                      start-placeholder="开始日期"
                      aria-label="开始日期"
                      @change="normalizeDateRange('start')"
                    />
                    <span aria-hidden="true">至</span>
                    <el-date-picker
                      v-model="dateRange[1]"
                      type="date"
                      value-format="YYYY-MM-DD"
                      :clearable="false"
                      end-placeholder="结束日期"
                      aria-label="结束日期"
                      @change="normalizeDateRange('end')"
                    />
                  </div>
                  <el-date-picker
                    v-else
                    v-model="dateRange"
                    type="daterange"
                    value-format="YYYY-MM-DD"
                    range-separator="至"
                    start-placeholder="开始日期"
                    end-placeholder="结束日期"
                    :clearable="false"
                  />
                  <el-button type="primary" :icon="Search" :loading="loadingLogs || loadingUsage" @click="loadRequests()">查询</el-button>
                </div>
              </section>

              <RequestUsage
                :statistics="usageStatistics"
                :loading="loadingUsage && !usageStatistics"
                :error="usageError"
                :selected-date="selectedUsageDate"
                :is-mobile="isMobile"
                @update:selected-date="changeUsageDate"
                @view-day="viewUsageDay"
                @select-account="switchAccount"
              />

              <el-card class="table-card" shadow="never">
                <div class="table-topline">
                  <h2>请求明细</h2>
                  <span>{{ logIssues.length ? '已读取账号共' : '共' }} <strong>{{ logTotal.toLocaleString() }}</strong> 条记录</span>
                </div>
                <div v-if="isMobile" v-loading="loadingLogs" class="mobile-record-list logs-mobile-list">
                  <article v-for="(row, index) in logs" :key="row.id || row.createdAt || index" class="mobile-record-card">
                    <div class="mobile-record-head">
                      <span v-if="!activeAccountId" class="mobile-record-account">{{ row.accountName || '—' }}</span>
                      <time>{{ formatTime(row.createdAt) }}</time>
                    </div>
                    <div class="mobile-record-main">
                      <span class="model-code">{{ row.model || '—' }}</span>
                      <strong>{{ currency(row.quota) }}</strong>
                    </div>
                    <div class="mobile-record-meta">
                      <span>输入 Token <strong>{{ number(row.promptTokens) }}</strong></span>
                      <span>输出 Token <strong>{{ number(row.completionTokens) }}</strong></span>
                    </div>
                  </article>
                  <el-empty v-if="!logs.length && !loadingLogs" description="选择时间范围后查询请求记录" :image-size="64" />
                </div>
                <el-table v-else :data="logs" v-loading="loadingLogs" stripe class="logs-table" empty-text="选择时间范围后查询请求记录">
                  <el-table-column v-if="!activeAccountId" prop="accountName" label="账号" min-width="130" show-overflow-tooltip />
                  <el-table-column prop="createdAt" label="时间" min-width="170"><template #default="scope">{{ formatTime(scope.row.createdAt) }}</template></el-table-column>
                  <el-table-column prop="model" label="模型" min-width="200" show-overflow-tooltip>
                    <template #default="scope"><span class="model-code">{{ scope.row.model || '—' }}</span></template>
                  </el-table-column>
                  <el-table-column prop="quota" label="消耗" width="150" align="right"><template #default="scope"><strong>{{ currency(scope.row.quota) }}</strong></template></el-table-column>
                  <el-table-column prop="promptTokens" label="输入 Token" width="130" align="right">
                    <template #default="{ row }">
                      {{ number(row.promptTokens) }}
                      <el-tooltip v-if="row.cacheReadTokens > 0 || row.cacheCreationTokens > 0" placement="top"
                        :content="`缓存读取 ${number(row.cacheReadTokens)} Token · 缓存创建 ${number(row.cacheCreationTokens)} Token`">
                        <el-tag size="small" effect="plain" tabindex="0">缓存</el-tag>
                      </el-tooltip>
                    </template>
                  </el-table-column>
                  <el-table-column prop="completionTokens" label="输出 Token" width="130" align="right"><template #default="scope">{{ number(scope.row.completionTokens) }}</template></el-table-column>
                </el-table>
                <div class="pagination-row">
                  <span>每页 {{ logPageSize }} 条</span>
                  <el-pagination v-model:current-page="logPage" :page-size="logPageSize" :total="logTotal" :pager-count="isMobile ? 5 : 7" :small="isMobile" layout="prev, pager, next" @current-change="loadLogs" />
                </div>
              </el-card>
            </template>

            <!-- PAGE 6: SYSTEM UPDATES -->
            <template v-else-if="activeView === 'updates'">
              <UpdateManager :api="api" />
            </template>

            <!-- PAGE 5: CHECK-INS — COMMAND DECK + LEDGER -->
            <template v-else>
              <section class="checkin-hero-bar">
                <div class="checkin-progress-panel">
                  <div class="checkin-progress-top">
                    <div>
                      <span><el-icon><CircleCheck /></el-icon>{{ checkinPeriod }}签到完成进度 · 北京时间</span>
                      <strong style="display: block; margin-top: 8px">{{ checkinTodayLabel }}</strong>
                    </div>
                    <strong>{{ checkinProgressPercent }}%</strong>
                  </div>
                  <div class="checkin-progress-track">
                    <div class="checkin-progress-fill" :style="{ width: checkinProgressPercent + '%' }"></div>
                  </div>
                </div>

                <div class="checkin-month-kpis">
                  <div class="checkin-kpi-box">
                    <span><el-icon><Calendar /></el-icon>所选月份签到</span>
                    <strong>{{ summary?.checkin?.checkinCount ?? '—' }} <small>次</small></strong>
                  </div>
                  <div class="checkin-kpi-box">
                    <span><el-icon><Coin /></el-icon>所选月份奖励</span>
                    <strong class="reward-total">{{ currency(summary?.checkin?.totalQuota) }}</strong>
                  </div>
                </div>
              </section>

              <section class="checkin-cards-section">
                <TransitionGroup v-if="visibleAccounts.length" name="card-list" tag="div" class="checkin-account-grid">
                  <AccountCheckin
                    v-for="(account, index) in visibleAccounts"
                    :key="account.id"
                    :account="account"
                    :style="{ '--card-delay': Math.min(index, 6) * 40 + 'ms' }"
                    :busy="signingAccounts.includes(account.id)"
                    @configure="openCheckinSettings"
                    @run="runCheckin"
                  />
                </TransitionGroup>
                <el-empty v-else description="添加账号后即可设置签到计划">
                  <el-button type="primary" :icon="Plus" @click="openSettings">添加账号</el-button>
                </el-empty>
              </section>

              <el-card class="table-card checkin-history" shadow="never">
                <div class="table-topline">
                  <div class="checkin-table-title">
                    <h2>月度签到明细</h2>
                    <span>共 <strong>{{ checkinRecords.length }}</strong> 条记录</span>
                  </div>
                  <el-date-picker v-model="checkinMonth" type="month" value-format="YYYY-MM" placeholder="选择月份" :clearable="false" @change="changeCheckinMonth" />
                </div>
                <div v-if="isMobile" v-loading="loadingSummary && !summary?.checkin?.available" class="mobile-record-list checkin-mobile-list">
                  <article v-for="(record, index) in pagedCheckinRecords" :key="(record.accountId || activeAccountId) + record.date + index" class="mobile-record-card">
                    <div class="mobile-record-head">
                      <span v-if="!activeAccountId" class="mobile-record-account">{{ record.accountName || '—' }}</span>
                      <time>{{ record.date }}</time>
                    </div>
                    <div class="mobile-record-main">
                      <span>签到奖励</span>
                      <strong class="reward-amount">+{{ currency(record.reward) }}</strong>
                    </div>
                    <div class="mobile-record-meta">
                      <span>签到前后额度</span>
                      <strong v-if="record.balanceBefore != null && record.balanceAfter != null">{{ currency(record.balanceBefore) }} → {{ currency(record.balanceAfter) }}</strong>
                      <strong v-else class="muted-cell">未记录</strong>
                      <el-tag type="success" size="small" effect="light" round>已记录</el-tag>
                    </div>
                  </article>
                  <el-empty v-if="!pagedCheckinRecords.length && !loadingSummary" description="当前月份暂无签到记录" :image-size="64" />
                </div>
                <el-table v-else :data="pagedCheckinRecords" v-loading="loadingSummary && !summary?.checkin?.available" stripe empty-text="当前月份暂无签到记录">
                  <el-table-column v-if="!activeAccountId" prop="accountName" label="账号" min-width="140" show-overflow-tooltip />
                  <el-table-column prop="date" label="签到日期" min-width="150" />
                  <el-table-column prop="reward" label="奖励额度" min-width="130" align="right">
                    <template #default="scope"><span class="reward-amount">+{{ currency(scope.row.reward) }}</span></template>
                  </el-table-column>
                  <el-table-column label="签到前后额度" min-width="230">
                    <template #default="scope">
                      <span v-if="scope.row.balanceBefore != null && scope.row.balanceAfter != null">{{ currency(scope.row.balanceBefore) }} → {{ currency(scope.row.balanceAfter) }}</span>
                      <span v-else class="muted-cell">未记录</span>
                    </template>
                  </el-table-column>
                  <el-table-column label="状态" width="110" align="right">
                    <template #default><el-tag type="success" size="small" effect="light" round>已记录</el-tag></template>
                  </el-table-column>
                </el-table>
                <div v-if="checkinRecords.length > checkinPageSize" class="pagination-row">
                  <span>第 {{ checkinPage }} / {{ Math.ceil(checkinRecords.length / checkinPageSize) }} 页 · 每页 {{ checkinPageSize }} 条</span>
                  <el-pagination v-model:current-page="checkinPage" :page-size="checkinPageSize" :total="checkinRecords.length" :pager-count="isMobile ? 5 : 7" :small="isMobile" layout="prev, pager, next" />
                </div>
                <p v-if="summary?.checkin && !summary.checkin.available" class="table-error">{{ summary.checkin.error }}</p>
              </el-card>
            </template>
          </div>
        </Transition>
      </main>

      <!-- ACCOUNT SETTINGS DIALOG -->
      <el-dialog
        v-model="settingsVisible"
        :title="settingsDraft.id ? '编辑账号资料' : '添加账号'"
        class="account-settings-dialog"
        width="min(560px, calc(100vw - 32px))"
        align-center
        :close-on-click-modal="!savingSettings"
        :close-on-press-escape="!savingSettings"
        :show-close="!savingSettings"
        @closed="resetSettingsDraft"
        destroy-on-close
      >
        <div class="settings-intro">
          <span class="settings-icon"><el-icon><Lock /></el-icon></span>
          <div>
            <strong>{{ sub2ApiDraft ? '填写 Refresh Token 或 Access Token' : '填写用户 ID 与个人访问令牌' }}</strong>
            <p>保存后将自动同步账户与签到数据，凭据全程本地加密存储。</p>
          </div>
        </div>
        <el-form label-position="top" class="settings-form" :disabled="savingSettings" @submit.prevent="saveSettings">
          <el-form-item label="站点类型" required>
            <el-select v-model="settingsDraft.siteType" aria-label="站点类型" @change="changeSiteType">
              <el-option label="AnyRouter / New-API" value="anyrouter" />
              <el-option label="Sub2API（轻享AI 等）" value="sub2api" />
            </el-select>
          </el-form-item>
          <el-form-item label="账号名称"><el-input v-model="settingsDraft.name" placeholder="例如主账号、备用号" /></el-form-item>
          <el-form-item label="站点地址" required>
            <el-input v-model="settingsDraft.origin" :placeholder="sub2ApiDraft ? 'https://gogo.aiqingxiang.xyz' : 'https://anyrouter.top'" />
            <div v-if="editingAccount && !editingSameOrigin" class="field-hint">更换站点或类型后请重新填写凭据。</div>
          </el-form-item>
          <template v-if="sub2ApiDraft">
            <el-form-item label="Refresh Token">
              <el-input v-model="settingsDraft.refreshToken" type="password" show-password autocomplete="off" :disabled="hasSavedRefresh && settingsDraft.clearRefreshToken"
                :placeholder="hasSavedRefresh ? '已保存，留空保留' : '建议填写，用于自动续期'" />
              <div class="field-hint">登录站点后，在浏览器 DevTools → Application → Local Storage 中复制 refresh_token。</div>
              <el-checkbox v-if="hasSavedRefresh" v-model="settingsDraft.clearRefreshToken">清除已保存的 Refresh Token</el-checkbox>
            </el-form-item>
            <el-form-item label="Access Token（可选）">
              <el-input v-model="settingsDraft.authToken" type="password" show-password autocomplete="off" :disabled="hasSavedAccess && settingsDraft.clearAuthToken"
                :placeholder="hasSavedAccess ? '已保存，留空保留' : '可留空，自动使用 Refresh Token 刷新'" />
              <div class="field-hint">留空保留已保存的令牌。没有 Access Token 时将使用 Refresh Token 刷新。</div>
              <el-checkbox v-if="hasSavedAccess" v-model="settingsDraft.clearAuthToken">清除已保存的 Access Token</el-checkbox>
            </el-form-item>
          </template>
          <template v-else>
            <el-form-item label="用户 ID" required>
              <el-input v-model="settingsDraft.userId" inputmode="numeric" placeholder="填写该站点账号的数字用户 ID" />
            </el-form-item>
            <el-form-item label="个人访问令牌" :required="!hasSavedSession">
              <el-input v-model="settingsDraft.personalToken" type="password" show-password autocomplete="off" :placeholder="hasSavedToken ? '已保存，留空保留原令牌' : '粘贴该账号的个人访问令牌'" />
              <div class="field-hint">使用站点个人设置中的访问令牌，并开启个人资料、签到和请求记录的查看权限。</div>
              <div v-if="hasSavedSession" class="field-hint">该账号已保存会话刷新凭据，可继续由服务端刷新短期令牌。</div>
            </el-form-item>
            <el-collapse class="cookie-fields">
              <el-collapse-item title="验证 Cookie（可选高级配置）" name="cookies">
                <p class="field-hint cookie-explanation">服务端遇到当前支持的验证页时会自动更新 acw_sc__v2 并重试。已有字段可在这里填写，每项只填写值，留空保留已保存值。</p>
                <el-form-item v-for="name in cookieNames" :key="name" :label="name">
                  <el-input v-model="settingsDraft.verificationCookies[name]" type="password" show-password autocomplete="off" :placeholder="editingSameOrigin && editingAccount?.verificationCookies?.[name] ? '已保存，留空保留' : '可留空，由服务端处理站点验证'" />
                </el-form-item>
                <el-checkbox v-if="editingSameOrigin && editingAccount?.hasCookies" v-model="settingsDraft.clearVerificationCookies">保存时清除旧验证 Cookie，并重新获取</el-checkbox>
                <p v-if="editingSameOrigin && editingAccount?.cookiesUpdatedAt" class="field-hint">Cookie 更新于 {{ formatTime(editingAccount.cookiesUpdatedAt) }}</p>
              </el-collapse-item>
            </el-collapse>
          </template>
        </el-form>
        <p v-if="formError" class="form-error" role="alert">{{ formError }}</p>
        <template #footer>
          <el-button :disabled="savingSettings" @click="settingsVisible = false">取消</el-button>
          <el-button type="primary" :loading="savingSettings" @click="saveSettings">保存并读取</el-button>
        </template>
      </el-dialog>

      <CheckinSettings v-model="checkinSettingsVisible" :account="checkinSettingsAccount" :saving="savingCheckinSettings" :error="checkinSettingsError" @save="saveCheckinSettings" />
    </div>
  </el-config-provider>
</template>

<script setup>
import { computed, defineAsyncComponent, onMounted, onUnmounted, reactive, ref } from 'vue';
import BrandIcon from './BrandIcon.vue';
import AccountCheckin from './AccountCheckin.vue';
import CheckinSettings from './CheckinSettings.vue';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import ElMessage from 'element-plus/es/components/message/index';
import ElMessageBox from 'element-plus/es/components/message-box/index';
import {
  ArrowRight, Calendar, Check, CircleCheck, Clock, Coin, Connection, DataLine, Delete, EditPen, Lock, Monitor,
  Plus, Refresh, Search, SwitchButton, Tickets, Upload, UserFilled, WarningFilled
} from '@element-plus/icons-vue';

const RequestUsage = defineAsyncComponent(() => import('./RequestUsage.vue'));
const UpdateManager = defineAsyncComponent(() => import('./UpdateManager.vue'));

const navItems = [
  { key: 'overview', label: '总览', shortLabel: '总览', icon: Monitor },
  { key: 'accounts', label: '账号监控', shortLabel: '账号', icon: UserFilled },
  { key: 'requests', label: '请求记录', shortLabel: '请求', icon: Tickets },
  { key: 'checkins', label: '签到记录', shortLabel: '签到', icon: Calendar },
  { key: 'updates', label: '系统更新', shortLabel: '更新', icon: Upload }
];

const rangePresets = [
  { days: 7, label: '近 7 天' },
  { days: 30, label: '近 30 天' },
  { days: 90, label: '近 90 天' },
  { days: 365, label: '近 365 天' }
];

const authenticated = ref(false);
const loginUsername = ref('');
const loginPassword = ref('');
const localLoginUsername = ref('');
const loginError = ref('');
const loginBusy = ref(false);
const isMobile = ref(false);
const activeView = ref('overview');
const settingsVisible = ref(false);
const savingSettings = ref(false);
const checkinSettingsVisible = ref(false);
const checkinSettingsAccountId = ref('');
const savingCheckinSettings = ref(false);
const checkinSettingsError = ref('');
const refreshing = ref(false);
const loadingSummary = ref(false);
const loadingLogs = ref(false);
const loadingUsage = ref(false);
const usageStatistics = ref(null);
const usageError = ref('');
const selectedUsageDate = ref(localDateKey(new Date()));
const signingAccounts = ref([]);
let checkinPollTimer;
const pageError = ref('');
const formError = ref('');
const summary = ref(null);
const accounts = ref([]);
const activeAccountId = ref('');
const cookieNames = ['acw_sc__v2', 'acw_tc', 'cdn_sec_tc'];
const settingsDraft = reactive(emptyDraft());
const logs = ref([]);
const logTotal = ref(0);
const logPage = ref(1);
const logPageSize = 50;
const logIssues = ref([]);
const dateRange = ref(defaultDateRange());
const checkinMonth = ref(localDateKey(new Date()).slice(0, 7));
const checkinPage = ref(1);
const checkinPageSize = 15;
let summaryRequest = 0;
let logRequest = 0;
let logWindow;
let usageRequest = 0;
let settingsRequest = 0;
let mobileMediaQuery;

const currentAccount = computed(() => accounts.value.find(account => account.id === activeAccountId.value) || null);
const checkinSettingsAccount = computed(() => accounts.value.find(account => account.id === checkinSettingsAccountId.value) || null);
const editingAccount = computed(() => accounts.value.find(account => account.id === settingsDraft.id) || null);
const sub2ApiDraft = computed(() => settingsDraft.siteType === 'sub2api');
const editingSameOrigin = computed(() => editingAccount.value?.siteType === settingsDraft.siteType &&
  editingAccount.value.origin === settingsDraft.origin.trim().replace(/\/$/, ''));
const hasSavedAccess = computed(() => editingSameOrigin.value && editingAccount.value.hasAuthToken);
const hasSavedRefresh = computed(() => editingSameOrigin.value && editingAccount.value.hasRefreshToken);
const hasSavedSession = computed(() => editingSameOrigin.value && editingAccount.value.hasRefreshCookie);
const hasSavedToken = computed(() => editingSameOrigin.value && editingAccount.value?.hasPersonalToken);
const visibleAccounts = computed(() => activeAccountId.value ? accounts.value.filter(account => account.id === activeAccountId.value) : accounts.value);
const isSub2Api = computed(() => currentAccount.value?.siteType === 'sub2api');
const includesSub2Api = computed(() => visibleAccounts.value.some(account => account.siteType === 'sub2api'));
const hasMissingTotals = computed(() => !activeAccountId.value && accounts.value.length > 1 && accounts.value.some(account =>
  account.summary && (account.summary.user?.usedQuota == null || account.summary.user?.requestCount == null)));
const siteHost = computed(() => {
  if (!activeAccountId.value) return '全部账号 · ' + accounts.value.length;
  return hostOf(currentAccount.value?.origin);
});
const pageTitle = computed(() => ({
  overview: '账户总览',
  accounts: '账号监控',
  requests: '请求与消耗热力图',
  checkins: '每日签到中心',
  updates: '系统版本与更新'
})[activeView.value]);
const pageDescription = computed(() => ({
  overview: '掌握多账号可用余额、累计消耗与本月签到动态。',
  accounts: '集中管理站点凭据、同步健康度与自动签到调度。',
  requests: '通过热力图洞察每日/周/月额度消耗、请求频次与调用明细。',
  checkins: '实时触发签到，核对奖励入账与前后额度变动。',
  updates: '检测官方新版本、查看变更日志并执行安全一键升级。'
})[activeView.value]);
const currentMonth = computed(() => localDateKey(new Date()).slice(0, 7));
const syncLabel = computed(() => {
  if (loadingSummary.value) return '后台更新中';
  if (summary.value?.stale) return '上次成功同步';
  return summary.value?.cached ? '缓存快照' : '已同步';
});
const checkinRecords = computed(() => summary.value?.checkin?.records || []);
const pagedCheckinRecords = computed(() => {
  const start = (checkinPage.value - 1) * checkinPageSize;
  return checkinRecords.value.slice(start, start + checkinPageSize);
});
const shownIssues = computed(() => activeView.value === 'requests' ? logIssues.value : summary.value?.issues || []);

const checkinAccounts = computed(() => visibleAccounts.value.filter(account => account.summary?.checkin?.protocol !== 'none'));
const checkinPeriod = computed(() => checkinAccounts.value.some(account => account.summary?.checkin?.resetHour > 0) ? '本周期' : '今日');
const checkedInCount = computed(() => checkinAccounts.value.filter(account => account.todayCheckin?.status === 'confirmed').length);
const checkinTodayLabel = computed(() => {
  if (!checkinAccounts.value.length && visibleAccounts.value.length) return '不支持签到';
  if (!activeAccountId.value) return checkedInCount.value + ' / ' + checkinAccounts.value.length + ' 个账号已签到';
  return checkinPeriod.value + (checkedInCount.value ? '已签到' : '未签到');
});
const checkinProgressPercent = computed(() => {
  const total = checkinAccounts.value.length;
  return total ? Math.round((checkedInCount.value / total) * 100) : 0;
});
const accountHealthPercent = computed(() => {
  const total = summary.value?.accountCount || 0;
  return total ? Math.round(((summary.value?.loadedAccountCount || 0) / total) * 100) : 0;
});
const connectedAccountCount = computed(() => visibleAccounts.value.filter(account => !account.lastSyncError && account.summary).length);
const scheduledAccountCount = computed(() => checkinAccounts.value.filter(account => account.checkinSchedule?.enabled).length);
const portfolioTotalQuota = computed(() => {
  const values = visibleAccounts.value.map(account => account.summary?.user?.quota).filter(val => typeof val === 'number' && Number.isFinite(val));
  return values.length ? values.reduce((sum, val) => sum + val, 0) : null;
});
const accountShareRows = computed(() => {
  const items = accounts.value.map(account => ({
    id: account.id,
    name: account.name, siteType: account.siteType,
    lastSyncError: account.lastSyncError,
    summary: account.summary,
    quota: account.summary?.user?.quota ?? null,
    usedQuota: account.summary?.user?.usedQuota ?? null,
    requestCount: account.summary?.user?.requestCount ?? null
  }));
  const total = items.reduce((sum, item) => sum + Math.max(0, item.quota), 0);
  return items
    .map(item => ({ ...item, percent: total > 0 ? Math.round((Math.max(0, item.quota) / total) * 100) : 0 }))
    .sort((left, right) => right.quota - left.quota);
});
const activePresetDays = computed(() => {
  const today = localDateKey(new Date());
  if (!dateRange.value?.[0] || dateRange.value[1] !== today) return 0;
  for (const preset of rangePresets) {
    if (dateRange.value[0] === localDateKey(new Date(Date.now() - (preset.days - 1) * 86400000))) return preset.days;
  }
  return 0;
});

function hostOf(origin) {
  try { return new URL(origin).host; } catch { return ''; }
}
function siteLabel(account) {
  return account?.siteType === 'sub2api' ? 'Sub2API' : 'AnyRouter / New-API';
}
function authLabel(source) {
  if (source === 'sub2api') return 'Sub2API 令牌';
  return source === 'personal' ? '个人令牌' : '会话认证';
}
function emptyDraft() {
  return {
    id: '', name: '', siteType: 'anyrouter', origin: 'https://anyrouter.top', userId: '', personalToken: '',
    authToken: '', refreshToken: '', clearAuthToken: false, clearRefreshToken: false,
    verificationCookies: { acw_sc__v2: '', acw_tc: '', cdn_sec_tc: '' }, clearVerificationCookies: false
  };
}
function changeSiteType(siteType) {
  const { id, name } = settingsDraft;
  const original = editingAccount.value?.siteType === siteType ? editingAccount.value : null;
  const origin = original?.origin || (siteType === 'sub2api' ? '' : 'https://anyrouter.top');
  Object.assign(settingsDraft, emptyDraft(), { id, name, siteType, origin, userId: original?.userId || '' });
  formError.value = '';
}
function localDateKey(date) {
  return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
}
function defaultDateRange() {
  const end = new Date();
  return [localDateKey(new Date(end.getTime() - 29 * 86400000)), localDateKey(end)];
}
function updateMobileState(event) {
  isMobile.value = event?.matches ?? mobileMediaQuery?.matches ?? false;
}
function normalizeDateRange(changedPart) {
  const [start, end] = dateRange.value || [];
  if (!start && !end) return;
  if (!start && end) {
    dateRange.value = [end, end];
    return;
  }
  if (start && !end) {
    dateRange.value = [start, start];
    return;
  }
  if (start > end) dateRange.value = changedPart === 'start' ? [start, start] : [end, end];
}
function applyRangePreset(days) {
  dateRange.value = [localDateKey(new Date(Date.now() - (days - 1) * 86400000)), localDateKey(new Date())];
  void loadRequests();
}
async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options, credentials: 'same-origin',
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers }
  });
  const result = await response.json().catch(() => ({}));
  if (response.status === 401 && result.code === 'LOCAL_SESSION_REQUIRED') clearSession();
  if (!response.ok) {
    const error = new Error(result.error || '请求失败');
    error.code = result.code || '';
    throw error;
  }
  return result;
}
async function loadSettings() {
  const requestId = ++settingsRequest;
  const result = await api('/api/accounts');
  if (requestId !== settingsRequest) return;
  accounts.value = result.accounts;
  if (activeAccountId.value && !accounts.value.some(account => account.id === activeAccountId.value)) activeAccountId.value = '';
}
async function login() {
  const username = loginUsername.value.trim();
  if (!username || !loginPassword.value) {
    loginError.value = '请输入管理账号和密码';
    return;
  }
  loginBusy.value = true;
  loginError.value = '';
  try {
    await api('/api/login', { method: 'POST', body: JSON.stringify({ username, password: loginPassword.value }) });
    authenticated.value = true;
    loginPassword.value = '';
    activeAccountId.value = '';
    if (activeView.value === 'updates') await loadSettings();
    else if (activeView.value === 'requests') await Promise.all([loadSummary(), loadRequests()]);
    else await loadSummary();
  } catch (error) {
    loginError.value = error.message;
  } finally { loginBusy.value = false; }
}
async function logout() {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  clearSession();
}
function clearSession() {
  resetDashboard();
  logWindow = null;
  settingsRequest += 1;
  authenticated.value = false;
  loginPassword.value = '';
  loginError.value = '';
  accounts.value = [];
  activeAccountId.value = '';
  pageError.value = '';
  settingsVisible.value = false;
  checkinSettingsVisible.value = false;
}
function resetSettingsDraft() {
  Object.assign(settingsDraft, emptyDraft());
  formError.value = '';
}
function openSettings() {
  resetSettingsDraft();
  settingsVisible.value = true;
}
function editAccount(account) {
  if (!account) return openSettings();
  Object.assign(settingsDraft, emptyDraft(), { id: account.id, name: account.name, siteType: account.siteType, origin: account.origin, userId: account.userId || '' });
  formError.value = '';
  settingsVisible.value = true;
}
async function saveSettings() {
  if (savingSettings.value) return;
  formError.value = '';
  const { siteType, name, origin } = settingsDraft;
  const input = { siteType, name, origin: origin.trim() };
  if (sub2ApiDraft.value) {
    if (!/^https:\/\//i.test(input.origin)) {
      formError.value = '请填写完整的 HTTPS 站点地址';
      return;
    }
    const { authToken, refreshToken } = settingsDraft;
    const clearAuthToken = hasSavedAccess.value && settingsDraft.clearAuthToken;
    const clearRefreshToken = hasSavedRefresh.value && settingsDraft.clearRefreshToken;
    if ((clearAuthToken || !(authToken.trim() || hasSavedAccess.value)) &&
        (clearRefreshToken || !(refreshToken.trim() || hasSavedRefresh.value))) {
      formError.value = '请补充 Refresh Token 或 Access Token';
      return;
    }
    Object.assign(input, { authToken, refreshToken, clearAuthToken, clearRefreshToken });
  } else {
    const { userId, personalToken, verificationCookies, clearVerificationCookies } = settingsDraft;
    if (!/^\d{1,20}$/.test(userId.trim())) {
      formError.value = '请填写数字用户 ID';
      return;
    }
    if (!personalToken.trim() && !hasSavedToken.value && !hasSavedSession.value) {
      formError.value = '请填写已开启资料、签到和请求记录读取权限的个人访问令牌';
      return;
    }
    Object.assign(input, { userId, personalToken, verificationCookies, clearVerificationCookies });
  }
  savingSettings.value = true;
  try {
    const creating = !settingsDraft.id;
    const saved = await api(creating ? '/api/accounts' : '/api/accounts/' + encodeURIComponent(settingsDraft.id), {
      method: creating ? 'POST' : 'PUT', body: JSON.stringify(input)
    });
    settingsVisible.value = false;
    resetSettingsDraft();
    if (!creating && !saved.account.summary) resetDashboard();
    await loadSettings();
    const result = await refreshData(saved.account.id, false);
    if (result?.ok) ElMessage.success(creating ? '账号已添加，数据已读取' : '账号已更新，数据已刷新');
    else ElMessage.warning('账号已保存，读取结果请查看页面提示');
  } catch (error) {
    if (settingsVisible.value) formError.value = error.message;
    else pageError.value = error.message;
  } finally { savingSettings.value = false; }
}
function openCheckinSettings(account) {
  checkinSettingsAccountId.value = account.id;
  checkinSettingsError.value = '';
  checkinSettingsVisible.value = true;
}
async function saveCheckinSettings(checkinSchedule) {
  if (savingCheckinSettings.value) return;
  const accountId = checkinSettingsAccountId.value;
  savingCheckinSettings.value = true;
  checkinSettingsError.value = '';
  try {
    const { account } = await api('/api/accounts/' + encodeURIComponent(accountId), {
      method: 'PUT', body: JSON.stringify({ checkinSchedule })
    });
    settingsRequest += 1;
    accounts.value = accounts.value.map(item => item.id === accountId ? account : item);
    checkinSettingsVisible.value = false;
    ElMessage.success(account.name + ' 的签到设置已保存');
  } catch (error) {
    checkinSettingsError.value = error.message;
  } finally { savingCheckinSettings.value = false; }
}
async function runCheckin(account) {
  if (signingAccounts.value.includes(account.id)) return;
  signingAccounts.value = [...signingAccounts.value, account.id];
  try {
    const { result } = await api('/api/accounts/' + encodeURIComponent(account.id) + '/checkin', { method: 'POST' });
    await loadSummary('snapshot');
    if (result.status === 'confirmed') ElMessage.success(account.name + ' · 签到已确认' + (result.reward == null ? '' : ' +' + currency(result.reward)));
    else ElMessage.warning(result.message || '签到结果待确认');
  } catch (error) { ElMessage.error(error.message); }
  finally { signingAccounts.value = signingAccounts.value.filter(id => id !== account.id); }
}
async function pollCheckins() {
  if (!authenticated.value || savingSettings.value || savingCheckinSettings.value || refreshing.value || loadingSummary.value || signingAccounts.value.length) return;
  const previous = new Map(accounts.value.map(account => [account.id, account.todayCheckin]));
  try {
    await loadSettings();
    const reset = visibleAccounts.value.some(account => account.summary?.checkin?.resetHour > 0 &&
      previous.get(account.id)?.date !== account.todayCheckin?.date);
    if (reset) await loadSummary();
    else if (previous.size !== accounts.value.length || accounts.value.some(account =>
      previous.get(account.id)?.confirmedAt !== account.todayCheckin?.confirmedAt)) {
      await loadSummary('snapshot');
    }
  } catch { /* Retry on next poll */ }
}
async function loadSummary(mode = 'auto') {
  if (!authenticated.value) return { ok: false };
  const requestId = ++summaryRequest;
  const accountId = activeAccountId.value;
  const month = checkinMonth.value || currentMonth.value;
  const isCurrent = () => authenticated.value && requestId === summaryRequest && accountId === activeAccountId.value &&
    month === (checkinMonth.value || currentMonth.value);
  const url = '/api/data/summary?' + new URLSearchParams({ accountId, month });
  loadingSummary.value = true;
  pageError.value = '';
  try {
    let result;
    if (mode === 'force') {
      result = await api('/api/refresh', { method: 'POST', body: JSON.stringify({ accountId, month }) });
    } else {
      result = await api(url + '&snapshot=true');
      if (!isCurrent()) return { ok: false };
      if (mode === 'auto' && result.needsRefresh) {
        accounts.value = result.accounts;
        summary.value = result.fetchedAt ? result : null;
        result = await api(url);
      }
    }
    if (!isCurrent()) return { ok: false };
    summary.value = result;
    accounts.value = result.accounts;
    return { ok: !result.stale && !result.partial && !result.issues?.length };
  } catch (error) {
    if (isCurrent()) {
      if (summary.value) summary.value = { ...summary.value, stale: true };
      pageError.value = error.message;
    }
    return { ok: false };
  } finally {
    if (requestId === summaryRequest) loadingSummary.value = false;
  }
}
async function refreshData(accountId = activeAccountId.value, notify = true) {
  if (refreshing.value) return { ok: false };
  refreshing.value = true;
  try {
    let result;
    if (accountId === activeAccountId.value) {
      result = await loadSummary('force');
    } else {
      const refreshed = await api('/api/refresh', { method: 'POST', body: JSON.stringify({ accountId, month: checkinMonth.value || currentMonth.value }) });
      result = { ok: !refreshed.stale && !refreshed.issues?.length };
      await loadSummary('snapshot');
    }
    if (activeView.value === 'requests') {
      const logResult = await loadRequests(true);
      result.ok = result.ok && logResult.ok;
    }
    if (notify) {
      if (result.ok) ElMessage.success('账号数据已刷新');
      else ElMessage.warning('刷新完成，部分账号需要检查凭据或网络');
    }
    return result;
  } catch (error) {
    if (accountId !== activeAccountId.value) await loadSummary('snapshot');
    pageError.value = error.message;
    return { ok: false };
  } finally { refreshing.value = false; }
}
async function loadLogs(page = 1, force = false) {
  if (!authenticated.value || !dateRange.value?.[0] || !dateRange.value?.[1]) return { ok: false };
  const requestId = ++logRequest;
  const accountId = activeAccountId.value;
  loadingLogs.value = true;
  pageError.value = '';
  logIssues.value = [];
  try {
    const from = new Date(dateRange.value[0] + 'T00:00:00+08:00').toISOString();
    // Pin the cutoff across pagination and rapid repeat queries so page prefixes can be reused.
    const end = Date.parse(dateRange.value[1] + 'T00:00:00+08:00') + 86400000;
    const now = Date.now();
    if (force || logWindow?.from !== from || logWindow.end !== end || (page === 1 && now - logWindow.at >= 60000)) {
      logWindow = { from, end, at: now, to: new Date(Math.min(end, now)).toISOString() };
    }
    const query = new URLSearchParams({ accountId, from, to: logWindow.to, page: String(page), pageSize: String(logPageSize), refresh: String(force) });
    const result = await api('/api/data/logs?' + query);
    if (requestId !== logRequest || accountId !== activeAccountId.value) return { ok: false };
    logs.value = result.records;
    logTotal.value = result.total;
    logPage.value = result.page;
    logIssues.value = result.issues || [];
    return { ok: !result.partial };
  } catch (error) {
    if (requestId === logRequest) {
      pageError.value = error.message;
      logs.value = [];
    }
    return { ok: false };
  } finally {
    if (requestId === logRequest) loadingLogs.value = false;
  }
}
async function loadUsage(force = false) {
  if (!authenticated.value || !dateRange.value?.[0] || !dateRange.value?.[1]) return { ok: false };
  const requestId = ++usageRequest;
  const accountId = activeAccountId.value;
  loadingUsage.value = true;
  usageError.value = '';
  const previous = usageStatistics.value;
  if (previous && (previous.from !== dateRange.value[0] || previous.to !== dateRange.value[1] || previous.date !== selectedUsageDate.value)) {
    usageStatistics.value = null;
  }
  try {
    const query = new URLSearchParams({
      accountId, from: dateRange.value[0], to: dateRange.value[1],
      date: selectedUsageDate.value, refresh: String(force)
    });
    const url = '/api/data/usage?' + query;
    const isCurrent = () => authenticated.value && requestId === usageRequest && accountId === activeAccountId.value;
    let result = await api(force ? url : url + '&snapshot=true');
    if (!isCurrent()) return { ok: false };
    if (result.needsRefresh) {
      usageStatistics.value = result.accounts.some(row => row.updatedAt) ? result : null;
      result = await api(url);
      if (!isCurrent()) return { ok: false };
    }
    usageStatistics.value = result;
    return { ok: !result.partial };
  } catch (error) {
    if (requestId === usageRequest) {
      usageError.value = error.message;
    }
    return { ok: false };
  } finally { if (requestId === usageRequest) loadingUsage.value = false; }
}
async function loadRequests(force = false) {
  const results = await Promise.all([loadLogs(1, force), loadUsage(force)]);
  return { ok: results.every(result => result.ok) };
}
function changeUsageDate(date) {
  selectedUsageDate.value = date;
  void loadUsage();
}
function viewUsageDay(date) {
  dateRange.value = [date, date];
  void loadRequests();
}
function selectView(view) {
  activeView.value = view;
  pageError.value = '';
  if (view === 'requests') void loadRequests();
  if (view !== 'requests' && view !== 'updates' && !summary.value && !loadingSummary.value) void loadSummary();
}
function changeCheckinMonth() {
  checkinPage.value = 1;
  summary.value = null;
  void loadSummary();
}
function resetDashboard() {
  checkinPage.value = 1;
  loadingSummary.value = false;
  summary.value = null;
  summaryRequest += 1;
  logRequest += 1;
  usageRequest += 1;
  usageStatistics.value = null;
  usageError.value = '';
  logs.value = [];
  logTotal.value = 0;
  logIssues.value = [];
  loadingLogs.value = false;
  loadingUsage.value = false;
}
async function switchAccount(accountId) {
  activeAccountId.value = accountId || '';
  resetDashboard();
  if (activeView.value === 'requests') await Promise.all([loadSummary(), loadRequests()]);
  else await loadSummary();
}
function activateAccount(accountId) {
  activeView.value = 'overview';
  void switchAccount(accountId);
}
async function deleteAccount(account) {
  try {
    await ElMessageBox.confirm('删除“' + account.name + '”及其本地凭据和缓存？', '删除账号', { type: 'warning' });
    await api('/api/accounts/' + encodeURIComponent(account.id), { method: 'DELETE' });
    await loadSettings();
    await switchAccount(activeAccountId.value);
    ElMessage.success('账号已删除');
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(error.message || '删除失败');
  }
}
function number(value) {
  if (value === null || value === undefined || value === '') return '—';
  return Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 0 });
}
function currency(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return '$' + Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: includesSub2Api.value ? 9 : 6 });
}
function formatTime(value) {
  return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—';
}
onMounted(async () => {
  mobileMediaQuery = window.matchMedia('(max-width: 640px)');
  updateMobileState();
  mobileMediaQuery.addEventListener?.('change', updateMobileState);
  checkinPollTimer = setInterval(pollCheckins, 15000);
  try {
    const state = await api('/api/session');
    localLoginUsername.value = state.loginUsername || '';
    if (!loginUsername.value && state.loginUsername) loginUsername.value = state.loginUsername;
    authenticated.value = state.authenticated;
    if (authenticated.value) await loadSummary();
  } catch (error) { pageError.value = error.message; }
});
onUnmounted(() => {
  clearInterval(checkinPollTimer);
  mobileMediaQuery?.removeEventListener?.('change', updateMobileState);
});
</script>
