<template>
  <el-config-provider :locale="zhCn">
  <div v-if="!authenticated" class="login-screen">
    <section class="login-panel">
      <div class="brand-mark"><el-icon><DataAnalysis /></el-icon></div>
      <p class="eyebrow">PERSONAL USAGE CONSOLE</p>
      <h1>AnyRouter Insights</h1>
      <p class="muted login-copy">登录本地管理台，查看账号额度、请求记录与签到历史。</p>
      <div v-if="localLoginPassword" class="local-login-password">
        <span>本机登录密码</span>
        <code>{{ localLoginPassword }}</code>
        <el-button text type="primary" @click="loginPassword = localLoginPassword">填入密码</el-button>
      </div>
      <el-form @submit.prevent="login">
        <el-form-item label="管理密码">
          <el-input v-model="loginPassword" type="password" show-password autocomplete="current-password" placeholder="输入首次启动时生成的密码" @keyup.enter="login" />
        </el-form-item>
        <el-button type="primary" class="wide-button" :loading="loginBusy" @click="login">登录管理台</el-button>
      </el-form>
      <p v-if="loginError" class="form-error">{{ loginError }}</p>
      <p class="login-footnote">凭据只保存在此电脑的服务端。</p>
    </section>
  </div>

  <div v-else class="app-frame">
    <aside class="sidebar">
      <div class="brand-lockup">
        <div class="brand-mark small"><el-icon><DataAnalysis /></el-icon></div>
        <div><strong>AnyRouter</strong><span>INSIGHTS</span></div>
      </div>

      <div class="workspace-label">工作区</div>
      <el-menu :default-active="activeView" class="side-menu" @select="selectView">
        <el-menu-item index="overview"><el-icon><Monitor /></el-icon><span>总览</span></el-menu-item>
        <el-menu-item index="accounts"><el-icon><UserFilled /></el-icon><span>账号监控</span></el-menu-item>
        <el-menu-item index="requests"><el-icon><Tickets /></el-icon><span>请求记录</span></el-menu-item>
        <el-menu-item index="checkins"><el-icon><Calendar /></el-icon><span>签到记录</span></el-menu-item>
        <el-menu-item index="updates"><el-icon><Upload /></el-icon><span>系统更新</span></el-menu-item>
      </el-menu>

      <div class="sidebar-bottom">
        <div class="site-pill">
          <span class="status-dot" :class="summary && !summary.stale && accounts.length ? 'connected' : ''"></span>
          <div class="site-pill-copy"><strong>{{ siteHost || '尚未配置站点' }}</strong><span>{{ connectionLabel }}</span></div>
          <el-button text circle aria-label="配置账号" @click="currentAccount ? editAccount(currentAccount) : openSettings()"><el-icon><Setting /></el-icon></el-button>
        </div>
        <el-button text class="logout-button" @click="logout"><el-icon><SwitchButton /></el-icon>退出管理台</el-button>
      </div>
    </aside>

    <main class="main-area">
      <header class="topbar">
        <div>
          <p class="page-context">工作区 <span>/</span> {{ activeView === 'updates' ? '服务管理' : currentAccount?.name || '全部账号' }}</p>
          <h1>{{ pageTitle }}</h1>
          <p class="page-description">{{ pageDescription }}</p>
        </div>
        <div class="sync-meta" v-if="activeView !== 'updates' && summary?.fetchedAt">
          <span class="status-dot" :class="{ connected: !summary.stale && !summary.partial }"></span>
          <span>{{ summary.stale ? '上次更新' : '更新于' }} {{ formatTime(summary.fetchedAt) }}</span>
        </div>
      </header>

      <div v-if="activeView !== 'updates'" class="workspace-toolbar">
        <div class="scope-control">
          <el-icon><User /></el-icon>
          <el-select v-model="activeAccountId" clearable placeholder="全部账号" class="account-switcher" aria-label="当前账号" @change="switchAccount">
            <el-option label="全部账号" value="" />
            <el-option v-for="account in accounts" :key="account.id" :label="account.name" :value="account.id" />
          </el-select>
        </div>
        <div class="topbar-actions">
          <el-button :icon="activeAccountId ? EditPen : Plus" @click="currentAccount ? editAccount(currentAccount) : openSettings()">{{ activeAccountId ? '账号资料' : '添加账号' }}</el-button>
          <el-button type="primary" :icon="Refresh" :loading="refreshing || loadingSummary || loadingLogs" :disabled="!accounts.length" @click="refreshData()">{{ activeAccountId ? '刷新账号' : '刷新全部' }}</el-button>
        </div>
      </div>

      <div v-if="pageError && activeView !== 'updates'" class="page-alert"><el-icon><WarningFilled /></el-icon><span>{{ pageError }}</span><el-button text @click="currentAccount ? editAccount(currentAccount) : selectView('accounts')">检查凭据</el-button></div>

      <div v-if="shownIssues.length && activeView !== 'updates'" class="account-issues" role="status">
        <strong>{{ activeAccountId ? '该账号数据读取未完成' : '部分账号读取未完成，汇总仅包含本次成功读取的数据' }}</strong>
        <div v-for="issue in shownIssues" :key="issue.accountId" class="account-issue">
          <span>{{ issue.accountName }} · {{ issue.error }}<small v-if="issue.diagnostic" style="display: block; margin-top: 4px">上游 HTTP {{ issue.diagnostic.upstreamStatus }} · {{ issue.diagnostic.endpoint }} · 检测于 {{ formatTime(issue.diagnostic.observedAt) }}</small></span>
          <el-button v-if="issue.diagnostic?.kind !== 'rate-limit'" text type="primary" @click="editAccount(accounts.find(account => account.id === issue.accountId))">补充凭据</el-button>
          <el-button v-if="issue.diagnostic?.kind === 'captcha'" tag="a" :href="accounts.find(account => account.id === issue.accountId)?.origin" target="_blank" rel="noopener noreferrer" text type="primary">打开站点手动验证</el-button>
        </div>
      </div>

      <Transition name="page" mode="out-in">
      <div :key="activeView" class="view-content">
      <template v-if="activeView === 'accounts'">
        <section class="filter-bar account-monitor-heading">
          <div class="filter-copy"><h2>账号列表 <span class="section-count">{{ visibleAccounts.length }}</span></h2></div>
        </section>
        <TransitionGroup v-if="accounts.length" name="card-list" tag="section" class="account-grid">
          <el-card v-for="(account, index) in visibleAccounts" :key="account.id" class="account-card" shadow="never" :class="{ 'account-card-active': account.id === activeAccountId }" :style="{ '--card-delay': Math.min(index, 6) * 45 + 'ms' }">
            <div class="account-card-heading">
              <div class="account-identity"><el-avatar class="account-avatar">{{ account.name.slice(0, 1).toUpperCase() }}</el-avatar><div><h3>{{ account.name }}</h3><p>ID {{ account.userId || '—' }}</p></div></div>
              <el-tag v-if="account.lastSyncError" size="small" type="warning" effect="light">需检查</el-tag>
              <el-tag v-else-if="account.summary" size="small" type="success" effect="light">已连接</el-tag>
              <el-tag v-else size="small" effect="plain">待读取</el-tag>
            </div>
            <p class="account-origin">{{ account.origin }}</p>
            <div class="account-balance" :class="{ 'account-balance-empty': !account.summary }"><span>可用额度</span><strong>{{ currency(account.summary?.user?.quota) }}</strong></div>
            <div class="account-card-stats">
              <div><span>累计消耗</span><strong>{{ currency(account.summary?.user?.usedQuota) }}</strong></div>
              <div><span>API 请求</span><strong>{{ number(account.summary?.user?.requestCount) }}</strong></div>
              <div><span>本月签到</span><strong>{{ account.summary?.checkin?.checkinCount ?? '—' }}</strong></div>
            </div>
            <p v-if="account.summary?.fetchedAt" class="account-sync-time">{{ account.lastSyncError ? '上次成功读取' : '数据更新' }} {{ formatTime(account.summary.fetchedAt) }}</p>
            <p v-if="account.lastSyncError" class="account-sync-error">{{ account.lastSyncError }}</p>
            <el-button v-if="account.lastSyncDiagnostic?.kind === 'captcha'" tag="a" :href="account.origin" target="_blank" rel="noopener noreferrer" text type="primary">打开站点手动验证</el-button>
            <button class="account-schedule-link" :aria-label="account.name + ' 签到设置'" @click="openCheckinSettings(account)">
              <span class="schedule-link-icon"><el-icon><Clock /></el-icon></span>
              <span><strong>{{ account.checkinSchedule?.enabled ? '每日 ' + account.checkinSchedule.time + ' 签到' : '定时签到未开启' }}</strong><small>{{ account.todayCheckin?.status === 'confirmed' ? '今日已签到 · 调整签到计划' : '设置该账号的签到计划' }}</small></span>
              <el-icon class="schedule-link-arrow"><ArrowRight /></el-icon>
            </button>
            <div class="account-card-actions">
              <el-button text type="primary" @click="activateAccount(account.id)">查看数据<el-icon class="el-icon--right"><ArrowRight /></el-icon></el-button>
              <div class="account-secondary-actions">
                <el-button text :icon="EditPen" @click="editAccount(account)">账号资料</el-button>
                <el-tooltip content="刷新账号" placement="top"><el-button text circle :icon="Refresh" :aria-label="'刷新 ' + account.name" :disabled="refreshing" @click="refreshData(account.id)" /></el-tooltip>
                <el-tooltip content="删除账号" placement="top"><el-button text circle class="delete-account-button" :icon="Delete" :aria-label="'删除 ' + account.name" @click="deleteAccount(account)" /></el-tooltip>
              </div>
            </div>
          </el-card>
        </TransitionGroup>
        <el-empty v-else description="添加 AnyRouter 账号以开始监控">
          <el-button type="primary" :icon="Plus" @click="openSettings()">添加账号</el-button>
        </el-empty>
      </template>

      <template v-else-if="activeView === 'overview'">
        <section v-if="!accounts.length && !loadingSummary" class="welcome-card">
          <div class="welcome-icon"><el-icon><Connection /></el-icon></div>
          <div class="welcome-copy"><h2>连接你的 AnyRouter 账号</h2><p>添加个人访问令牌后会自动读取账户资料与签到记录。</p></div>
          <el-button type="primary" @click="openSettings">配置账号<el-icon class="el-icon--right"><ArrowRight /></el-icon></el-button>
        </section>

        <template v-if="summary && accounts.length">
          <section v-if="activeAccountId" class="identity-row">
            <div class="identity-avatar"><el-icon><UserFilled /></el-icon></div>
            <div class="identity-copy"><h2>{{ summary.user.username || `账号 ${summary.user.id}` }}</h2><p>ID {{ summary.user.id }}<span v-if="summary.user.group"> · {{ summary.user.group }}</span></p></div>
            <el-tag round effect="light" type="success"><span class="tag-dot"></span>{{ summary.authSource === 'personal' ? '个人令牌' : '会话认证' }}</el-tag>
            <span class="identity-spacer"></span>
            <div class="identity-detail"><span>额度换算</span><strong>{{ summary.user.quotaPerUnit ? `1 / ${number(summary.user.quotaPerUnit)}` : '未获取' }}</strong></div>
          </section>

          <section v-if="!activeAccountId" class="identity-row">
            <div class="identity-avatar"><el-icon><UserFilled /></el-icon></div>
            <div class="identity-copy"><h2>全部账号</h2><p>已添加 {{ summary.accountCount }} 个账号 · 本次读取 {{ summary.loadedAccountCount }} 个</p></div>
            <el-tag v-if="summary.partial" type="warning" effect="light">部分数据</el-tag>
          </section>

          <section class="metric-grid">
            <article class="metric-card balance-card">
              <div class="metric-heading"><span>账户余额</span><span class="metric-icon mint"><el-icon><Wallet /></el-icon></span></div>
              <strong class="metric-value">{{ currency(summary.user.quota) }}</strong>
              <span class="metric-note">可用额度</span>
              <div class="metric-decoration"></div>
            </article>
            <article class="metric-card">
              <div class="metric-heading"><span>累计消耗</span><span class="metric-icon lavender"><el-icon><Coin /></el-icon></span></div>
              <strong class="metric-value">{{ currency(summary.user.usedQuota) }}</strong>
              <span class="metric-note">账户历史用量</span>
            </article>
            <article class="metric-card">
              <div class="metric-heading"><span>API 请求</span><span class="metric-icon amber"><el-icon><DataLine /></el-icon></span></div>
              <strong class="metric-value">{{ number(summary.user.requestCount) }}</strong>
              <span class="metric-note">累计请求次数</span>
            </article>
            <article class="metric-card">
              <div class="metric-heading"><span>本月签到</span><span class="metric-icon blue"><el-icon><Calendar /></el-icon></span></div>
              <strong class="metric-value">{{ summary.checkin?.checkinCount ?? '—' }}<small v-if="summary.checkin?.checkinCount !== null && summary.checkin?.checkinCount !== undefined"> 次</small></strong>
              <span class="metric-note">{{ checkinTodayLabel }}</span>
            </article>
          </section>

          <section class="content-grid">
            <el-card class="content-card quick-card" shadow="never">
              <template #header><div class="card-heading"><div><h3>账户摘要</h3><p>来自 AnyRouter 个人资料接口</p></div><el-icon class="heading-icon"><User /></el-icon></div></template>
              <div class="summary-line"><span>可用额度</span><strong>{{ currency(summary.user.quota) }}</strong></div>
              <div class="summary-line"><span>历史消耗</span><strong>{{ currency(summary.user.usedQuota) }}</strong></div>
              <div class="summary-line"><span>{{ activeAccountId ? '用户套餐' : '已读取账号' }}</span><strong>{{ activeAccountId ? summary.user.group || '—' : summary.loadedAccountCount + ' / ' + summary.accountCount }}</strong></div>
              <div class="summary-line"><span>今日签到</span><el-tag size="small" :type="summary.checkin?.checkedInToday ? 'success' : 'info'">{{ checkinTodayLabel }}</el-tag></div>
              <el-button text type="primary" class="card-link" @click="selectView('requests')">查看请求记录<el-icon><ArrowRight /></el-icon></el-button>
            </el-card>

            <el-card class="content-card checkin-card" shadow="never">
              <template #header><div class="card-heading"><div><h3>近期签到</h3><p>{{ summary.checkin?.month || currentMonth }} 的奖励记录</p></div><el-icon class="heading-icon"><Calendar /></el-icon></div></template>
              <div v-if="summary.checkin?.records?.length" class="checkin-list">
                <div v-for="record in summary.checkin.records.slice(0, 5)" :key="(record.accountId || activeAccountId) + record.date" class="checkin-row">
                  <span class="checkin-date"><span class="checkin-check"><el-icon><Check /></el-icon></span><span v-if="!activeAccountId">{{ record.accountName }}</span>{{ record.date }}</span>
                  <strong>{{ currency(record.reward) }}</strong>
                </div>
              </div>
              <el-empty v-else :description="summary.checkin?.available ? '本月暂无签到记录' : '暂时无法读取签到信息'" :image-size="58" />
              <el-button text type="primary" class="card-link" @click="selectView('checkins')">查看全部签到<el-icon><ArrowRight /></el-icon></el-button>
            </el-card>
          </section>
          <p class="source-note">{{ activeAccountId ? '当前账号数据由站点接口直接读取。' : '汇总按各账号站点的额度比例换算，请求记录和签到记录包含账号名称。' }}</p>
        </template>
        <div v-if="loadingSummary && !summary" class="metric-grid skeleton-grid" role="status" aria-label="正在读取账号数据"><el-skeleton v-for="item in 4" :key="item" :rows="2" animated /></div>
      </template>

      <template v-else-if="activeView === 'requests'">
        <section class="filter-bar">
          <div class="filter-copy"><h2>额度消耗</h2></div>
          <div class="filters">
            <el-button text @click="loadAllLogs">近 365 天</el-button>
            <el-date-picker v-model="dateRange" type="daterange" value-format="YYYY-MM-DD" range-separator="至" start-placeholder="开始日期" end-placeholder="结束日期" :clearable="false" />
            <el-button :icon="Search" :loading="loadingLogs || loadingUsage || loadingSummary" @click="loadRequests()">查询</el-button>
          </div>
        </section>
        <RequestUsage :statistics="usageStatistics" :loading="loadingUsage || loadingSummary" :error="usageError" :selected-date="selectedUsageDate" @update:selected-date="changeUsageDate" @view-day="viewUsageDay" @select-account="switchAccount" />
        <el-card class="table-card" shadow="never">
          <div class="table-topline"><h2>请求明细</h2><span>{{ logIssues.length ? '已读取账号共' : '共' }} <strong>{{ logTotal.toLocaleString() }}</strong> 条记录</span></div>
          <el-table :data="logs" v-loading="loadingLogs" stripe class="logs-table" empty-text="选择时间范围后查询请求记录">
            <el-table-column v-if="!activeAccountId" prop="accountName" label="账号" min-width="130" show-overflow-tooltip />
            <el-table-column prop="createdAt" label="时间" min-width="170"><template #default="scope">{{ formatTime(scope.row.createdAt) }}</template></el-table-column>
            <el-table-column prop="model" label="模型" min-width="190" show-overflow-tooltip />
            <el-table-column prop="quota" label="消耗" width="150" align="right"><template #default="scope">{{ currency(scope.row.quota) }}</template></el-table-column>
            <el-table-column prop="promptTokens" label="输入 Token" width="130" align="right"><template #default="scope">{{ number(scope.row.promptTokens) }}</template></el-table-column>
            <el-table-column prop="completionTokens" label="输出 Token" width="130" align="right"><template #default="scope">{{ number(scope.row.completionTokens) }}</template></el-table-column>
          </el-table>
          <div class="pagination-row"><span>每页 {{ logPageSize }} 条</span><el-pagination v-model:current-page="logPage" :page-size="logPageSize" :total="logTotal" layout="prev, pager, next" @current-change="loadLogs" /></div>
        </el-card>
      </template>

      <template v-else-if="activeView === 'updates'"><UpdateManager :api="api" /></template>
      <template v-else>
        <section class="checkin-stats">
          <div><span><el-icon><CircleCheck /></el-icon>今日完成</span><strong>{{ checkinTodayLabel }}</strong></div>
          <div><span><el-icon><Calendar /></el-icon>所选月份签到</span><strong>{{ summary?.checkin?.checkinCount ?? '—' }} <small>次</small></strong></div>
          <div><span><el-icon><Coin /></el-icon>所选月份奖励</span><strong class="reward-total">{{ currency(summary?.checkin?.totalQuota) }}</strong></div>
        </section>
        <section class="filter-bar"><div class="filter-copy"><h2>今日签到</h2></div><span class="section-meta"><el-icon><Clock /></el-icon>北京时间</span></section>
        <TransitionGroup name="card-list" tag="div" class="checkin-account-grid">
          <AccountCheckin v-for="(account, index) in visibleAccounts" :key="account.id" :account="account" :style="{ '--card-delay': Math.min(index, 6) * 45 + 'ms' }" :busy="signingAccounts.includes(account.id)" @configure="openCheckinSettings" @run="runCheckin" />
        </TransitionGroup>
        <el-empty v-if="!visibleAccounts.length" description="添加账号后即可设置签到计划"><el-button type="primary" :icon="Plus" @click="openSettings">添加账号</el-button></el-empty>
        <el-card class="table-card checkin-history" shadow="never">
          <div class="table-topline"><h2>签到明细</h2><el-date-picker v-model="checkinMonth" type="month" value-format="YYYY-MM" placeholder="选择月份" :clearable="false" @change="loadSummary()" /></div>
          <el-table :data="summary?.checkin?.records || []" v-loading="loadingSummary" stripe empty-text="当前月份暂无签到记录">
            <el-table-column v-if="!activeAccountId" prop="accountName" label="账号" min-width="140" />
            <el-table-column prop="date" label="签到日期" min-width="180" />
            <el-table-column prop="reward" label="奖励额度" min-width="130" align="right"><template #default="scope"><span class="reward-amount">+{{ currency(scope.row.reward) }}</span></template></el-table-column>
            <el-table-column label="签到前后额度" min-width="240"><template #default="scope"><span v-if="scope.row.balanceBefore != null && scope.row.balanceAfter != null">{{ currency(scope.row.balanceBefore) }} → {{ currency(scope.row.balanceAfter) }}</span><span v-else>未记录</span></template></el-table-column>
            <el-table-column label="状态" width="130" align="right"><template #default><el-tag type="success" size="small">已记录</el-tag></template></el-table-column>
          </el-table>
          <p v-if="summary?.checkin && !summary.checkin.available" class="table-error">{{ summary.checkin.error }}</p>
        </el-card>
      </template>
      </div>
      </Transition>
    </main>

    <el-dialog v-model="settingsVisible" :title="settingsDraft.id ? '账号资料' : '添加账号'" class="account-settings-dialog" width="min(580px, calc(100vw - 32px))" align-center :close-on-click-modal="!savingSettings" :close-on-press-escape="!savingSettings" :show-close="!savingSettings" destroy-on-close>
      <div class="settings-intro"><span class="settings-icon"><el-icon><Lock /></el-icon></span><div><strong>填写用户 ID 和个人访问令牌</strong><p>保存后自动读取数据，凭据加密保存在服务端。</p></div></div>
      <el-form label-position="top" class="settings-form" @submit.prevent="saveSettings">
        <el-form-item label="账号名称"><el-input v-model="settingsDraft.name" placeholder="例如主账号、备用号" /></el-form-item>
        <el-form-item label="站点地址" required><el-input v-model="settingsDraft.origin" placeholder="https://anyrouter.top" /><div v-if="editingAccount && !editingSameOrigin" class="field-hint">更换站点后请填写新站点的用户 ID 和个人令牌。</div></el-form-item>
        <el-form-item label="用户 ID" required><el-input v-model="settingsDraft.userId" inputmode="numeric" placeholder="填写该站点账号的数字用户 ID" /></el-form-item>
        <el-form-item label="个人访问令牌" :required="!editingAccount?.hasRefreshCookie">
          <el-input v-model="settingsDraft.personalToken" type="password" show-password autocomplete="off" :placeholder="hasSavedToken ? '已保存，留空保留原令牌' : '粘贴该账号的个人访问令牌'" />
          <div class="field-hint">使用站点个人设置中的访问令牌，并开启个人资料、签到和请求记录的查看权限。</div>
          <div v-if="editingAccount?.hasRefreshCookie" class="field-hint">该账号已保存会话刷新凭据，可继续由服务端刷新短期令牌。</div>
        </el-form-item>
        <el-collapse class="cookie-fields">
          <el-collapse-item title="验证 Cookie（可选）" name="cookies">
            <p class="field-hint cookie-explanation">服务端遇到当前支持的验证页时会自动更新 acw_sc__v2 并重试。已有字段可在这里填写，每项只填写值，留空保留已保存值。</p>
            <el-form-item v-for="name in cookieNames" :key="name" :label="name">
              <el-input v-model="settingsDraft.verificationCookies[name]" type="password" show-password autocomplete="off" :placeholder="editingSameOrigin && editingAccount?.verificationCookies?.[name] ? '已保存，留空保留' : '可留空，由服务端处理站点验证'" />
            </el-form-item>
            <el-checkbox v-if="editingAccount?.hasCookies" v-model="settingsDraft.clearVerificationCookies">保存时清除旧验证 Cookie，并重新获取</el-checkbox>
            <p v-if="editingAccount?.cookiesUpdatedAt" class="field-hint">Cookie 更新于 {{ formatTime(editingAccount.cookiesUpdatedAt) }}</p>
          </el-collapse-item>
        </el-collapse>
      </el-form>
      <p v-if="formError" class="form-error" role="alert">{{ formError }}</p>
      <template #footer><el-button :disabled="savingSettings" @click="settingsVisible = false">取消</el-button><el-button type="primary" :loading="savingSettings" @click="saveSettings">保存并读取</el-button></template>
    </el-dialog>
    <CheckinSettings v-model="checkinSettingsVisible" :account="checkinSettingsAccount" :saving="savingCheckinSettings" :error="checkinSettingsError" @save="saveCheckinSettings" />
  </div>
  </el-config-provider>
