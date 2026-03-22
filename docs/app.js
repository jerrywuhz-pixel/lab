const STORAGE_KEY = "options-review-tool.trades.v1";

const state = {
  trades: [],
  reminders: [],
  stats: null,
  workflows: null,
  filters: {
    status: "ALL",
    ticker: "",
  },
};

const openTradeForm = document.getElementById("openTradeForm");
const importForm = document.getElementById("importForm");
const importResult = document.getElementById("importResult");
const exportBtn = document.getElementById("exportBtn");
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
exportBtn.addEventListener("click", onExportTrades);
refreshBtn.addEventListener("click", loadTrades);
jumpExpiredBtn.addEventListener("click", () => applyStatusFilter("EXPIRED_OPEN"));
jumpReviewBtn.addEventListener("click", () => applyStatusFilter("NEEDS_REVIEW"));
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

function loadTrades() {
  state.trades = computeViewModel(readStoredTrades());
  state.reminders = buildReminderSummary(state.trades);
  state.stats = buildStatsSummary(state.trades);
  state.workflows = buildWorkflowSummary(state.trades);
  renderStats();
  renderWorkflows();
  renderReminders();
  renderTrades();
}

function readStoredTrades() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const trades = raw ? JSON.parse(raw) : [];
    return Array.isArray(trades) ? trades : [];
  } catch {
    return [];
  }
}

function writeStoredTrades(trades) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(trades));
}

function updateTrades(mutator) {
  const trades = readStoredTrades();
  mutator(trades);
  writeStoredTrades(trades);
  loadTrades();
}

