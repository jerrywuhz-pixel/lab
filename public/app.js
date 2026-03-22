const state = {
  trades: [],
  reminders: [],
  filters: {
    status: "ALL",
    ticker: "",
  },
};

const openTradeForm = document.getElementById("openTradeForm");
const importForm = document.getElementById("importForm");
const importResult = document.getElementById("importResult");
const statsSummary = document.getElementById("statsSummary");
const strategyStats = document.getElementById("strategyStats");
const tickerStats = document.getElementById("tickerStats");
const monthlyStats = document.getElementById("monthlyStats");
const expiredWorkflow = document.getElementById("expiredWorkflow");
const reviewWorkflow = document.getElementById("reviewWorkflow");
const tradeList = document.getElementById("tradeList");
const reminderList = document.getElementById("reminderList");
const refreshBtn = document.getElementById("refreshBtn");
const jumpExpiredBtn = document.getElementById("jumpExpiredBtn");
const jumpReviewBtn = document.getElementById("jumpReviewBtn");
const statusFilter = document.getElementById("statusFilter");
const tickerFilter = document.getElementById("tickerFilter");
const tradeCardTemplate = document.getElementById("tradeCardTemplate");

openTradeForm.addEventListener("submit", onCreateTrade);
importForm.addEventListener("submit", onImportTrades);
refreshBtn.addEventListener("click", loadTrades);
jumpExpiredBtn.addEventListener("click", () => {
  statusFilter.value = "EXPIRED_OPEN";
  state.filters.status = "EXPIRED_OPEN";
  renderTrades();
});
jumpReviewBtn.addEventListener("click", () => {
  statusFilter.value = "NEEDS_REVIEW";
  state.filters.status = "NEEDS_REVIEW";
  renderTrades();
});
statusFilter.addEventListener("change", () => {
  state.filters.status = statusFilter.value;
  renderTrades();
});
tickerFilter.addEventListener("input", () => {
  state.filters.ticker = tickerFilter.value.trim().toUpperCase();
  renderTrades();
});

openTradeForm.openDate.value = todayInputValue();
openTradeForm.openFee.value = "0";

loadTrades();

async function loadTrades() {
  const response = await fetch("/api/trades");
  const payload = await response.json();
  state.trades = payload.trades;
  state.reminders = payload.reminders;
  state.stats = payload.stats;
  state.workflows = payload.workflows;
  renderStats();
  renderWorkflows();
  renderReminders();
  renderTrades();
}

async function onCreateTrade(event) {
  event.preventDefault();
  const formData = new FormData(openTradeForm);
  const payload = Object.fromEntries(formData.entries());

  await fetch("/api/trades", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  openTradeForm.reset();
  openTradeForm.openFee.value = "0";
  loadTrades();
}

async function onImportTrades(event) {
  event.preventDefault();
  const formData = new FormData(importForm);
  const payload = Object.fromEntries(formData.entries());

  importResult.textContent = "正在导入，请稍候...";

  try {
    const response = await fetch("/api/import/excel", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "导入失败");
    }

    importResult.textContent = `导入完成：新增 ${result.importedCount} 条，跳过 ${result.skippedCount} 条，当前共 ${result.totalCount} 条记录，补挂复盘 ${result.attachedReviewCount} 条。`;
    await loadTrades();
  } catch (error) {
    importResult.textContent = `导入失败：${error.message}`;
  }
}

function renderStats() {
  if (!state.stats) {
    statsSummary.innerHTML = "";
    return;
  }

  const summaryItems = [
    ["总记录", `${state.stats.totalTrades}`],
    ["持仓中", `${state.stats.openTrades}`],
    ["已平仓", `${state.stats.closedTrades}`],
    ["已实现盈亏", formatCurrency(state.stats.realizedPnl)],
    ["胜率", formatPercent(state.stats.winRate)],
    ["待补复盘", `${state.stats.needsReviewCount}`],
  ];
  statsSummary.innerHTML = summaryItems
    .map(([label, value]) => `<div class="stat-card"><span>${label}</span><strong>${value}</strong></div>`)
    .join("");

  renderMiniTable(
    strategyStats,
    state.stats.byStrategy,
    (item) => [item.strategyBucket === "INCOME" ? "收租" : "做多", `${item.count} 笔`, formatCurrency(item.realizedPnl)],
  );
  renderMiniTable(
    tickerStats,
    state.stats.byTicker,
    (item) => [item.ticker, `${item.count} 笔`, formatCurrency(item.realizedPnl)],
  );
  renderMiniTable(
    monthlyStats,
    state.stats.monthly,
    (item) => [item.month, `${item.count} 笔`, formatCurrency(item.realizedPnl)],
  );
}

