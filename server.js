const http = require("http");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { randomUUID } = require("crypto");
const { DatabaseSync } = require("node:sqlite");

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = path.join(__dirname, "data");
const LEGACY_DATA_FILE = path.join(DATA_DIR, "trades.json");
const DB_DIR = process.env.DATA_DIR || DATA_DIR;
const DB_FILE = process.env.DB_FILE || path.join(DB_DIR, "app.db");
let mutationQueue = Promise.resolve();
let database;

initializeDatabase();

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
      return;
    }

    serveStatic(req, res, url);
  } catch (error) {
    sendJson(res, 500, { error: "Server error", detail: error.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Options review tool running at http://${HOST}:${PORT}`);
});

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/trades") {
    const trades = readTrades();
    const enriched = trades
      .map((trade) => enrichTrade(trade))
      .sort((a, b) => {
        const dateA = a.openDate || "";
        const dateB = b.openDate || "";
        return dateB.localeCompare(dateA);
      });

    sendJson(res, 200, {
      trades: enriched,
      reminders: buildReminderSummary(enriched),
      stats: buildStatsSummary(enriched),
      workflows: buildWorkflowSummary(enriched),
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/trades") {
    const payload = await readJsonBody(req);
    validateOpenTradePayload(payload);

    const trade = await mutateTrades((trades) => {
      const nextTrade = {
        id: randomUUID(),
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
      };
      trades.push(nextTrade);
      return nextTrade;
    });

    sendJson(res, 201, { trade: enrichTrade(trade) });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/import/excel") {
    const payload = await readJsonBody(req);
    const filePath = String(payload.filePath || "").trim();
    const mode = payload.mode === "replace" ? "replace" : "append";

    if (!filePath) {
      sendJson(res, 400, { error: "Missing filePath" });
      return;
    }

    const importPayload = importTradesFromWorkbook(filePath);
    const importedTrades = importPayload.trades;
    const result = await mutateTrades((trades) => {
      const nextTrades = mode === "replace" ? [] : trades.slice();
      const existingKeys = new Set(nextTrades.map(buildImportKey));
      let importedCount = 0;
      let skippedCount = 0;

      for (const trade of importedTrades) {
        const importKey = buildImportKey(trade);
        if (existingKeys.has(importKey)) {
          skippedCount += 1;
          continue;
        }
        nextTrades.push(trade);
        existingKeys.add(importKey);
        importedCount += 1;
      }

      trades.splice(0, trades.length, ...nextTrades);
      return {
        importedCount,
        skippedCount,
        totalCount: trades.length,
      };
    });

    sendJson(res, 200, {
      ...result,
      source: filePath,
      attachedReviewCount: importPayload.attachedReviewCount,
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/trades/batch-close") {
    const payload = await readJsonBody(req);
    const updates = Array.isArray(payload.updates) ? payload.updates : [];

    if (!updates.length) {
      sendJson(res, 400, { error: "Missing updates" });
      return;
    }

    const result = await mutateTrades((trades) => {
      let updatedCount = 0;

      for (const update of updates) {
        validateClosePayload(update);
        const index = trades.findIndex((item) => item.id === update.id);
        if (index === -1) {
          continue;
        }

        const nextTrade = { ...trades[index] };
        nextTrade.closeDate = update.closeDate;
        nextTrade.closePremium = Number(update.closePremium);
        nextTrade.closeFee = Number(update.closeFee || 0);
        nextTrade.exitReason = (update.exitReason || "").trim();
        nextTrade.status = "CLOSED";
        nextTrade.updatedAt = new Date().toISOString();
        trades[index] = nextTrade;
        updatedCount += 1;
      }

      return { updatedCount };
    });

    sendJson(res, 200, result);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/trades/batch-review") {
    const payload = await readJsonBody(req);
    const updates = Array.isArray(payload.updates) ? payload.updates : [];

    if (!updates.length) {
      sendJson(res, 400, { error: "Missing updates" });
      return;
    }

    const result = await mutateTrades((trades) => {
      let updatedCount = 0;

      for (const update of updates) {
        const index = trades.findIndex((item) => item.id === update.id);
        if (index === -1) {
          continue;
        }

        const nextTrade = { ...trades[index] };
        nextTrade.review = (update.review || "").trim();
        nextTrade.reviewScore = update.reviewScore === "" || update.reviewScore == null
          ? null
          : Number(update.reviewScore);
        nextTrade.updatedAt = new Date().toISOString();
        trades[index] = nextTrade;
        updatedCount += 1;
      }

      return { updatedCount };
    });

    sendJson(res, 200, result);
    return;
  }

  if (req.method === "PUT" && url.pathname.startsWith("/api/trades/")) {
    const parts = url.pathname.split("/");
    const tradeId = parts[3];
    const action = parts[4] || "update";
    const payload = await readJsonBody(req);
    const trade = await mutateTrades((trades) => {
      const index = trades.findIndex((item) => item.id === tradeId);

      if (index === -1) {
        const error = new Error("Trade not found");
        error.statusCode = 404;
        throw error;
      }

      const currentTrade = trades[index];
      const nextTrade = { ...currentTrade };

      if (action === "close") {
        validateClosePayload(payload);
        nextTrade.closeDate = payload.closeDate;
        nextTrade.closePremium = Number(payload.closePremium);
        nextTrade.closeFee = Number(payload.closeFee || 0);
        nextTrade.exitReason = (payload.exitReason || "").trim();
        nextTrade.status = "CLOSED";
        nextTrade.updatedAt = new Date().toISOString();
      } else if (action === "review") {
        nextTrade.review = (payload.review || "").trim();
        nextTrade.reviewScore = payload.reviewScore === "" || payload.reviewScore == null
          ? null
          : Number(payload.reviewScore);
        nextTrade.updatedAt = new Date().toISOString();
      } else {
        const error = new Error("Unsupported trade action");
        error.statusCode = 400;
        throw error;
      }

      trades[index] = nextTrade;
      return nextTrade;
    });

    sendJson(res, 200, { trade: enrichTrade(trade) });
    return;
  }

  sendJson(res, 404, { error: "Not found" });
}

function serveStatic(req, res, url) {
  let filePath = url.pathname === "/" ? "/index.html" : url.pathname;
  filePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, "");
  const absolutePath = path.join(PUBLIC_DIR, filePath);

  if (!absolutePath.startsWith(PUBLIC_DIR)) {
    sendText(res, 403, "Forbidden");
    return;
  }

  fs.readFile(absolutePath, (error, content) => {
    if (error) {
      if (error.code === "ENOENT") {
        sendText(res, 404, "Not found");
        return;
      }

      sendText(res, 500, "Failed to read file");
      return;
    }

    res.writeHead(200, { "Content-Type": getContentType(absolutePath) });
    res.end(content);
  });
}

function initializeDatabase() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  if (!fs.existsSync(DB_DIR)) {
    fs.mkdirSync(DB_DIR, { recursive: true });
  }

  database = new DatabaseSync(DB_FILE);
  database.exec(`
    CREATE TABLE IF NOT EXISTS trades (
      id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  migrateLegacyJsonIfNeeded();
}

function migrateLegacyJsonIfNeeded() {
  const countRow = database.prepare("SELECT COUNT(*) AS count FROM trades").get();
  if (countRow.count > 0) {
    return;
  }

  if (!fs.existsSync(LEGACY_DATA_FILE)) {
    return;
  }

  const raw = fs.readFileSync(LEGACY_DATA_FILE, "utf8").trim();
  if (!raw) {
    return;
  }

  const legacyTrades = JSON.parse(raw);
  if (!Array.isArray(legacyTrades) || !legacyTrades.length) {
    return;
  }

  writeTrades(legacyTrades);
}

function readTrades() {
  const rows = database.prepare("SELECT payload FROM trades ORDER BY updated_at ASC, id ASC").all();
  return rows.map((row) => JSON.parse(row.payload));
}

function writeTrades(trades) {
  const statement = database.prepare(`
    INSERT INTO trades (id, payload, updated_at)
    VALUES (?, ?, ?)
  `);

  database.exec("BEGIN");
  try {
    database.exec("DELETE FROM trades");

    for (const trade of trades) {
      statement.run(
        trade.id,
        JSON.stringify(trade),
        trade.updatedAt || trade.createdAt || new Date().toISOString(),
      );
    }

    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function mutateTrades(mutator) {
  mutationQueue = mutationQueue.then(() => {
    const trades = readTrades();
    const result = mutator(trades);
    writeTrades(trades);
    return result;
  });

  return mutationQueue;
}

function buildImportKey(trade) {
  if (trade.importSource?.sheet && trade.importSource?.rowNumber) {
    return `${trade.importSource.filePath}::${trade.importSource.sheet}::${trade.importSource.rowNumber}`;
  }

  return [
    trade.ticker,
    trade.positionSide,
    trade.optionType,
    trade.strike,
    trade.expirationDate,
    trade.openDate,
    trade.quantity,
  ].join("::");
}

function enrichTrade(trade) {
  const openAmount = trade.openPremium * trade.quantity * 100;
  const closeAmount = trade.closePremium == null ? null : trade.closePremium * trade.quantity * 100;
  const fees = Number(trade.openFee || 0) + Number(trade.closeFee || 0);
  const capitalBase = trade.collateral || Math.abs(trade.strike * trade.quantity * 100);
  let profitLoss = null;

  if (trade.positionSide === "SELL") {
    if (trade.status === "CLOSED" && closeAmount != null) {
      profitLoss = openAmount - closeAmount - fees;
    } else {
      profitLoss = openAmount - Number(trade.openFee || 0);
    }
  } else if (trade.positionSide === "BUY") {
    if (trade.status === "CLOSED" && closeAmount != null) {
      profitLoss = closeAmount - openAmount - fees;
    } else {
      profitLoss = -openAmount - Number(trade.openFee || 0);
    }
  }

  const holdingDays = trade.closeDate
    ? dateDiffInDays(trade.openDate, trade.closeDate)
    : dateDiffInDays(trade.openDate, todayString());
  let roc = capitalBase ? profitLoss / capitalBase : null;
  let annualizedRoc = roc != null && holdingDays > 0 ? (roc / holdingDays) * 365 : null;
  let effectiveProfitLoss = profitLoss;
  let effectiveHoldingDays = holdingDays;

  if (trade.status === "CLOSED" && trade.importedMetrics) {
    if (isFiniteNumber(trade.importedMetrics.profitLoss)) {
      effectiveProfitLoss = trade.importedMetrics.profitLoss;
    }
    if (isFiniteNumber(trade.importedMetrics.holdingDays)) {
      effectiveHoldingDays = trade.importedMetrics.holdingDays;
    }
    if (isFiniteNumber(trade.importedMetrics.roc)) {
      roc = trade.importedMetrics.roc;
    } else {
      roc = capitalBase ? effectiveProfitLoss / capitalBase : null;
    }
    if (isFiniteNumber(trade.importedMetrics.annualizedRoc)) {
      annualizedRoc = trade.importedMetrics.annualizedRoc;
    } else {
      annualizedRoc = roc != null && effectiveHoldingDays > 0 ? (roc / effectiveHoldingDays) * 365 : null;
    }
  }

  const daysToExpiration = dateDiffInDays(todayString(), trade.expirationDate);

  return {
    ...trade,
    openAmount,
    closeAmount,
    totalFees: fees,
    profitLoss: effectiveProfitLoss,
    capitalBase,
    holdingDays: effectiveHoldingDays,
    roc,
    annualizedRoc,
    daysToExpiration,
    reminderLevel: getReminderLevel(daysToExpiration, trade.status),
    needsReview: trade.status === "CLOSED" && !trade.review,
    isExpiredOpen: trade.status === "OPEN" && daysToExpiration < 0,
  };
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

function getReminderLevel(daysToExpiration, status) {
  if (status !== "OPEN") {
    return "";
  }

  if (daysToExpiration === 14) {
    return "D-14";
  }

  if (daysToExpiration === 7) {
    return "D-7";
  }

  if (daysToExpiration === 0) {
    return "TODAY";
  }

  return "";
}

function importTradesFromWorkbook(filePath) {
  const workbook = readWorkbook(filePath);
  const sheetConfigs = [
    { name: "收租表", strategyBucket: "INCOME" },
    { name: "做多表", strategyBucket: "LONG" },
  ];
  const importedTrades = [];
  let attachedReviewCount = 0;

  for (const config of sheetConfigs) {
    const sheet = workbook.sheets.find((item) => item.name === config.name);
    if (!sheet) {
      continue;
    }

    let lastImportedTrade = null;
    for (const row of sheet.rows.slice(1)) {
      const trade = mapWorkbookRowToTrade(row, config, filePath);
      if (trade) {
        importedTrades.push(trade);
        lastImportedTrade = trade;
        continue;
      }

      const standaloneReview = cleanCell(row.cells.S);
      const hasOnlyReview = standaloneReview && !hasTradeCoreFields(row.cells);
      if (hasOnlyReview && lastImportedTrade) {
        const reviewLines = lastImportedTrade.review
          ? lastImportedTrade.review.split("\n").map((line) => line.trim()).filter(Boolean)
          : [];
        if (!reviewLines.includes(standaloneReview)) {
          lastImportedTrade.review = reviewLines.length
            ? `${reviewLines.join("\n")}\n${standaloneReview}`
            : standaloneReview;
          attachedReviewCount += 1;
        }
      }
    }
  }

  return { trades: importedTrades, attachedReviewCount };
}

function mapWorkbookRowToTrade(row, config, filePath) {
  const type = cleanCell(row.cells.A);
  const ticker = cleanCell(row.cells.B).toUpperCase();
  const optionType = cleanCell(row.cells.C).toUpperCase();
  const strike = numberCell(row.cells.D);
  const expirationDate = excelDateToIso(row.cells.E);
  const openDate = excelDateToIso(row.cells.F);
  const closeDate = excelDateToIso(row.cells.G);
  const quantity = numberCell(row.cells.H);
  const openPremium = numberCell(row.cells.I);
  const closePremium = numberCell(row.cells.J);
  const openFee = numberCell(row.cells.K) || 0;
  const closeFee = numberCell(row.cells.L);
  const collateral = numberCell(row.cells.M);
  const review = cleanCell(row.cells.S);
  const importedProfitLoss = numberCell(row.cells.N);
  const importedHoldingDays = numberCell(row.cells.O);
  const importedRoc = numberCell(row.cells.Q);
  const importedAnnualizedRoc = numberCell(row.cells.R);

  const hasCoreFields = hasTradeCoreFields(row.cells);
  if (!hasCoreFields) {
    return null;
  }

  const normalizedType = type.toUpperCase();
  if (normalizedType !== "BUY" && normalizedType !== "SELL") {
    return null;
  }

  const isClosed = Boolean(closeDate);

  return {
    id: randomUUID(),
    strategyBucket: config.strategyBucket,
    positionSide: normalizedType,
    ticker,
    optionType,
    eventTag: "",
    strike,
    expirationDate,
    openDate,
    quantity,
    openPremium,
    openFee,
    collateral,
    thesis: "",
    plan: "",
    notes: `导入自 ${config.name} 第 ${row.rowNumber} 行`,
    status: isClosed ? "CLOSED" : "OPEN",
    closeDate: closeDate || "",
    closePremium: isClosed ? closePremium || 0 : null,
    closeFee: isClosed ? closeFee || 0 : null,
    exitReason: "",
    review,
    reviewScore: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    importedMetrics: {
      profitLoss: importedProfitLoss,
      holdingDays: importedHoldingDays,
      roc: importedRoc,
      annualizedRoc: importedAnnualizedRoc,
    },
    importSource: {
      filePath,
      sheet: config.name,
      rowNumber: row.rowNumber,
    },
  };
}

function readWorkbook(filePath) {
  const zipData = fs.readFileSync(filePath);
  const entries = unzipEntries(zipData);
  const sharedStrings = readSharedStrings(entries["xl/sharedStrings.xml"]);
  const workbookXml = parseXml(entries["xl/workbook.xml"]);
  const relationshipsXml = parseXml(entries["xl/_rels/workbook.xml.rels"]);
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
    if (!name || !target) {
      continue;
    }
    const sheetXml = parseXml(entries[`xl/${target}`]);
    sheets.push({
      name,
      rows: readSheetRows(sheetXml, sharedStrings),
    });
  }

  return { sheets };
}

function readSharedStrings(xmlString) {
  if (!xmlString) {
    return [];
  }

  const root = parseXml(xmlString);
  const strings = [];

  for (const stringItem of listChildren(root, "si")) {
    const textParts = findDescendants(stringItem, "t").map((node) => node.text || "");
    strings.push(textParts.join(""));
  }

  return strings;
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
  if (!valueNode) {
    return "";
  }

  const value = valueNode.text || "";
  if (type === "s") {
    return sharedStrings[Number(value)] || "";
  }

  return value;
}

function unzipEntries(buffer) {
  const entries = {};
  let offset = 0;

  while (offset + 4 <= buffer.length) {
    const signature = buffer.readUInt32LE(offset);
    if (signature !== 0x04034b50) {
      break;
    }

    const compressionMethod = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const fileNameLength = buffer.readUInt16LE(offset + 26);
    const extraFieldLength = buffer.readUInt16LE(offset + 28);
    const fileName = buffer.slice(offset + 30, offset + 30 + fileNameLength).toString("utf8");
    const dataStart = offset + 30 + fileNameLength + extraFieldLength;
    const dataEnd = dataStart + compressedSize;
    const rawData = buffer.slice(dataStart, dataEnd);

    let content;
    if (compressionMethod === 0) {
      content = rawData;
    } else if (compressionMethod === 8) {
      content = zlib.inflateRawSync(rawData);
    } else {
      throw new Error(`Unsupported zip compression method: ${compressionMethod}`);
    }

    entries[fileName] = content.toString("utf8");
    offset = dataEnd;
  }

  return entries;
}

function parseXml(xmlString) {
  const withoutDeclaration = String(xmlString).replace(/<\?xml[^>]*\?>/g, "").trim();
  const root = { name: "root", children: [] };
  const stack = [root];
  const tokenPattern = /<!--[\s\S]*?-->|<[^>]+>|[^<]+/g;
  let match;

  while ((match = tokenPattern.exec(withoutDeclaration))) {
    const token = match[0];
    if (token.startsWith("<!--")) {
      continue;
    }

    if (token.startsWith("</")) {
      stack.pop();
      continue;
    }

    if (token.startsWith("<")) {
      const selfClosing = token.endsWith("/>");
      const inner = token.slice(1, token.length - (selfClosing ? 2 : 1)).trim();
      if (!inner) {
        continue;
      }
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
      if (!selfClosing) {
        stack.push(node);
      }
      continue;
    }

    const text = decodeXmlEntities(token);
    if (text.trim()) {
      stack[stack.length - 1].text += text;
    }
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
  if (!node) {
    return null;
  }
  return node.children.find((child) => child.name === name) || null;
}

function listChildren(node, name) {
  if (!node) {
    return [];
  }
  return node.children.filter((child) => child.name === name);
}

function findDescendant(node, name) {
  if (!node) {
    return null;
  }
  for (const child of node.children) {
    if (child.name === name) {
      return child;
    }
    const nested = findDescendant(child, name);
    if (nested) {
      return nested;
    }
  }
  return null;
}

function findDescendants(node, name, results = []) {
  if (!node) {
    return results;
  }
  for (const child of node.children) {
    if (child.name === name) {
      results.push(child);
    }
    findDescendants(child, name, results);
  }
  return results;
}

function cleanCell(value) {
  return String(value || "").trim();
}

function hasTradeCoreFields(cells) {
  const ticker = cleanCell(cells.B).toUpperCase();
  const optionType = cleanCell(cells.C).toUpperCase();
  const strike = numberCell(cells.D);
  const expirationDate = excelDateToIso(cells.E);
  const openDate = excelDateToIso(cells.F);
  const quantity = numberCell(cells.H);
  const openPremium = numberCell(cells.I);

  return Boolean(ticker && optionType && strike != null && expirationDate && openDate && quantity != null && openPremium != null);
}

function numberCell(value) {
  if (value == null || value === "") {
    return null;
  }
  const nextValue = Number(value);
  return Number.isFinite(nextValue) ? nextValue : null;
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function excelDateToIso(value) {
  if (value == null || value === "") {
    return "";
  }

  const trimmed = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }

  const serial = Number(trimmed);
  if (!Number.isFinite(serial)) {
    return "";
  }

  const utcDays = Math.floor(serial - 25569);
  const utcValue = utcDays * 86400;
  const date = new Date(utcValue * 1000);
  return date.toISOString().slice(0, 10);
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
    avgWin: wins.length ? realizedPnlOf(wins) / wins.length : null,
    avgLoss: losses.length ? realizedPnlOf(losses) / losses.length : null,
    byStrategy: summarizeByStrategy(trades),
    byTicker: summarizeByTicker(closedTrades).slice(0, 6),
    monthly: summarizeByMonth(closedTrades).slice(0, 6),
  };
}

function buildWorkflowSummary(trades) {
  return {
    expiredOpenTrades: trades
      .filter((trade) => trade.isExpiredOpen)
      .sort((a, b) => a.expirationDate.localeCompare(b.expirationDate)),
    pendingReviewTrades: trades
      .filter((trade) => trade.needsReview)
      .sort((a, b) => (b.closeDate || "").localeCompare(a.closeDate || "")),
  };
}

function summarizeByStrategy(trades) {
  const groups = {};
  for (const trade of trades) {
    const key = trade.strategyBucket;
    if (!groups[key]) {
      groups[key] = { strategyBucket: key, count: 0, realizedPnl: 0 };
    }
    groups[key].count += 1;
    if (trade.status === "CLOSED") {
      groups[key].realizedPnl += trade.profitLoss || 0;
    }
  }
  return Object.values(groups);
}

function summarizeByTicker(trades) {
  const groups = {};
  for (const trade of trades) {
    if (!groups[trade.ticker]) {
      groups[trade.ticker] = { ticker: trade.ticker, count: 0, realizedPnl: 0 };
    }
    groups[trade.ticker].count += 1;
    groups[trade.ticker].realizedPnl += trade.profitLoss || 0;
  }
  return Object.values(groups).sort((a, b) => b.realizedPnl - a.realizedPnl);
}

function summarizeByMonth(trades) {
  const groups = {};
  for (const trade of trades) {
    const basis = trade.closeDate || trade.openDate;
    const key = basis ? basis.slice(0, 7) : "未知";
    if (!groups[key]) {
      groups[key] = { month: key, count: 0, realizedPnl: 0 };
    }
    groups[key].count += 1;
    groups[key].realizedPnl += trade.profitLoss || 0;
  }
  return Object.values(groups).sort((a, b) => b.month.localeCompare(a.month));
}

function realizedPnlOf(trades) {
  return sumValues(trades.map((trade) => trade.profitLoss));
}

function sumValues(values) {
  return values.reduce((total, value) => total + (Number(value) || 0), 0);
}

function validateOpenTradePayload(payload) {
  const required = [
    "strategyBucket",
    "positionSide",
    "ticker",
    "optionType",
    "strike",
    "expirationDate",
    "openDate",
    "quantity",
    "openPremium",
  ];

  for (const key of required) {
    if (payload[key] == null || payload[key] === "") {
      throw new Error(`Missing field: ${key}`);
    }
  }
}

function validateClosePayload(payload) {
  const required = ["closeDate", "closePremium"];

  for (const key of required) {
    if (payload[key] == null || payload[key] === "") {
      throw new Error(`Missing field: ${key}`);
    }
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";

    req.on("data", (chunk) => {
      body += chunk;
    });

    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(new Error("Invalid JSON body"));
      }
    });

    req.on("error", reject);
  });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function sendText(res, statusCode, message) {
  res.writeHead(statusCode, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(message);
}

function getContentType(filePath) {
  if (filePath.endsWith(".css")) {
    return "text/css; charset=utf-8";
  }

  if (filePath.endsWith(".js")) {
    return "application/javascript; charset=utf-8";
  }

  if (filePath.endsWith(".json")) {
    return "application/json; charset=utf-8";
  }

  return "text/html; charset=utf-8";
}

function normalizeNumber(value) {
  if (value == null || value === "") {
    return null;
  }

  return Number(value);
}

function todayString() {
  return new Date().toISOString().slice(0, 10);
}

function dateDiffInDays(fromDate, toDate) {
  const start = new Date(`${fromDate}T00:00:00Z`);
  const end = new Date(`${toDate}T00:00:00Z`);
  const diffMs = end - start;
  return Math.round(diffMs / (1000 * 60 * 60 * 24));
}