function onCreateTrade(event) {
  event.preventDefault();
  const payload = Object.fromEntries(new FormData(openTradeForm).entries());

  updateTrades((trades) => {
    trades.push({
      id: crypto.randomUUID(),
      strategyBucket: payload.strategyBucket,
      positionSide: payload.positionSide,
      ticker: payload.ticker.trim().toUpperCase(),
      optionType: payload.optionType,
      eventTag: payload.eventTag || "",
      strike: Number(payload.strike),
      expirationDate: payload.expirationDate,
      openDate: payload.openDate,
      quantity: Number(payload.quantity),
      openPremium: Number(payload.openPremium),
      openFee: Number(payload.openFee || 0),
      collateral: normalizeNumber(payload.collateral),
      thesis: (payload.thesis || "").trim(),
      plan: (payload.plan || "").trim(),
      notes: (payload.notes || "").trim(),
      status: "OPEN",
      closeDate: "",
      closePremium: null,
      closeFee: null,
      exitReason: "",
      review: "",
      reviewScore: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  });

  openTradeForm.reset();
  openTradeForm.openDate.value = todayInputValue();
  openTradeForm.openFee.value = "0";
}

async function onImportTrades(event) {
  event.preventDefault();
  const fileInput = document.getElementById("importFile");
  const mode = importForm.mode.value === "replace" ? "replace" : "append";
  const file = fileInput.files?.[0];

  if (!file) {
    importResult.textContent = "请先选择一个 Excel 文件。";
    return;
  }

  if (typeof JSZip === "undefined") {
    importResult.textContent = "Excel 解析库加载失败，请稍后重试。";
    return;
  }

  importResult.textContent = "正在导入，请稍候...";

  try {
    const importPayload = await importTradesFromWorkbook(file);
    updateTrades((trades) => {
      const nextTrades = mode === "replace" ? [] : trades.slice();
      const existingKeys = new Set(nextTrades.map(buildImportKey));
      let importedCount = 0;
      let skippedCount = 0;

      for (const trade of importPayload.trades) {
        const key = buildImportKey(trade);
        if (existingKeys.has(key)) {
          skippedCount += 1;
          continue;
        }
        nextTrades.push(trade);
        existingKeys.add(key);
        importedCount += 1;
      }

      trades.splice(0, trades.length, ...nextTrades);
      importResult.textContent = `导入完成：新增 ${importedCount} 条，跳过 ${skippedCount} 条，当前共 ${trades.length} 条记录，补挂复盘 ${importPayload.attachedReviewCount} 条。`;
    });

    importForm.reset();
  } catch (error) {
    importResult.textContent = `导入失败：${error.message}`;
  }
}

function onExportTrades() {
  const trades = readStoredTrades();
  const blob = new Blob([JSON.stringify(trades, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `options-review-backup-${todayInputValue()}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

function applyStatusFilter(value) {
  statusFilter.value = value;
  state.filters.status = value;
  renderTrades();
}

function computeViewModel(trades) {
  return trades
    .map((trade) => enrichTrade(trade))
    .sort((a, b) => (b.openDate || "").localeCompare(a.openDate || ""));
}

function enrichTrade(trade) {
  const openAmount = trade.openPremium * trade.quantity * 100;
  const closeAmount = trade.closePremium == null ? null : trade.closePremium * trade.quantity * 100;
  const fees = Number(trade.openFee || 0) + Number(trade.closeFee || 0);
  const capitalBase = trade.collateral || Math.abs(trade.strike * trade.quantity * 100);
  let profitLoss = null;

  if (trade.positionSide === "SELL") {
    profitLoss = trade.status === "CLOSED" && closeAmount != null
      ? openAmount - closeAmount - fees
      : openAmount - Number(trade.openFee || 0);
  } else {
    profitLoss = trade.status === "CLOSED" && closeAmount != null
      ? closeAmount - openAmount - fees
      : -openAmount - Number(trade.openFee || 0);
  }

  const fallbackHoldingDays = trade.closeDate
    ? dateDiffInDays(trade.openDate, trade.closeDate)
    : dateDiffInDays(trade.openDate, todayInputValue());
  let holdingDays = fallbackHoldingDays;
  let roc = capitalBase ? profitLoss / capitalBase : null;
  let annualizedRoc = roc != null && holdingDays > 0 ? (roc / holdingDays) * 365 : null;
  let effectiveProfitLoss = profitLoss;

  if (trade.status === "CLOSED" && trade.importedMetrics) {
    if (isFiniteNumber(trade.importedMetrics.profitLoss)) {
      effectiveProfitLoss = trade.importedMetrics.profitLoss;
    }
    if (isFiniteNumber(trade.importedMetrics.holdingDays) && trade.importedMetrics.holdingDays > 0) {
      holdingDays = trade.importedMetrics.holdingDays;
    }
    roc = isFiniteNumber(trade.importedMetrics.roc)
      ? trade.importedMetrics.roc
      : capitalBase ? effectiveProfitLoss / capitalBase : null;
    annualizedRoc = isFiniteNumber(trade.importedMetrics.annualizedRoc)
      ? trade.importedMetrics.annualizedRoc
      : roc != null && holdingDays > 0 ? (roc / holdingDays) * 365 : null;
  }

  const daysToExpiration = dateDiffInDays(todayInputValue(), trade.expirationDate);

  return {
    ...trade,
    openAmount,
    closeAmount,
    totalFees: fees,
    profitLoss: effectiveProfitLoss,
    capitalBase,
    holdingDays,
    roc,
    annualizedRoc,
    daysToExpiration,
    reminderLevel: getReminderLevel(daysToExpiration, trade.status),
    needsReview: trade.status === "CLOSED" && !trade.review,
    isExpiredOpen: trade.status === "OPEN" && daysToExpiration < 0,
  };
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

  renderMiniTable(strategyStats, state.stats.byStrategy, (item) => [
    item.strategyBucket === "INCOME" ? "收租" : "做多",
    `${item.count} 笔`,
    formatCurrency(item.realizedPnl),
  ]);
  renderMiniTable(tickerStats, state.stats.byTicker, (item) => [
    item.ticker,
    `${item.count} 笔`,
    formatCurrency(item.realizedPnl),
  ]);
  renderMiniTable(monthlyStats, state.stats.monthly, (item) => [
    item.month,
    `${item.count} 笔`,
    formatCurrency(item.realizedPnl),
  ]);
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
        <label>平仓日<input name="closeDate" type="date" required /></label>
        <label>平仓权利金<input name="closePremium" type="number" step="0.01" required /></label>
        <label>平仓手续费<input name="closeFee" type="number" step="0.01" value="0" /></label>
        <label>退出原因<input name="exitReason" placeholder="到期归零 / 被动止损 / 展期前平仓" /></label>
      </div>
      <button class="secondary-btn" type="submit">补录这笔结果</button>
    `;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const payload = Object.fromEntries(new FormData(form).entries());
      updateTrades((trades) => {
        const index = trades.findIndex((item) => item.id === trade.id);
        if (index === -1) {
          return;
        }
        trades[index] = {
          ...trades[index],
          closeDate: payload.closeDate,
          closePremium: Number(payload.closePremium),
          closeFee: Number(payload.closeFee || 0),
          exitReason: (payload.exitReason || "").trim(),
          status: "CLOSED",
          updatedAt: new Date().toISOString(),
        };
      });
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
      <label>复盘<textarea name="review" rows="3" placeholder="记录执行、情绪、风险控制和优化点"></textarea></label>
      <div class="workflow-form-grid">
        <label>自评分<input name="reviewScore" type="number" min="1" max="10" step="1" /></label>
        <div></div>
      </div>
      <button class="ghost-btn" type="submit">保存这笔复盘</button>
    `;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const payload = Object.fromEntries(new FormData(form).entries());
      updateTrades((trades) => {
        const index = trades.findIndex((item) => item.id === trade.id);
        if (index === -1) {
          return;
        }
        trades[index] = {
          ...trades[index],
          review: (payload.review || "").trim(),
          reviewScore: payload.reviewScore ? Number(payload.reviewScore) : null,
          updatedAt: new Date().toISOString(),
        };
      });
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
    if (state.filters.status === "OPEN" && trade.status !== "OPEN") return false;
    if (state.filters.status === "CLOSED" && trade.status !== "CLOSED") return false;
    if (state.filters.status === "EXPIRED_OPEN" && !trade.isExpiredOpen) return false;
    if (state.filters.status === "NEEDS_REVIEW" && !trade.needsReview) return false;
    if (state.filters.ticker && !trade.ticker.includes(state.filters.ticker)) return false;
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

    details.innerHTML = [
      ["数量", `${trade.quantity} 张`],
      ["开仓权利金", formatCurrency(trade.openAmount)],
      ["手续费", formatCurrency(trade.totalFees)],
      ["资金占用", formatCurrency(trade.capitalBase)],
      ["持有天数", `${trade.holdingDays} 天`],
      ["剩余到期", `${trade.daysToExpiration} 天`],
      ["事件", trade.eventTag || "未填写"],
      ["退出原因", trade.exitReason || "未填写"],
    ].map(renderDetailBox).join("");

    notes.innerHTML = [
      trade.thesis ? renderNote("开仓逻辑", trade.thesis) : "",
      trade.plan ? renderNote("交易计划", trade.plan) : "",
      trade.notes ? renderNote("备注", trade.notes) : "",
      trade.review ? renderNote(`复盘${trade.reviewScore != null ? `（${trade.reviewScore}/10）` : ""}`, trade.review) : renderNote("复盘", "尚未填写"),
      trade.isExpiredOpen ? renderNote("状态提示", "这笔记录已过期但还没有平仓结果，建议尽快补录。") : "",
    ].join("");

    if (trade.status === "OPEN") {
      actions.appendChild(buildCloseForm(trade));
      actions.appendChild(buildReviewForm(trade));
    } else {
      actions.appendChild(buildReviewForm(trade));
    }

    tradeList.appendChild(fragment);
  }
}

function buildCloseForm(trade) {
  const form = document.createElement("form");
  form.className = "inline-form";
  form.innerHTML = `
    <label>平仓日<input name="closeDate" type="date" required /></label>
    <label>平仓权利金<input name="closePremium" type="number" step="0.01" required /></label>
    <label>平仓手续费<input name="closeFee" type="number" step="0.01" value="0" /></label>
    <label>退出原因<input name="exitReason" placeholder="止盈 / 止损 / 到期" /></label>
    <button class="secondary-btn span-all" type="submit">提交平仓更新</button>
  `;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const payload = Object.fromEntries(new FormData(form).entries());
    updateTrades((trades) => {
      const index = trades.findIndex((item) => item.id === trade.id);
      if (index === -1) return;
      trades[index] = {
        ...trades[index],
        closeDate: payload.closeDate,
        closePremium: Number(payload.closePremium),
        closeFee: Number(payload.closeFee || 0),
        exitReason: (payload.exitReason || "").trim(),
        status: "CLOSED",
        updatedAt: new Date().toISOString(),
      };
    });
  });
  return form;
}

function buildReviewForm(trade) {
  const form = document.createElement("form");
  form.className = "inline-form";
  form.innerHTML = `
    <label class="span-all">复盘<textarea name="review" rows="3" placeholder="记录执行偏差、情绪、风控和下次优化点">${escapeHtml(trade.review || "")}</textarea></label>
    <label>自评分<input name="reviewScore" type="number" min="1" max="10" step="1" value="${trade.reviewScore ?? ""}" /></label>
    <div class="span-all">
      <button class="ghost-btn" type="submit">${trade.review ? "更新复盘" : "保存复盘"}</button>
      ${trade.needsReview ? '<span class="pill">已平仓，待补复盘</span>' : ""}
    </div>
  `;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const payload = Object.fromEntries(new FormData(form).entries());
    updateTrades((trades) => {
      const index = trades.findIndex((item) => item.id === trade.id);
      if (index === -1) return;
      trades[index] = {
        ...trades[index],
        review: (payload.review || "").trim(),
        reviewScore: payload.reviewScore ? Number(payload.reviewScore) : null,
        updatedAt: new Date().toISOString(),
      };
    });
  });
  return form;
}

function buildReminderSummary(trades) {
  return trades
    .filter((trade) => trade.reminderLevel)
    .map((trade) => ({
      id: trade.id,
      ticker: trade.ticker,
      optionType: trade.optionType,
      strike: trade.strike,
      expirationDate: trade.expirationDate,
      daysToExpiration: trade.daysToExpiration,
      reminderLevel: trade.reminderLevel,
      status: trade.status,
    }))
    .sort((a, b) => a.daysToExpiration - b.daysToExpiration);
}

function buildStatsSummary(trades) {
  const closedTrades = trades.filter((trade) => trade.status === "CLOSED");
  const openTrades = trades.filter((trade) => trade.status === "OPEN");
  const realizedPnl = sumValues(closedTrades.map((trade) => trade.profitLoss));
  const unrealizedEstimate = sumValues(openTrades.map((trade) => trade.profitLoss));
  const wins = closedTrades.filter((trade) => trade.profitLoss > 0);
  const losses = closedTrades.filter((trade) => trade.profitLoss < 0);

  return {
    totalTrades: trades.length,
    openTrades: openTrades.length,
    closedTrades: closedTrades.length,
    needsReviewCount: closedTrades.filter((trade) => trade.needsReview).length,
    expiredOpenCount: openTrades.filter((trade) => trade.isExpiredOpen).length,
    realizedPnl,
    unrealizedEstimate,
    winRate: closedTrades.length ? wins.length / closedTrades.length : null,
    avgWin: wins.length ? sumValues(wins.map((trade) => trade.profitLoss)) / wins.length : null,
    avgLoss: losses.length ? sumValues(losses.map((trade) => trade.profitLoss)) / losses.length : null,
    byStrategy: summarizeByStrategy(trades),
    byTicker: summarizeByTicker(closedTrades).slice(0, 6),
    monthly: summarizeByMonth(closedTrades).slice(0, 6),
  };
}

function buildWorkflowSummary(trades) {
  return {
    expiredOpenTrades: trades.filter((trade) => trade.isExpiredOpen).sort((a, b) => a.expirationDate.localeCompare(b.expirationDate)),
    pendingReviewTrades: trades.filter((trade) => trade.needsReview).sort((a, b) => (b.closeDate || "").localeCompare(a.closeDate || "")),
  };
}

function summarizeByStrategy(trades) {
  const groups = {};
  for (const trade of trades) {
    const key = trade.strategyBucket;
    groups[key] ||= { strategyBucket: key, count: 0, realizedPnl: 0 };
    groups[key].count += 1;
    if (trade.status === "CLOSED") groups[key].realizedPnl += trade.profitLoss || 0;
  }
  return Object.values(groups);
}

function summarizeByTicker(trades) {
  const groups = {};
  for (const trade of trades) {
    groups[trade.ticker] ||= { ticker: trade.ticker, count: 0, realizedPnl: 0 };
    groups[trade.ticker].count += 1;
    groups[trade.ticker].realizedPnl += trade.profitLoss || 0;
  }
  return Object.values(groups).sort((a, b) => b.realizedPnl - a.realizedPnl);
}

function summarizeByMonth(trades) {
  const groups = {};
  for (const trade of trades) {
    const key = (trade.closeDate || trade.openDate || "未知").slice(0, 7);
    groups[key] ||= { month: key, count: 0, realizedPnl: 0 };
    groups[key].count += 1;
    groups[key].realizedPnl += trade.profitLoss || 0;
  }
  return Object.values(groups).sort((a, b) => b.month.localeCompare(a.month));
}

function buildImportKey(trade) {
  if (trade.importSource?.sheet && trade.importSource?.rowNumber) {
    return `${trade.importSource.fileName}::${trade.importSource.sheet}::${trade.importSource.rowNumber}`;
  }
  return [trade.ticker, trade.positionSide, trade.optionType, trade.strike, trade.expirationDate, trade.openDate, trade.quantity].join("::");
}

async function importTradesFromWorkbook(file) {
  const zip = await JSZip.loadAsync(file);
  const sharedStrings = await readSharedStrings(zip);
  const workbookXml = parseXml(await zip.file("xl/workbook.xml").async("string"));
  const relationshipsXml = parseXml(await zip.file("xl/_rels/workbook.xml.rels").async("string"));
  const relationshipMap = {};
  for (const relation of listChildren(relationshipsXml, "Relationship")) {
    relationshipMap[relation.attributes.Id] = relation.attributes.Target;
  }

  const sheetsNode = findChild(workbookXml, "sheets");
  const sheets = [];
  for (const sheetNode of listChildren(sheetsNode, "sheet")) {
    const name = sheetNode.attributes.name;
    const relId = sheetNode.attributes.id;
    const target = relationshipMap[relId];
    if (!name || !target) continue;
    const sheetXml = parseXml(await zip.file(`xl/${target}`).async("string"));
    sheets.push({ name, rows: readSheetRows(sheetXml, sharedStrings) });
  }

  const configs = [
    { name: "收租表", strategyBucket: "INCOME" },
    { name: "做多表", strategyBucket: "LONG" },
  ];
  const importedTrades = [];
  let attachedReviewCount = 0;

  for (const config of configs) {
    const sheet = sheets.find((item) => item.name === config.name);
    if (!sheet) continue;
    let lastTrade = null;
    for (const row of sheet.rows.slice(1)) {
      const trade = mapWorkbookRowToTrade(row, config, file.name);
      if (trade) {
        importedTrades.push(trade);
        lastTrade = trade;
        continue;
      }
      const standaloneReview = cleanCell(row.cells.S);
      const hasOnlyReview = standaloneReview && !hasTradeCoreFields(row.cells);
      if (hasOnlyReview && lastTrade) {
        const reviewLines = lastTrade.review ? lastTrade.review.split("\n").map((line) => line.trim()).filter(Boolean) : [];
        if (!reviewLines.includes(standaloneReview)) {
          lastTrade.review = reviewLines.length ? `${reviewLines.join("\n")}\n${standaloneReview}` : standaloneReview;
          attachedReviewCount += 1;
        }
      }
    }
  }

  return { trades: importedTrades, attachedReviewCount };
}

async function readSharedStrings(zip) {
  const file = zip.file("xl/sharedStrings.xml");
  if (!file) return [];
  const root = parseXml(await file.async("string"));
  return listChildren(root, "si").map((item) => findDescendants(item, "t").map((node) => node.text || "").join(""));
}

function mapWorkbookRowToTrade(row, config, fileName) {
  const type = cleanCell(row.cells.A).toUpperCase();
  if (type !== "BUY" && type !== "SELL") return null;
  if (!hasTradeCoreFields(row.cells)) return null;

  const closeDate = excelDateToIso(row.cells.G);
  const isClosed = Boolean(closeDate);

  return {
    id: crypto.randomUUID(),
    strategyBucket: config.strategyBucket,
    positionSide: type,
    ticker: cleanCell(row.cells.B).toUpperCase(),
    optionType: cleanCell(row.cells.C).toUpperCase(),
    eventTag: "",
    strike: numberCell(row.cells.D),
    expirationDate: excelDateToIso(row.cells.E),
    openDate: excelDateToIso(row.cells.F),
    quantity: numberCell(row.cells.H),
    openPremium: numberCell(row.cells.I),
    openFee: numberCell(row.cells.K) || 0,
    collateral: numberCell(row.cells.M),
    thesis: "",
    plan: "",
    notes: `导入自 ${config.name} 第 ${row.rowNumber} 行`,
    status: isClosed ? "CLOSED" : "OPEN",
    closeDate: closeDate || "",
    closePremium: isClosed ? numberCell(row.cells.J) || 0 : null,
    closeFee: isClosed ? numberCell(row.cells.L) || 0 : null,
    exitReason: "",
    review: cleanCell(row.cells.S),
    reviewScore: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    importedMetrics: {
      profitLoss: numberCell(row.cells.N),
      holdingDays: normalizeImportedHoldingDays(row.cells.O),
      roc: numberCell(row.cells.Q),
      annualizedRoc: numberCell(row.cells.R),
    },
    importSource: {
      fileName,
      sheet: config.name,
      rowNumber: row.rowNumber,
    },
  };
}

function normalizeImportedHoldingDays(value) {
  const number = numberCell(value);
  return number != null && number > 0 ? number : null;
}

function hasTradeCoreFields(cells) {
  return Boolean(
    cleanCell(cells.B) &&
    cleanCell(cells.C) &&
    numberCell(cells.D) != null &&
    excelDateToIso(cells.E) &&
    excelDateToIso(cells.F) &&
    numberCell(cells.H) != null &&
    numberCell(cells.I) != null
  );
}

function readSheetRows(sheetRoot, sharedStrings) {
  const sheetData = findDescendant(sheetRoot, "sheetData");
  const rows = [];
  for (const rowNode of listChildren(sheetData, "row")) {
    const rowNumber = Number(rowNode.attributes.r || 0);
    const cells = {};
    for (const cellNode of listChildren(rowNode, "c")) {
      const ref = cellNode.attributes.r || "";
      const column = ref.replace(/[0-9]/g, "");
      cells[column] = readCellValue(cellNode, sharedStrings);
    }
    rows.push({ rowNumber, cells });
  }
  return rows;
}

function readCellValue(cellNode, sharedStrings) {
  const type = cellNode.attributes.t || "";
  if (type === "inlineStr") {
    return findDescendants(cellNode, "t").map((node) => node.text || "").join("");
  }
  const valueNode = findChild(cellNode, "v");
  if (!valueNode) return "";
  const value = valueNode.text || "";
  return type === "s" ? sharedStrings[Number(value)] || "" : value;
}

function parseXml(xmlString) {
  const withoutDeclaration = String(xmlString).replace(/<\?xml[^>]*\?>/g, "").trim();
  const root = { name: "root", children: [] };
  const stack = [root];
  const tokenPattern = /<!--[\s\S]*?-->|<[^>]+>|[^<]+/g;
  let match;

  while ((match = tokenPattern.exec(withoutDeclaration))) {
    const token = match[0];
    if (token.startsWith("<!--")) continue;
    if (token.startsWith("</")) {
      stack.pop();
      continue;
    }
    if (token.startsWith("<")) {
      const selfClosing = token.endsWith("/>");
      const inner = token.slice(1, token.length - (selfClosing ? 2 : 1)).trim();
      const spaceIndex = inner.search(/\s/);
      const rawName = spaceIndex === -1 ? inner : inner.slice(0, spaceIndex);
      const rawAttributes = spaceIndex === -1 ? "" : inner.slice(spaceIndex + 1);
      const node = {
        name: stripNamespace(rawName),
        attributes: parseXmlAttributes(rawAttributes),
        children: [],
        text: "",
      };
      stack[stack.length - 1].children.push(node);
      if (!selfClosing) stack.push(node);
      continue;
    }
    const text = decodeXmlEntities(token);
    if (text.trim()) stack[stack.length - 1].text += text;
  }

  return root.children[0] || null;
}

function parseXmlAttributes(input) {
  const attributes = {};
  const pattern = /([^\s=]+)\s*=\s*"([^"]*)"/g;
  let match;
  while ((match = pattern.exec(input))) {
    attributes[stripNamespace(match[1])] = decodeXmlEntities(match[2]);
  }
  return attributes;
}

function stripNamespace(name) {
  return String(name).includes(":") ? String(name).split(":").pop() : String(name);
}

function decodeXmlEntities(value) {
  return String(value)
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", "\"")
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function findChild(node, name) {
  return node?.children.find((child) => child.name === name) || null;
}

function listChildren(node, name) {
  return node ? node.children.filter((child) => child.name === name) : [];
}

function findDescendant(node, name) {
  if (!node) return null;
  for (const child of node.children) {
    if (child.name === name) return child;
    const nested = findDescendant(child, name);
    if (nested) return nested;
  }
  return null;
}

function findDescendants(node, name, results = []) {
  if (!node) return results;
  for (const child of node.children) {
    if (child.name === name) results.push(child);
    findDescendants(child, name, results);
  }
  return results;
}

function renderDetailBox([label, value]) {
  return `<div class="detail-box"><span>${label}</span><strong>${value}</strong></div>`;
}

function renderNote(title, content) {
  return `<div class="note-box"><strong>${title}</strong><div>${escapeHtml(content)}</div></div>`;
}

function renderMiniTable(container, rows, formatter) {
  if (!rows?.length) {
    container.className = "mini-table empty-state";
    container.textContent = "暂无数据";
    return;
  }
  container.className = "mini-table";
  container.innerHTML = rows.map((row) => {
    const [title, count, value] = formatter(row);
    return `<div class="mini-row"><strong>${title}</strong><span>${count}</span><strong>${value}</strong></div>`;
  }).join("");
}

function getReminderLevel(daysToExpiration, status) {
  if (status !== "OPEN") return "";
  if (daysToExpiration === 14) return "D-14";
  if (daysToExpiration === 7) return "D-7";
  if (daysToExpiration === 0) return "TODAY";
  return "";
}

function formatReminderLabel(level) {
  if (level === "D-14") return "到期前 14 天";
  if (level === "D-7") return "到期前 7 天";
  return "到期日";
}

function formatDate(dateString) {
  if (!dateString) return "-";
  return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(`${dateString}T00:00:00`));
}

function formatCurrency(value) {
  if (value == null || Number.isNaN(Number(value))) return "-";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(Number(value));
}

function formatPercent(value) {
  if (value == null || Number.isNaN(Number(value))) return "-";
  return `${(Number(value) * 100).toFixed(2)}%`;
}

function formatNumber(value) {
  return Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function normalizeNumber(value) {
  if (value == null || value === "") return null;
  return Number(value);
}

function cleanCell(value) {
  return String(value || "").trim();
}

function numberCell(value) {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function excelDateToIso(value) {
  if (value == null || value === "") return "";
  const trimmed = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const serial = Number(trimmed);
  if (!Number.isFinite(serial)) return "";
  const utcDays = Math.floor(serial - 25569);
  return new Date(utcDays * 86400 * 1000).toISOString().slice(0, 10);
}

function sumValues(values) {
  return values.reduce((total, value) => total + (Number(value) || 0), 0);
}

function dateDiffInDays(fromDate, toDate) {
  const start = new Date(`${fromDate}T00:00:00Z`);
  const end = new Date(`${toDate}T00:00:00Z`);
  return Math.round((end - start) / (1000 * 60 * 60 * 24));
}

function todayInputValue() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