</template>

<script setup>
import { computed, defineAsyncComponent, onMounted, onUnmounted, reactive, ref } from 'vue';
import AccountCheckin from './AccountCheckin.vue';
import CheckinSettings from './CheckinSettings.vue';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import ElMessage from 'element-plus/es/components/message/index';
import ElMessageBox from 'element-plus/es/components/message-box/index';
import {
  ArrowRight, Calendar, Check, CircleCheck, Clock, Coin, Connection, DataAnalysis, DataLine, Delete, EditPen, Lock, Monitor,
  Plus, Refresh, Search, Setting, SwitchButton, Tickets, Upload, User, UserFilled, Wallet, WarningFilled
} from '@element-plus/icons-vue';

const RequestUsage = defineAsyncComponent(() => import('./RequestUsage.vue'));
const UpdateManager = defineAsyncComponent(() => import('./UpdateManager.vue'));
const authenticated = ref(false);
const loginPassword = ref('');
const localLoginPassword = ref('');
const loginError = ref('');
const loginBusy = ref(false);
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
let summaryRequest = 0;
let logRequest = 0;
let usageRequest = 0;
let settingsRequest = 0;

const currentAccount = computed(() => accounts.value.find(account => account.id === activeAccountId.value) || null);
const checkinSettingsAccount = computed(() => accounts.value.find(account => account.id === checkinSettingsAccountId.value) || null);
const connectionLabel = computed(() => {
  if (!accounts.value.length || !summary.value) return '等待连接';
  if (summary.value.stale) return '上次读取的数据';
  return summary.value.partial ? '部分账号需检查' : '数据已连接';
});
const editingAccount = computed(() => accounts.value.find(account => account.id === settingsDraft.id) || null);
const editingSameOrigin = computed(() => editingAccount.value?.origin === settingsDraft.origin.trim().replace(/\/$/, ''));
const hasSavedToken = computed(() => editingSameOrigin.value && editingAccount.value?.hasPersonalToken);
const visibleAccounts = computed(() => activeAccountId.value ? accounts.value.filter(account => account.id === activeAccountId.value) : accounts.value);
const siteHost = computed(() => {
  if (!activeAccountId.value) return '全部账号 · ' + accounts.value.length;
  try { return new URL(currentAccount.value?.origin).host; } catch { return ''; }
});
const pageTitle = computed(() => ({ overview: '账户总览', accounts: '账号监控', requests: '请求记录', checkins: '签到记录', updates: '系统更新' })[activeView.value]);
const pageDescription = computed(() => ({
  overview: '掌握账户额度、用量与签到奖励。',
  accounts: '管理账号资料，查看各账号的连接与额度状态。',
  requests: '查看各账号的每日、每周、每月消耗与请求明细。',
  checkins: '安排每日签到，确认奖励与额度变化。',
  updates: '检测版本、安装更新，并管理自动更新计划。'
})[activeView.value]);
const currentMonth = computed(() => localDateKey(new Date()).slice(0, 7));
const shownIssues = computed(() => activeView.value === 'requests' ? logIssues.value : summary.value?.issues || []);
const checkinTodayLabel = computed(() => {
  const checked = visibleAccounts.value.filter(account => account.todayCheckin?.status === 'confirmed').length;
  if (!activeAccountId.value) return checked + ' / ' + accounts.value.length + ' 个账号已签到';
  return checked ? '已签到' : '未签到';
});