function renderWorkflows() {
  renderExpiredWorkflow();
  renderReviewWorkflow();
}

function renderExpiredWorkflow() {
  const rows = state.workflows?.expiredOpenTrades || [];
  if (!rows.length) {
    expiredWorkflow.className = "mini-table empty-state";
    expiredWorkflow.textContent = "暂无已过期未补完记录。";
    return;
  }

  expiredWorkflow.className = "mini-table";
  expiredWorkflow.innerHTML = "";

  for (const trade of rows) {
    const card = document.createElement("div");
    card.className = "workflow-card";
    card.innerHTML = `
      <div>
        <h4>${trade.ticker} ${trade.positionSide} ${trade.optionType}</h4>
        <p>${formatNumber(trade.strike)} 行权价 | 到期 ${formatDate(trade.expirationDate)} | 开仓 ${formatDate(trade.openDate)}</p>
      </div>
    `;

    const form = document.createElement("form");
    form.className = "workflow-form";
    form.innerHTML = `
      <div class="workflow-form-grid">
        <label>
          平仓日
          <input name="closeDate" type="date" required />
        </label>
        <label>
          平仓权利金
          <input name="closePremium" type="number" step="0.01" required />
        </label>
        <label>
          平仓手续费
          <input name="closeFee" type="number" step="0.01" value="0" />
        </label>
        <label>
          退出原因
          <input name="exitReason" placeholder="到期归零 / 被动止损 / 展期前平仓" />
        </label>
      </div>
      <button class="secondary-btn" type="submit">补录这笔结果</button>
    `;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const formData = new FormData(form);
      const payload = {
        updates: [{
          id: trade.id,
          ...Object.fromEntries(formData.entries()),
        }],
      };
      await fetch("/api/trades/batch-close", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      await loadTrades();
    });
    card.appendChild(form);
    expiredWorkflow.appendChild(card);
  }
}

function renderReviewWorkflow() {
  const rows = state.workflows?.pendingReviewTrades || [];
  if (!rows.length) {
    reviewWorkflow.className = "mini-table empty-state";
    reviewWorkflow.textContent = "暂无待补复盘记录。";
    return;
  }

  reviewWorkflow.className = "mini-table";
  reviewWorkflow.innerHTML = "";

  for (const trade of rows) {
    const card = document.createElement("div");
    card.className = "workflow-card";
    card.innerHTML = `
      <div>
        <h4>${trade.ticker} ${trade.positionSide} ${trade.optionType}</h4>
        <p>平仓 ${formatDate(trade.closeDate)} | 盈亏 ${formatCurrency(trade.profitLoss)} | 持有 ${trade.holdingDays} 天</p>
      </div>
    `;

    const form = document.createElement("form");
    form.className = "workflow-form";
    form.innerHTML = `
      <label>
        复盘
        <textarea name="review" rows="3" placeholder="记录执行、情绪、风险控制和优化点"></textarea>
      </label>
      <div class="workflow-form-grid">
        <label>
          自评分
          <input name="reviewScore" type="number" min="1" max="10" step="1" />
        </label>
        <div></div>
      </div>
      <button class="ghost-btn" type="submit">保存这笔复盘</button>
    `;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const formData = new FormData(form);
      const payload = {
        updates: [{
          id: trade.id,
          ...Object.fromEntries(formData.entries()),
        }],
      };
      await fetch("/api/trades/batch-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      await loadTrades();
    });
    card.appendChild(form);
    reviewWorkflow.appendChild(card);
  }
}

