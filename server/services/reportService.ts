import Decimal from 'decimal.js';
import { writeSheetsToXlsxBuffer } from './excelService.ts';
import { getDb, todayDate } from '../db.ts';
import { d, qty, roundMoney, roundQty } from '../../src/shared/decimalMath.ts';
import { getOpenCashSessionsSummary, normalizeCounterCode } from './financeService.ts';

function addDays(baseIsoDate: string, days: number): string {
  const dt = new Date(`${baseIsoDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export async function getDashboardStats(counterCode?: string | null) {
  const db = await getDb();
  const today = todayDate();
  const settings = await db.queryOne<{ expiry_warning_days: number }>(
    'SELECT expiry_warning_days FROM pharmacy_settings WHERE id = 1'
  );
  const warnDays = Number(settings?.expiry_warning_days ?? 90);
  const warnDate = addDays(today, warnDays);

  const [
    todaySalesRows,
    todayReturnRows,
    todayExpRows,
    customerRows,
    supplierRows,
    allBatches,
    activeMeds,
    openCashSessions,
  ] = await Promise.all([
    db.query<{ net_total: string; total_cogs: string }>(
      "SELECT net_total, total_cogs FROM sales WHERE sale_date = $1 AND status = 'COMPLETED'",
      [today]
    ),
    db.query<{ total_refund_value: string; total_cogs_reversed: string }>(
      'SELECT total_refund_value, total_cogs_reversed FROM sales_returns WHERE return_date = $1',
      [today]
    ),
    db.query<{ amount: string }>("SELECT amount FROM expenses WHERE expense_date = $1 AND status = 'POSTED'", [today]),
    db.query<{ current_balance: string }>('SELECT current_balance FROM customers WHERE is_active = TRUE'),
    db.query<{ current_balance: string }>('SELECT current_balance FROM suppliers WHERE is_active = TRUE'),
    db.query<{
      id: string;
      medicine_id: string;
      batch_number: string;
      expiry_date: string;
      current_qty_base: string;
      base_unit_name: string;
      status: string;
      brand_name: string;
      strength: string;
    }>(
      `SELECT b.id, b.medicine_id, b.batch_number, b.expiry_date, b.current_qty_base, b.base_unit_name, b.status,
              m.brand_name, m.strength
       FROM batches b
       JOIN medicines m ON m.id = b.medicine_id
       ORDER BY b.expiry_date ASC`
    ),
    db.query<{
      id: string;
      brand_name: string;
      strength: string;
      base_unit_name: string;
      min_stock_level: string;
    }>('SELECT id, brand_name, strength, base_unit_name, min_stock_level FROM medicines WHERE is_active = TRUE'),
    getOpenCashSessionsSummary(db),
  ]);

  let todayNetSales = new Decimal(0);
  let todayTotalCogs = new Decimal(0);
  for (const r of todaySalesRows) {
    todayNetSales = todayNetSales.add(d(r.net_total));
    todayTotalCogs = todayTotalCogs.add(d(r.total_cogs));
  }

  let todayRefundTotal = new Decimal(0);
  let todayCogsReversed = new Decimal(0);
  for (const r of todayReturnRows) {
    todayRefundTotal = todayRefundTotal.add(d(r.total_refund_value));
    todayCogsReversed = todayCogsReversed.add(d(r.total_cogs_reversed));
  }

  let todayExpenses = new Decimal(0);
  for (const r of todayExpRows) {
    todayExpenses = todayExpenses.add(d(r.amount));
  }

  let customerDueTotal = new Decimal(0);
  for (const r of customerRows) {
    customerDueTotal = customerDueTotal.add(d(r.current_balance));
  }

  let supplierDueTotal = new Decimal(0);
  for (const r of supplierRows) {
    supplierDueTotal = supplierDueTotal.add(d(r.current_balance));
  }

  const nearExpiryBatches: typeof allBatches = [];
  const expiredBatches: typeof allBatches = [];
  const sellableByMed = new Map<string, Decimal>();

  for (const b of allBatches) {
    const q = qty(b.current_qty_base);
    if (q.lte(0)) continue;
    if (b.status === 'ACTIVE' && b.expiry_date > today) {
      sellableByMed.set(b.medicine_id, (sellableByMed.get(b.medicine_id) || new Decimal(0)).add(q));
      if (b.expiry_date <= warnDate && nearExpiryBatches.length < 10) {
        nearExpiryBatches.push(b);
      }
    }
    if ((b.expiry_date <= today || b.status === 'EXPIRED') && expiredBatches.length < 10) {
      expiredBatches.push(b);
    }
  }

  const lowStockMeds = activeMeds
    .map((m) => {
      const minLvl = qty(m.min_stock_level);
      const stock = roundQty(sellableByMed.get(m.id) || new Decimal(0));
      return { ...m, minLvl, stock };
    })
    .filter((m) => m.minLvl.gt(0) && m.stock.lte(m.minLvl))
    .sort((a, b) => a.stock.cmp(b.stock))
    .slice(0, 10)
    .map((m) => ({
      id: m.id,
      brand_name: m.brand_name,
      strength: m.strength,
      base_unit_name: m.base_unit_name,
      min_stock_level: m.min_stock_level,
      sellable_stock: m.stock.toNumber(),
    }));

  const normalizedCounter = counterCode?.trim() ? normalizeCounterCode(counterCode) : null;
  const activeCashSession = normalizedCounter
    ? openCashSessions.find((s) => String(s.session.counter_code || 'COUNTER-1') === normalizedCounter) || null
    : openCashSessions[0] || null;
  let totalOpenDrawerExpectedCash = new Decimal(0);
  const openDrawers = openCashSessions.map((s) => {
    totalOpenDrawerExpectedCash = totalOpenDrawerExpectedCash.add(d(s.totals.expectedCash));
    return {
      id: String(s.session.id),
      sessionNumber: String(s.session.session_number),
      counterCode: String(s.session.counter_code || 'COUNTER-1'),
      openedByName: String(s.session.opened_by_name || ''),
      expectedCash: s.totals.expectedCash,
    };
  });

  const grossProfitToday = roundMoney(
    todayNetSales.sub(todayRefundTotal).sub(todayTotalCogs.sub(todayCogsReversed))
  );

  return {
    today,
    kpis: {
      todaySaleCount: todaySalesRows.length,
      todayNetSales: roundMoney(todayNetSales).toFixed(2),
      todayGrossProfit: grossProfitToday.toFixed(2),
      todayExpenses: roundMoney(todayExpenses).toFixed(2),
      customerDueTotal: roundMoney(customerDueTotal).toFixed(2),
      supplierDueTotal: roundMoney(supplierDueTotal).toFixed(2),
      activeDrawerExpectedCash: activeCashSession?.totals.expectedCash ?? null,
      activeCashSessionNumber: (activeCashSession?.session?.session_number as string) ?? null,
      activeCounterCode: (activeCashSession?.session?.counter_code as string) ?? normalizedCounter ?? null,
      openDrawerCount: openDrawers.length,
      totalOpenDrawerExpectedCash: roundMoney(totalOpenDrawerExpectedCash).toFixed(2),
      openDrawers,
    },
    alerts: {
      expiryWarningDays: warnDays,
      nearExpiryBatches,
      expiredBatches,
      lowStockMeds,
    },
  };
}

export async function getComprehensiveReport(filters: {
  fromDate?: string;
  toDate?: string;
  categoryId?: string;
  supplierId?: string;
  customerId?: string;
  userId?: string;
  includeProfit?: boolean;
  includePurchases?: boolean;
  includeExpenses?: boolean;
}) {
  const db = await getDb();
  const includeProfit = filters.includeProfit !== false;
  const includePurchases = filters.includePurchases ?? includeProfit;
  const includeExpenses = filters.includeExpenses ?? includeProfit;
  const today = todayDate();
  const fromDate = filters.fromDate || today.slice(0, 8) + '01';
  const toDate = filters.toDate || today;

  const saleParams: Array<string> = [fromDate, toDate];
  let saleExtra = '';
  if (filters.customerId) {
    saleParams.push(filters.customerId);
    saleExtra += ` AND s.customer_id = $${saleParams.length}`;
  }
  if (filters.userId) {
    saleParams.push(filters.userId);
    saleExtra += ` AND s.created_by = $${saleParams.length}`;
  }

  const purParams: Array<string> = [fromDate, toDate];
  let purExtra = '';
  if (filters.supplierId) {
    purParams.push(filters.supplierId);
    purExtra += ` AND p.supplier_id = $${purParams.length}`;
  }

  const retParams: Array<string> = [fromDate, toDate];
  let retExtra = '';
  if (filters.customerId) {
    retParams.push(filters.customerId);
    retExtra += ` AND sr.customer_id = $${retParams.length}`;
  }
  if (filters.userId) {
    retParams.push(filters.userId);
    retExtra += ` AND sr.created_by = $${retParams.length}`;
  }

  const lineParams: Array<string> = [fromDate, toDate];
  let lineExtra = '';
  if (filters.categoryId) {
    lineParams.push(filters.categoryId);
    lineExtra += ` AND m.category_id = $${lineParams.length}`;
  }
  if (filters.customerId) {
    lineParams.push(filters.customerId);
    lineExtra += ` AND s.customer_id = $${lineParams.length}`;
  }
  if (filters.userId) {
    lineParams.push(filters.userId);
    lineExtra += ` AND s.created_by = $${lineParams.length}`;
  }

  const saleSelectCols = includeProfit
    ? `s.*, COALESCE(c.name, 'Walk-in Customer') AS customer_name, u.full_name AS cashier_name`
    : `s.id, s.invoice_number, s.customer_id, s.sale_date, s.status, s.gross_subtotal, s.line_discount_total,
       s.invoice_discount, s.net_total, s.paid_amount, s.due_amount, s.advance_applied, s.notes,
       s.created_by, s.reversed_by, s.reversed_at, s.reversal_reason, s.created_at,
       COALESCE(c.name, 'Walk-in Customer') AS customer_name, u.full_name AS cashier_name`;

  const returnSelectCols = includeProfit
    ? 'sr.total_refund_value, sr.total_cogs_reversed'
    : 'sr.total_refund_value';

  const saleLineSelectCols = includeProfit
    ? `m.id, m.brand_name, m.generic_name, m.base_unit_name, COALESCE(c.name, 'Uncategorized') AS category_name,
       sl.qty_base, sl.line_total, sl.cogs_total`
    : `m.id, m.brand_name, m.generic_name, m.base_unit_name, COALESCE(c.name, 'Uncategorized') AS category_name,
       sl.qty_base, sl.line_total`;

  const batchSelectCols = includeProfit
    ? 'medicine_id, current_qty_base, purchase_cost_per_base, selling_price_per_base'
    : 'medicine_id, current_qty_base, selling_price_per_base';

  const [
    salesRows,
    returnRows,
    saleLineRows,
    purchaseRows,
    paymentRows,
    meds,
    activeBatches,
    expensesRows,
  ] = await Promise.all([
    db.query<Record<string, unknown>>(
      `SELECT ${saleSelectCols}
       FROM sales s
       LEFT JOIN customers c ON c.id = s.customer_id
       JOIN users u ON u.id = s.created_by
       WHERE s.sale_date >= $1 AND s.sale_date <= $2 ${saleExtra}
       ORDER BY s.created_at DESC`,
      saleParams
    ),
    db.query<{ total_refund_value: string; total_cogs_reversed?: string }>(
      `SELECT ${returnSelectCols}
       FROM sales_returns sr
       WHERE sr.return_date >= $1 AND sr.return_date <= $2 ${retExtra}`,
      retParams
    ),
    db.query<{
      id: string;
      brand_name: string;
      generic_name: string;
      base_unit_name: string;
      category_name: string;
      qty_base: string;
      line_total: string;
      cogs_total?: string;
    }>(
      `SELECT ${saleLineSelectCols}
       FROM sale_lines sl
       JOIN sales s ON s.id = sl.sale_id
       JOIN medicines m ON m.id = sl.medicine_id
       LEFT JOIN categories c ON c.id = m.category_id
       WHERE s.status = 'COMPLETED' AND s.sale_date >= $1 AND s.sale_date <= $2 ${lineExtra}`,
      lineParams
    ),
    includePurchases
      ? db.query<Record<string, unknown>>(
          `SELECT p.*, s.name AS supplier_name, u.full_name AS created_by_name
           FROM purchases p
           JOIN suppliers s ON s.id = p.supplier_id
           JOIN users u ON u.id = p.created_by
           WHERE p.purchase_date >= $1 AND p.purchase_date <= $2 ${purExtra}
           ORDER BY p.created_at DESC`,
          purParams
        )
      : Promise.resolve([] as Array<Record<string, unknown>>),
    db.query<{ method: string; direction: string; amount: string }>(
      `SELECT method, direction, amount
       FROM payments
       WHERE status = 'POSTED'
         AND (created_at AT TIME ZONE 'UTC')::date >= $1::date
         AND (created_at AT TIME ZONE 'UTC')::date <= $2::date`,
      [fromDate, toDate]
    ),
    db.query<{ id: string; brand_name: string; strength: string; base_unit_name: string }>(
      'SELECT id, brand_name, strength, base_unit_name FROM medicines WHERE is_active = TRUE'
    ),
    db.query<{
      medicine_id: string;
      current_qty_base: string;
      purchase_cost_per_base?: string;
      selling_price_per_base: string;
    }>(`SELECT ${batchSelectCols} FROM batches WHERE status = 'ACTIVE' AND expiry_date > $1`, [today]),
    includeExpenses
      ? db.query<Record<string, unknown>>(
          `SELECT e.*, ec.name AS category_name, u.full_name AS user_name
           FROM expenses e
           JOIN expense_categories ec ON ec.id = e.category_id
           JOIN users u ON u.id = e.created_by
           WHERE e.expense_date >= $1 AND e.expense_date <= $2
           ORDER BY e.expense_date DESC`,
          [fromDate, toDate]
        )
      : Promise.resolve([] as Array<Record<string, unknown>>),
  ]);

  const completedSales = salesRows.filter((s) => s.status === 'COMPLETED');
  let grossSales = new Decimal(0);
  let totalDiscount = new Decimal(0);
  let netSales = new Decimal(0);
  let totalCogs = new Decimal(0);

  for (const s of completedSales) {
    grossSales = grossSales.add(d(String(s.gross_subtotal)));
    totalDiscount = totalDiscount.add(d(String(s.line_discount_total))).add(d(String(s.invoice_discount)));
    netSales = netSales.add(d(String(s.net_total)));
    if (includeProfit) {
      totalCogs = totalCogs.add(d(String(s.total_cogs)));
    }
  }

  let totalRefunds = new Decimal(0);
  let totalCogsRev = new Decimal(0);
  for (const r of returnRows) {
    totalRefunds = totalRefunds.add(d(r.total_refund_value));
    if (includeProfit && r.total_cogs_reversed !== undefined) {
      totalCogsRev = totalCogsRev.add(d(r.total_cogs_reversed));
    }
  }

  const netCogs = includeProfit ? roundMoney(totalCogs.sub(totalCogsRev)) : new Decimal(0);
  const netSalesAfterReturns = roundMoney(netSales.sub(totalRefunds));
  const grossProfit = includeProfit ? roundMoney(netSalesAfterReturns.sub(netCogs)) : new Decimal(0);

  const salesByMedMap = new Map<
    string,
    {
      id: string;
      brand_name: string;
      generic_name: string;
      base_unit_name: string;
      category_name: string;
      qty: Decimal;
      revenue: Decimal;
      cogs: Decimal;
    }
  >();
  for (const row of saleLineRows) {
    const existing = salesByMedMap.get(row.id) || {
      id: row.id,
      brand_name: row.brand_name,
      generic_name: row.generic_name,
      base_unit_name: row.base_unit_name,
      category_name: row.category_name,
      qty: new Decimal(0),
      revenue: new Decimal(0),
      cogs: new Decimal(0),
    };
    existing.qty = existing.qty.add(d(row.qty_base));
    existing.revenue = existing.revenue.add(d(row.line_total));
    if (includeProfit && row.cogs_total !== undefined) {
      existing.cogs = existing.cogs.add(d(row.cogs_total));
    }
    salesByMedMap.set(row.id, existing);
  }
  const salesByMedicine = Array.from(salesByMedMap.values())
    .sort((a, b) => b.revenue.cmp(a.revenue))
    .map((m) => {
      const baseItem = {
        id: m.id,
        brand_name: m.brand_name,
        generic_name: m.generic_name,
        base_unit_name: m.base_unit_name,
        category_name: m.category_name,
        total_qty_base: roundQty(m.qty).toNumber(),
        total_revenue: roundMoney(m.revenue).toNumber(),
      };
      return includeProfit ? { ...baseItem, total_cogs: roundMoney(m.cogs).toNumber() } : baseItem;
    });

  const collectionsMap = new Map<string, { inflow: Decimal; outflow: Decimal }>();
  for (const p of paymentRows) {
    const cur = collectionsMap.get(p.method) || { inflow: new Decimal(0), outflow: new Decimal(0) };
    if (p.direction === 'IN') cur.inflow = cur.inflow.add(d(p.amount));
    else cur.outflow = cur.outflow.add(d(p.amount));
    collectionsMap.set(p.method, cur);
  }
  const collectionsByMethod = Array.from(collectionsMap.entries()).map(([method, v]) => ({
    method,
    inflow: roundMoney(v.inflow).toNumber(),
    outflow: roundMoney(v.outflow).toNumber(),
  }));

  const valMap = new Map<string, { qty: Decimal; cost: Decimal; retail: Decimal }>();
  for (const b of activeBatches) {
    const q = qty(b.current_qty_base);
    if (q.lte(0)) continue;
    const cur = valMap.get(b.medicine_id) || { qty: new Decimal(0), cost: new Decimal(0), retail: new Decimal(0) };
    cur.qty = cur.qty.add(q);
    if (includeProfit && b.purchase_cost_per_base !== undefined) {
      cur.cost = cur.cost.add(q.mul(d(b.purchase_cost_per_base)));
    }
    cur.retail = cur.retail.add(q.mul(d(b.selling_price_per_base)));
    valMap.set(b.medicine_id, cur);
  }

  const inventoryValuation = meds
    .map((m) => {
      const v = valMap.get(m.id) || { qty: new Decimal(0), cost: new Decimal(0), retail: new Decimal(0) };
      const sold = salesByMedMap.get(m.id)?.qty || new Decimal(0);
      const baseVal = {
        id: m.id,
        brand_name: m.brand_name,
        strength: m.strength,
        base_unit_name: m.base_unit_name,
        sellable_qty: roundQty(v.qty).toNumber(),
        retail_valuation: roundMoney(v.retail).toNumber(),
        sold_in_period: roundQty(sold).toNumber(),
      };
      return includeProfit ? { ...baseVal, cost_valuation: roundMoney(v.cost).toNumber() } : baseVal;
    })
    .sort((a, b) =>
      includeProfit
        ? ((b as { cost_valuation?: number }).cost_valuation ?? 0) -
          ((a as { cost_valuation?: number }).cost_valuation ?? 0)
        : b.retail_valuation - a.retail_valuation
    );

  let postedExpenses = new Decimal(0);
  if (includeExpenses) {
    for (const e of expensesRows) {
      if (e.status === 'POSTED') {
        postedExpenses = postedExpenses.add(d(String(e.amount)));
      }
    }
  }
  const netProfit = includeProfit ? roundMoney(grossProfit.sub(postedExpenses)) : new Decimal(0);

  return {
    filters: { fromDate, toDate },
    access: {
      profit: includeProfit,
      purchases: includePurchases,
      expenses: includeExpenses,
    },
    profitSummary: {
      grossSales: roundMoney(grossSales).toFixed(2),
      totalDiscount: roundMoney(totalDiscount).toFixed(2),
      netSales: roundMoney(netSales).toFixed(2),
      salesReturns: roundMoney(totalRefunds).toFixed(2),
      netSalesAfterReturns: netSalesAfterReturns.toFixed(2),
      cogs: includeProfit ? roundMoney(totalCogs).toFixed(2) : 'RESTRICTED',
      cogsReversedOnReturns: includeProfit ? roundMoney(totalCogsRev).toFixed(2) : 'RESTRICTED',
      netCogs: includeProfit ? netCogs.toFixed(2) : 'RESTRICTED',
      grossProfit: includeProfit ? grossProfit.toFixed(2) : 'RESTRICTED',
      totalExpenses: includeExpenses ? roundMoney(postedExpenses).toFixed(2) : 'RESTRICTED',
      netProfit: includeProfit ? netProfit.toFixed(2) : 'RESTRICTED',
    },
    salesRows,
    salesByMedicine,
    purchaseRows,
    collectionsByMethod,
    inventoryValuation,
    expensesRows,
  };
}

export async function exportReportToExcelBuffer(filters: {
  fromDate?: string;
  toDate?: string;
  includeProfit?: boolean;
  includePurchases?: boolean;
  includeExpenses?: boolean;
}): Promise<Buffer> {
  const includeProfit = filters.includeProfit !== false;
  const includePurchases = filters.includePurchases ?? includeProfit;
  const includeExpenses = filters.includeExpenses ?? includeProfit;
  const report = await getComprehensiveReport({
    ...filters,
    includeProfit,
    includePurchases,
    includeExpenses,
  });

  const sheets: Array<{ name: string; rows: Array<Record<string, unknown>> }> = [];
  if (includeProfit) {
    sheets.push({
      name: 'Profit_Summary',
      rows: [report.profitSummary as unknown as Record<string, unknown>],
    });
  } else {
    const salesSummary: Record<string, unknown> = {
      grossSales: report.profitSummary.grossSales,
      totalDiscount: report.profitSummary.totalDiscount,
      netSales: report.profitSummary.netSales,
      salesReturns: report.profitSummary.salesReturns,
      netSalesAfterReturns: report.profitSummary.netSalesAfterReturns,
    };
    if (includeExpenses) {
      salesSummary.totalExpenses = report.profitSummary.totalExpenses;
    }
    sheets.push({ name: 'Sales_Summary', rows: [salesSummary] });
  }

  sheets.push(
    { name: 'Sales_Ledger', rows: report.salesRows as Array<Record<string, unknown>> },
    { name: 'Sales_By_Medicine', rows: report.salesByMedicine as Array<Record<string, unknown>> },
    { name: 'Inventory_Valuation', rows: report.inventoryValuation as Array<Record<string, unknown>> }
  );

  if (includePurchases) {
    sheets.push({ name: 'Purchases', rows: report.purchaseRows as Array<Record<string, unknown>> });
  }
  if (includeExpenses) {
    sheets.push({ name: 'Expenses', rows: report.expensesRows as Array<Record<string, unknown>> });
  }

  return writeSheetsToXlsxBuffer(sheets);
}