function emptyDraft() {
  return { id: '', name: '', origin: 'https://anyrouter.top', userId: '', personalToken: '',
    verificationCookies: { acw_sc__v2: '', acw_tc: '', cdn_sec_tc: '' }, clearVerificationCookies: false };
}
function localDateKey(date) {
  return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
}
function defaultDateRange() {
  const end = new Date();
  return [localDateKey(new Date(end.getTime() - 29 * 86400000)), localDateKey(end)];
}
function loadAllLogs() {
  dateRange.value = [localDateKey(new Date(Date.now() - 364 * 86400000)), localDateKey(new Date())];
  void loadRequests();
}
async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options, credentials: 'same-origin',
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers }
  });
  const result = await response.json().catch(() => ({}));
  if (response.status === 401 && result.code === 'LOCAL_SESSION_REQUIRED') {
    authenticated.value = false;
  }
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
  loginBusy.value = true;
  loginError.value = '';
  try {
    await api('/api/login', { method: 'POST', body: JSON.stringify({ password: loginPassword.value }) });
    authenticated.value = true;
    loginPassword.value = '';
    activeAccountId.value = '';
    await loadSettings();
    if (activeView.value !== 'updates') await loadSummary();
    if (activeView.value === 'requests') await loadRequests();
  } catch (error) {
    loginError.value = error.message;
  } finally { loginBusy.value = false; }
}
async function logout() {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  summaryRequest += 1;
  logRequest += 1;
  usageRequest += 1;
  usageStatistics.value = null;
  usageError.value = '';
  loadingUsage.value = false;
  settingsRequest += 1;
  authenticated.value = false;
  accounts.value = [];
  activeAccountId.value = '';
  summary.value = null;
  logs.value = [];
  logIssues.value = [];
  pageError.value = '';
  settingsVisible.value = false;
  checkinSettingsVisible.value = false;
}
function openSettings() {
  Object.assign(settingsDraft, emptyDraft());
  formError.value = '';
  settingsVisible.value = true;
}
function editAccount(account) {
  if (!account) return openSettings();
  Object.assign(settingsDraft, emptyDraft(), { id: account.id, name: account.name, origin: account.origin, userId: account.userId || '' });
  formError.value = '';
  settingsVisible.value = true;
}
async function saveSettings() {
  if (savingSettings.value) return;
  formError.value = '';
  if (!/^\d{1,20}$/.test(settingsDraft.userId.trim())) {
    formError.value = '请填写数字用户 ID';
    return;
  }
  const legacySession = editingSameOrigin.value && editingAccount.value?.hasRefreshCookie;
  if (!settingsDraft.personalToken.trim() && !hasSavedToken.value && !legacySession) {
    formError.value = '请填写已开启资料、签到和请求记录读取权限的个人访问令牌';
    return;
  }
  savingSettings.value = true;
  try {
    const creating = !settingsDraft.id;
    const saved = await api(creating ? '/api/accounts' : '/api/accounts/' + encodeURIComponent(settingsDraft.id), {
      method: creating ? 'POST' : 'PUT', body: JSON.stringify(settingsDraft)
    });
    settingsVisible.value = false;
    Object.assign(settingsDraft, emptyDraft());
    await loadSettings();
    const result = await refreshData(saved.account.id, false);
    if (result?.ok) ElMessage.success(creating ? '账号已添加，数据已读取' : '账号已更新，数据已刷新');
    else ElMessage.warning('账号已保存，读取结果请查看页面提示');
  } catch (error) {
    if (settingsVisible.value) formError.value = error.message;
    else pageError.value = error.message;
  }
  finally { savingSettings.value = false; }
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
  } finally {
    savingCheckinSettings.value = false;
  }
}
async function runCheckin(account) {
  if (signingAccounts.value.includes(account.id)) return;
  signingAccounts.value = [...signingAccounts.value, account.id];
  try {
    const { result } = await api('/api/accounts/' + encodeURIComponent(account.id) + '/checkin', { method: 'POST' });
    await loadSettings();
    await loadSummary();
    if (result.status === 'confirmed') ElMessage.success(account.name + ' · 今日签到已确认' + (result.reward == null ? '' : ' +' + currency(result.reward)));
    else ElMessage.warning(result.message || '签到结果待确认');
  } catch (error) { ElMessage.error(error.message); }
  finally { signingAccounts.value = signingAccounts.value.filter(id => id !== account.id); }
}