function renderReminders() {
  reminderList.innerHTML = "";

  if (!state.reminders.length) {
    reminderList.className = "reminder-list empty-state";
    reminderList.textContent = "暂无触发中的到期提醒。";
    return;
  }

  reminderList.className = "reminder-list";

  for (const reminder of state.reminders) {
    const item = document.createElement("div");
    item.className = "reminder-item";
    item.innerHTML = `
      <div>
        <strong>${reminder.ticker} ${reminder.optionType} ${formatNumber(reminder.strike)}</strong>
        <span>到期日 ${formatDate(reminder.expirationDate)}，剩余 ${reminder.daysToExpiration} 天</span>
      </div>
      <span class="pill">${formatReminderLabel(reminder.reminderLevel)}</span>
    `;
    reminderList.appendChild(item);
  }
}

function renderTrades() {
  const filteredTrades = state.trades.filter((trade) => {
    if (state.filters.status === "OPEN" && trade.status !== "OPEN") {
      return false;
    }

    if (state.filters.status === "CLOSED" && trade.status !== "CLOSED") {
      return false;
    }

    if (state.filters.status === "EXPIRED_OPEN" && !trade.isExpiredOpen) {
      return false;
    }

    if (state.filters.status === "NEEDS_REVIEW" && !trade.needsReview) {
      return false;
    }

    if (state.filters.ticker && !trade.ticker.includes(state.filters.ticker)) {
      return false;
    }

    return true;
  });

  tradeList.innerHTML = "";

  if (!filteredTrades.length) {
    tradeList.className = "trade-list empty-state";
    tradeList.textContent = "当前筛选条件下没有记录。";
    return;
  }

  tradeList.className = "trade-list";

  for (const trade of filteredTrades) {
    const fragment = tradeCardTemplate.content.cloneNode(true);
    const card = fragment.querySelector(".trade-card");
    const title = fragment.querySelector(".trade-title");
    const strategyBadge = fragment.querySelector(".strategy-badge");
    const statusBadge = fragment.querySelector(".status-badge");
    const reminderBadge = fragment.querySelector(".reminder-badge");
    const subtitle = fragment.querySelector(".trade-subtitle");
    const metrics = fragment.querySelector(".trade-metrics");
    const details = fragment.querySelector(".trade-details");
    const notes = fragment.querySelector(".trade-notes");
    const actions = fragment.querySelector(".trade-actions");

    title.textContent = `${trade.ticker} ${trade.positionSide} ${trade.optionType}`;
    strategyBadge.textContent = trade.strategyBucket === "INCOME" ? "收租" : "做多";
    statusBadge.textContent = trade.status === "OPEN" ? "持仓中" : "已平仓";
    statusBadge.classList.toggle("closed", trade.status === "CLOSED");

    if (trade.reminderLevel) {
      reminderBadge.classList.remove("hidden");
      reminderBadge.textContent = formatReminderLabel(trade.reminderLevel);
    }

    subtitle.textContent = `${formatNumber(trade.strike)} 行权价 | 到期 ${formatDate(trade.expirationDate)} | 开仓 ${formatDate(trade.openDate)}${trade.closeDate ? ` | 平仓 ${formatDate(trade.closeDate)}` : ""}`;
    metrics.innerHTML = `
      <div class="metric-profit ${trade.profitLoss >= 0 ? "positive" : "negative"}">${formatCurrency(trade.profitLoss)}</div>
      <div class="muted">ROC ${formatPercent(trade.roc)}${trade.annualizedRoc != null ? ` | 年化 ${formatPercent(trade.annualizedRoc)}` : ""}</div>
    `;

    const detailItems = [
      ["数量", `${trade.quantity} 张`],
      ["开仓权利金", formatCurrency(trade.openPremium * trade.quantity * 100)],
      ["手续费", formatCurrency(trade.totalFees)],
      ["资金占用", formatCurrency(trade.capitalBase)],
      ["持有天数", `${trade.holdingDays} 天`],
      ["剩余到期", `${trade.daysToExpiration} 天`],
      ["事件", trade.eventTag || "未填写"],
      ["退出原因", trade.exitReason || "未填写"],
    ];
    details.innerHTML = detailItems.map(renderDetailBox).join("");

    const noteBlocks = [
      trade.thesis ? renderNote("开仓逻辑", trade.thesis) : "",
      trade.plan ? renderNote("交易计划", trade.plan) : "",
      trade.notes ? renderNote("备注", trade.notes) : "",
      trade.review ? renderNote(`复盘${trade.reviewScore != null ? `（${trade.reviewScore}/10）` : ""}`, trade.review) : renderNote("复盘", "尚未填写"),
    ];
    notes.innerHTML = noteBlocks.join("");

    if (trade.isExpiredOpen) {
      notes.innerHTML += renderNote("状态提示", "这笔记录在导入源里没有平仓信息，但到期日已经过去了，建议补录实际结果。");
    }

    if (trade.status === "OPEN") {
      actions.appendChild(buildCloseForm(trade));
      actions.appendChild(buildReviewForm(trade));
    } else {
      actions.appendChild(buildReviewForm(trade));
    }

    tradeList.appendChild(card);
  }
}

function buildCloseForm(trade) {
  const form = document.createElement("form");
  form.className = "inline-form";
  form.innerHTML = `
    <label>
      平仓日
      <input name="closeDate" type="date" required />
    </label>
    <label>
      平仓权利金
      <input name="closePremium" type="number" step="0.01" required />
    </label>
    <label>
      平仓手续费
      <input name="closeFee" type="number" step="0.01" value="0" />
    </label>
    <label>
      退出原因
      <input name="exitReason" placeholder="止盈 / 止损 / 到期" />
    </label>
    <button class="secondary-btn span-all" type="submit">提交平仓更新</button>
  `;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(form);
    const payload = Object.fromEntries(formData.entries());
    await fetch(`/api/trades/${trade.id}/close`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    loadTrades();
  });
  return form;
}

function buildReviewForm(trade) {
  const form = document.createElement("form");
  form.className = "inline-form";
  form.innerHTML = `
    <label class="span-all">
      复盘
      <textarea name="review" rows="3" placeholder="记录执行偏差、情绪、风控和下次优化点">${escapeHtml(trade.review || "")}</textarea>
    </label>
    <label>
      自评分
      <input name="reviewScore" type="number" min="1" max="10" step="1" value="${trade.reviewScore ?? ""}" />
    </label>
    <div class="span-all">
      <button class="ghost-btn" type="submit">${trade.review ? "更新复盘" : "保存复盘"}</button>
      ${trade.needsReview ? '<span class="pill">已平仓，待补复盘</span>' : ""}
    </div>
  `;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(form);
    const payload = Object.fromEntries(formData.entries());
    await fetch(`/api/trades/${trade.id}/review`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    loadTrades();
  });
  return form;
}

function renderDetailBox([label, value]) {
  return `
    <div class="detail-box">
      <span>${label}</span>
      <strong>${value}</strong>
    </div>
  `;
}

function renderNote(title, content) {
  return `
    <div class="note-box">
      <strong>${title}</strong>
      <div>${escapeHtml(content)}</div>
    </div>
  `;
}

function renderMiniTable(container, rows, formatter) {
  if (!rows || !rows.length) {
    container.className = "mini-table empty-state";
    container.textContent = "暂无数据";
    return;
  }

  container.className = "mini-table";
  container.innerHTML = rows
    .map((row) => {
      const [title, count, value] = formatter(row);
      return `
        <div class="mini-row">
          <strong>${title}</strong>
          <span>${count}</span>
          <strong>${value}</strong>
        </div>
      `;
    })
    .join("");
}

function formatReminderLabel(level) {
  if (level === "D-14") {
    return "到期前 14 天";
  }
  if (level === "D-7") {
    return "到期前 7 天";
  }
  return "到期日";
}

function formatDate(dateString) {
  if (!dateString) {
    return "-";
  }

  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(`${dateString}T00:00:00`));
}

function formatCurrency(value) {
  if (value == null || Number.isNaN(Number(value))) {
    return "-";
  }

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(Number(value));
}

function formatPercent(value) {
  if (value == null || Number.isNaN(Number(value))) {
    return "-";
  }

  return `${(Number(value) * 100).toFixed(2)}%`;
}

function formatNumber(value) {
  return Number(value).toLocaleString("en-US", {
    maximumFractionDigits: 2,
  });
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function todayInputValue() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