async function pollCheckins() {
  if (!authenticated.value || savingSettings.value || savingCheckinSettings.value || refreshing.value || loadingSummary.value || signingAccounts.value.length) return;
  const previous = accounts.value.map(account => account.todayCheckin?.confirmedAt || '').join('|');
  try {
    await loadSettings();
    const current = accounts.value.map(account => account.todayCheckin?.confirmedAt || '').join('|');
    if (previous !== current) await loadSummary();
  } catch { /* The next poll retries while the last known state remains visible. */ }
}
async function loadSummary(force = false) {
  if (!authenticated.value) return { ok: false };
  const requestId = ++summaryRequest;
  const accountId = activeAccountId.value;
  const month = checkinMonth.value || currentMonth.value;
  loadingSummary.value = true;
  pageError.value = '';
  try {
    const result = force
      ? await api('/api/refresh', { method: 'POST', body: JSON.stringify({ accountId, month }) })
      : await api('/api/data/summary?' + new URLSearchParams({ accountId, month }));
    if (requestId !== summaryRequest || accountId !== activeAccountId.value || month !== (checkinMonth.value || currentMonth.value)) return { ok: false };
    summary.value = result;
    accounts.value = result.accounts;
    return { ok: !result.stale && !result.partial && !result.issues?.length };
  } catch (error) {
    if (requestId === summaryRequest) {
      summary.value = null;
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
      result = await loadSummary(true);
    } else {
      const refreshed = await api('/api/refresh', { method: 'POST', body: JSON.stringify({ accountId, month: checkinMonth.value || currentMonth.value }) });
      result = { ok: !refreshed.stale && !refreshed.issues?.length };
      await loadSummary();
    }
    if (activeView.value === 'requests') {
      const logResult = await loadRequests(true);
      result.ok = result.ok && logResult.ok;
    }
    if (notify) {
      if (result.ok) ElMessage.success('数据已刷新，验证 Cookie 已由服务端处理');
      else ElMessage.warning('刷新完成，部分账号需要检查凭据或网络');
    }
    return result;
  } catch (error) {
    pageError.value = error.message;
    await loadSettings();
    if (accountId !== activeAccountId.value) await loadSummary();
    return { ok: false };
  } finally { refreshing.value = false; }
}
async function loadLogs(page = 1) {
  if (!authenticated.value || !dateRange.value?.[0] || !dateRange.value?.[1]) return { ok: false };
  const requestId = ++logRequest;
  const accountId = activeAccountId.value;
  loadingLogs.value = true;
  pageError.value = '';
  logIssues.value = [];
  try {
    const from = new Date(dateRange.value[0] + 'T00:00:00+08:00').toISOString();
    const end = Math.min(new Date(dateRange.value[1] + 'T00:00:00+08:00').getTime() + 86400000, Date.now());
    const query = new URLSearchParams({ accountId, from, to: new Date(end).toISOString(), page: String(page), pageSize: String(logPageSize) });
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
  try {
    const query = new URLSearchParams({ accountId, from: dateRange.value[0], to: dateRange.value[1],
      date: selectedUsageDate.value, refresh: String(force) });
    const result = await api('/api/data/usage?' + query);
    if (requestId !== usageRequest || accountId !== activeAccountId.value) return { ok: false };
    usageStatistics.value = result;
    return { ok: !result.partial };
  } catch (error) {
    if (requestId === usageRequest) {
      usageStatistics.value = null;
      usageError.value = error.message;
    }
    return { ok: false };
  } finally { if (requestId === usageRequest) loadingUsage.value = false; }
}
async function loadRequests(force = false) {
  const results = await Promise.all([loadLogs(1), loadUsage(force)]);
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
  if (view !== 'requests' && view !== 'updates' && !summary.value) void loadSummary();
}
async function switchAccount(accountId) {
  activeAccountId.value = accountId || '';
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
  await loadSummary();
  if (activeView.value === 'requests') await loadRequests();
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
  return '$' + Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
}
function formatTime(value) {
  return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—';
}
onMounted(async () => {
  checkinPollTimer = setInterval(pollCheckins, 15000);
  try {
    const state = await api('/api/session');
    localLoginPassword.value = state.loginPassword || '';
    authenticated.value = state.authenticated;
    if (authenticated.value) {
      await loadSettings();
      await loadSummary();
    }
  } catch (error) { pageError.value = error.message; }
});
onUnmounted(() => clearInterval(checkinPollTimer));
</script>
