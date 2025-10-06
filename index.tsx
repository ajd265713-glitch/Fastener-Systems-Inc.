

import React, { useState, useMemo, useEffect, useCallback } from 'react';
import ReactDOM from 'react-dom/client';
import { GoogleGenAI, GenerateContentResponse } from "@google/genai";
import { Search, AlertCircle, TrendingUp, Package, Truck, Calendar, Filter, Download, ChevronDown, ChevronUp, AlertTriangle, CheckCircle, Clock, DollarSign, Upload, FileText, RefreshCw, Save, BarChart, Users, ArrowUpDown, XCircle, Trash2, Loader, Copy, Wand2, Eye, Warehouse, LayoutGrid, ChevronRight, Files, Info, ShieldAlert, LayoutDashboard, Package2, Activity, BarChart3, Sun, Moon, UploadCloud, ShoppingCart, Building, PanelLeft, TrendingDown, Settings } from 'lucide-react';

// --- TypeScript Interfaces ---
interface Lot {
    item: string;
    description?: string;
    warehouse: string;
    location?: string;
    onHand: number;
    committed: number;
    available: number;
    vendor?: string;
    unitCost: number;
}

interface Item {
    item: string;
    description?: string;
    rawUnitCost: number;
    packSize: number;
    primaryVendor?: string;
    category?: string;
    rpl?: 'Yes' | 'No';
    vendorCode?: string;
}

interface Usage {
    item: string;
    warehouse: string;
    monthlyAvg: number;
    min: number;
    max: number;
}

interface PurchaseOrder {
    po: string;
    vendorName?: string;
    warehouse: string;
    ordDate: string;
    shipDate?: string;
    status: 'Open' | 'Closed';
    openTotal: number;
    item: string;
    openQty: number;
}

interface SalesOrder {
    orderDate: string;
    wantedDate: string;
    warehouse: string;
    order: string;
    customerName: string;
    item: string;
    description: string;
    qty: number;
}

interface Vendor {
    vendorCode: string;
    vendorName: string;
}

interface MergedInventoryItem {
    id: string;
    item: string;
    description?: string;
    warehouse: string;
    location?: string;
    locations?: string[];
    onHand: number;
    committed: number;
    available: number;
    vendor?: string;
    vendorCode?: string;
    unitCost: number;
    inventoryValue: number;
    monthlyAvg: number;
    min: number;
    max: number;
    leadTime: number;
    category?: string;
    rpl: 'Yes' | 'No';
}


// --- Base Inventory Logic Module ---

/**
 * Helper to safely convert string values to numbers, handling currency and commas.
 */
const toNumber = (value: any): number => {
    if (value === null || value === undefined) return 0;
    if (typeof value === 'number') return value;
    const stringValue = String(value).replace(/[$,]/g, '').trim();
    if (stringValue === '') return 0;
    const numberValue = parseFloat(stringValue);
    return isNaN(numberValue) ? 0 : numberValue;
};

/**
 * Dedupes lot data by aggregating quantities for identical item/warehouse/location combinations.
 */
const dedupeLots = (lots: Lot[]): Lot[] => {
    const lotMap = new Map<string, Lot>();
    lots.forEach(lot => {
        const key = `${lot.item}-${lot.warehouse}-${lot.location}`;
        if (lotMap.has(key)) {
            const existing = lotMap.get(key)!;
            existing.onHand = toNumber(existing.onHand) + toNumber(lot.onHand);
            existing.committed = toNumber(existing.committed) + toNumber(lot.committed);
            existing.available = toNumber(existing.available) + toNumber(lot.available);
        } else {
            const newLot: Lot = { ...lot };
            newLot.onHand = toNumber(lot.onHand);
            newLot.committed = toNumber(lot.committed);
            newLot.available = toNumber(lot.available);
            newLot.unitCost = toNumber(lot.unitCost);
            lotMap.set(key, newLot);
        }
    });
    return Array.from(lotMap.values());
};

/**
 * Core logic to merge inventory data from multiple sources.
 */
const runInventoryMergeLogic = (
    lotData: Lot[],
    itemsData: Item[],
    usageData: Usage[],
    vendorsData: Vendor[],
    VENDOR_DETAILS: any,
    VENDOR_LEAD_TIMES: any
): MergedInventoryItem[] => {
    // Maps for efficient lookups
    const itemsMap = new Map(itemsData.map(i => [i.item, i]));
    const usageMap = new Map(usageData.map(u => [`${u.item}-${u.warehouse}`, u]));
    const lotAggregates = new Map<string, { onHand: number, committed: number, available: number, inventoryValue: number, locations: string[], vendors: Set<string> }>();

    // Vendor mapping logic
    const vendorNameToCodeMap = new Map<string, string>();
    if (vendorsData.length > 0) {
        vendorsData.forEach(v => {
            if (v.vendorName && v.vendorCode) vendorNameToCodeMap.set(String(v.vendorName).toUpperCase(), v.vendorCode)
        });
    }
    Object.entries(VENDOR_DETAILS).forEach(([code, details]: [string, any]) => {
        if (!vendorNameToCodeMap.has(details.name.toUpperCase())) vendorNameToCodeMap.set(details.name.toUpperCase(), code);
    });
    itemsData.forEach(item => {
        const name = item.primaryVendor?.toUpperCase();
        if (name && item.vendorCode && !vendorNameToCodeMap.has(name)) vendorNameToCodeMap.set(name, item.vendorCode);
    });

    // Aggregate lots by item-warehouse
    dedupeLots(lotData).forEach(lot => {
        const key = `${lot.item}-${lot.warehouse}`;
        if (!lotAggregates.has(key)) {
            lotAggregates.set(key, { onHand: 0, committed: 0, available: 0, inventoryValue: 0, locations: [], vendors: new Set() });
        }
        const entry = lotAggregates.get(key)!;
        const onHand = toNumber(lot.onHand);
        
        const itemInfo: Partial<Item> = itemsMap.get(lot.item) || {};
        const packSize = Math.max(1, toNumber(itemInfo.packSize));
        const rawItemCost = toNumber(itemInfo.rawUnitCost);
        const itemMasterUnitCost = rawItemCost / packSize;
        const lotUnitCost = toNumber(lot.unitCost);
        const unitCost = lotUnitCost > 0 ? lotUnitCost : itemMasterUnitCost;

        entry.onHand += onHand;
        entry.committed += toNumber(lot.committed);
        entry.available += toNumber(lot.available);
        entry.inventoryValue += onHand * unitCost;
        if (lot.location && !entry.locations.includes(lot.location)) {
            entry.locations.push(lot.location);
        }
        if(lot.vendor) entry.vendors.add(lot.vendor);
    });

    // Create a set of all unique item-warehouse pairs from lots and usage
    const allItemWarehousePairs = new Set<string>();
    lotData.forEach(lot => allItemWarehousePairs.add(`${lot.item}-${lot.warehouse}`));
    usageData.forEach(usage => allItemWarehousePairs.add(`${usage.item}-${usage.warehouse}`));
    
    // Build the final merged list
    const mergedInventory: MergedInventoryItem[] = Array.from(allItemWarehousePairs).map((key): MergedInventoryItem | null => {
        const match = key.match(/(.*)-([^-]*)$/);
        if (!match) { // Should not happen with current WH codes, but good practice
            console.warn("Could not parse item-warehouse key:", key);
            return null;
        }
        const [, item, warehouse] = match;

        const lotInfo = lotAggregates.get(key);
        const itemInfo: Partial<Item> = itemsMap.get(item) || {};
        const usageInfo: Partial<Usage> = usageMap.get(key) || {};

        const onHand = lotInfo?.onHand ?? 0;
        const inventoryValue = lotInfo?.inventoryValue ?? 0;
        
        let unitCost = (lotInfo && onHand > 0) ? inventoryValue / onHand : 0;
        if (unitCost === 0) {
            const packSize = Math.max(1, toNumber(itemInfo.packSize));
            const rawItemCost = toNumber(itemInfo.rawUnitCost);
            unitCost = rawItemCost / packSize;
        }

        const primaryLotVendor = lotInfo?.vendors.values().next().value;
        let vendorCode = itemInfo.vendorCode;
        if (!vendorCode && primaryLotVendor) {
             vendorCode = vendorNameToCodeMap.get(String(primaryLotVendor).toUpperCase());
        }

        const vendor = VENDOR_DETAILS[vendorCode!]?.name || itemInfo.primaryVendor || primaryLotVendor;
        
        return {
            id: key,
            item: item,
            description: itemInfo.description,
            warehouse: warehouse,
            location: lotInfo?.locations.join(', '),
            locations: lotInfo?.locations,
            onHand: onHand,
            committed: lotInfo?.committed ?? 0,
            available: lotInfo?.available ?? 0,
            vendor: vendor,
            vendorCode: vendorCode,
            unitCost: unitCost,
            inventoryValue: inventoryValue,
            monthlyAvg: toNumber(usageInfo.monthlyAvg),
            min: toNumber(usageInfo.min),
            max: toNumber(usageInfo.max),
            leadTime: VENDOR_LEAD_TIMES[vendor!] || VENDOR_LEAD_TIMES.DEFAULT,
            category: itemInfo.category,
            rpl: itemInfo.rpl !== undefined ? itemInfo.rpl : 'Yes',
        };
    }).filter((item): item is MergedInventoryItem => item !== null);
    
    return mergedInventory;
};

// --- ENHANCED INVENTORY FEATURES MODULE ---

interface AnomalyResult {
    type: 'case_cost_leak' | 'zero_cost' | 'extreme_value' | 'negative_quantity' | 'cost_variance';
    severity: 'high' | 'medium' | 'low';
    item: string;
    warehouse: string;
    location?: string;
    message: string;
    suggestedAction: string;
    data: any;
}

function detectInventoryAnomalies(inventory: MergedInventoryItem[], itemsData: Item[]): AnomalyResult[] {
    const anomalies: AnomalyResult[] = [];
    
    const itemGroups = new Map<string, MergedInventoryItem[]>();
    inventory.forEach(item => {
        const key = item.item;
        if (!itemGroups.has(key)) itemGroups.set(key, []);
        itemGroups.get(key)!.push(item);
    });
    
    inventory.forEach(item => {
        const itemMasterInfo = itemsData.find(i => i.item === item.item);
        if (itemMasterInfo?.packSize === 1 && item.unitCost > 50) {
            anomalies.push({ type: 'case_cost_leak', severity: 'high', item: item.item, warehouse: item.warehouse, location: item.location, message: `Suspiciously high unit cost ($${item.unitCost.toFixed(2)}) for pack size of 1`, suggestedAction: 'Verify if this is a case cost that needs pack size correction', data: { unitCost: item.unitCost, packSize: 1 } });
        }
        if (item.onHand > 0 && item.unitCost === 0) {
            anomalies.push({ type: 'zero_cost', severity: 'medium', item: item.item, warehouse: item.warehouse, location: item.location, message: `Item has ${item.onHand} units but no cost information`, suggestedAction: 'Add cost data to Items master or Lot file', data: { onHand: item.onHand, value: 0 } });
        }
        if (item.inventoryValue > 100000) {
            anomalies.push({ type: 'extreme_value', severity: 'medium', item: item.item, warehouse: item.warehouse, location: item.location, message: `Unusually high inventory value: $${item.inventoryValue.toLocaleString()}`, suggestedAction: 'Verify quantity and cost are correct', data: { value: item.inventoryValue, onHand: item.onHand, unitCost: item.unitCost } });
        }
        if (item.available < 0 || item.onHand < 0) {
            anomalies.push({ type: 'negative_quantity', severity: 'high', item: item.item, warehouse: item.warehouse, location: item.location, message: 'Negative quantity detected', suggestedAction: 'Check data source for errors', data: { onHand: item.onHand, available: item.available } });
        }
        
        const sameItems = itemGroups.get(item.item) || [];
        if (sameItems.length > 1) {
            const costs = sameItems.map(i => i.unitCost).filter(c => c > 0);
            if (costs.length > 1) {
                const avgCost = costs.reduce((a, b) => a + b, 0) / costs.length;
                const variance = Math.abs(item.unitCost - avgCost) / avgCost;
                if (variance > 0.5) {
                    anomalies.push({ type: 'cost_variance', severity: 'low', item: item.item, warehouse: item.warehouse, location: item.location, message: `Cost varies ${(variance * 100).toFixed(0)}% from average`, suggestedAction: 'Review if different costs are intentional', data: { unitCost: item.unitCost, avgCost, variance: variance * 100, allCosts: costs } });
                }
            }
        }
    });
    
    return anomalies;
}

interface VelocityAnalysis {
    item: string;
    velocity: 'fast' | 'medium' | 'slow' | 'dead';
    turnoverRatio: number;
    daysOfSupply: number;
    monthlyAvg: number;
    currentValue: number;
    classification: 'A' | 'B' | 'C';
}

function analyzeInventoryVelocity(inventory: MergedInventoryItem[]): VelocityAnalysis[] {
    const itemAggregates = new Map<string, any>();
    inventory.forEach(item => {
        if (!itemAggregates.has(item.item)) {
            itemAggregates.set(item.item, { item: item.item, totalOnHand: 0, totalValue: 0, totalMonthlyAvg: 0, warehouses: new Set<string>() });
        }
        const agg = itemAggregates.get(item.item)!;
        agg.totalOnHand += item.onHand || 0;
        agg.totalValue += item.inventoryValue || 0;
        agg.totalMonthlyAvg += item.monthlyAvg || 0;
        agg.warehouses.add(item.warehouse);
    });
    
    const analyses: VelocityAnalysis[] = [];
    const totalInventoryValue = Array.from(itemAggregates.values()).reduce((sum, item) => sum + item.totalValue, 0);
    const sortedItems = Array.from(itemAggregates.values()).sort((a, b) => b.totalValue - a.totalValue);
    
    let cumulativeValue = 0;
    sortedItems.forEach(agg => {
        const turnoverRatio = agg.totalMonthlyAvg > 0 ? (agg.totalMonthlyAvg * 12) / agg.totalOnHand : 0;
        const daysOfSupply = agg.totalMonthlyAvg > 0 ? (agg.totalOnHand / agg.totalMonthlyAvg) * 30 : Infinity;
        let velocity: 'fast' | 'medium' | 'slow' | 'dead';
        if (agg.totalOnHand <= 0) velocity = 'dead';
        else if (turnoverRatio >= 12) velocity = 'fast';
        else if (turnoverRatio >= 4) velocity = 'medium';
        else if (turnoverRatio > 0) velocity = 'slow';
        else velocity = 'dead';
        
        cumulativeValue += agg.totalValue;
        const cumulativePercent = (cumulativeValue / totalInventoryValue) * 100;
        let classification: 'A' | 'B' | 'C';
        if (cumulativePercent <= 80) classification = 'A'; else if (cumulativePercent <= 95) classification = 'B'; else classification = 'C';
        
        analyses.push({ item: agg.item, velocity, turnoverRatio, daysOfSupply: isFinite(daysOfSupply) ? Math.round(daysOfSupply) : 999, monthlyAvg: agg.totalMonthlyAvg, currentValue: agg.totalValue, classification });
    });
    return analyses;
}

interface SmartReorderSuggestion {
    item: string;
    warehouse: string;
    currentAvailable: number;
    suggestedOrderQty: number;
    reasoning: string[];
    estimatedCost: number;
    priority: 'critical' | 'high' | 'medium' | 'low';
    economicOrderQty?: number;
    reorderPoint: number;
    targetStock: number;
}

function generateSmartReorderSuggestions(inventory: MergedInventoryItem[], poData: PurchaseOrder[], salesData: SalesOrder[], vendorLeadTimes: any): SmartReorderSuggestion[] {
    const suggestions: SmartReorderSuggestion[] = [];
    const pendingByItem = new Map<string, number>();
    poData.filter(po => po.status === 'Open').forEach(po => {
        const key = `${po.item}-${po.warehouse}`;
        pendingByItem.set(key, (pendingByItem.get(key) || 0) + toNumber(po.openQty));
    });
    
    inventory.forEach(item => {
        if (item.rpl === 'No') return;
        const key = `${item.item}-${item.warehouse}`;
        const pending = pendingByItem.get(key) || 0;
        const effectiveAvailable = item.available + pending;
        const leadTime = vendorLeadTimes[item.vendor!] || vendorLeadTimes.DEFAULT || 14;
        const dailyUsage = (item.monthlyAvg || 0) / 30;
        
        const safetyDays = leadTime <= 7 ? 5 : leadTime <= 14 ? 7 : 10;
        const safetyStock = dailyUsage * safetyDays;
        const reorderPoint = (dailyUsage * leadTime) + safetyStock;
        
        const reviewPeriod = 30; // Assuming we review stock levels monthly
        const targetStock = (dailyUsage * (leadTime + reviewPeriod)) + safetyStock;
        
        // Economic Order Quantity (EOQ) calculation
        const holdingCostRate = 0.25; // Annual holding cost as a percentage of unit cost
        const orderingCost = 50; // Fixed cost per order
        const annualDemand = dailyUsage * 365;
        const eoq = annualDemand > 0 && item.unitCost > 0 ? Math.sqrt((2 * orderingCost * annualDemand) / (holdingCostRate * item.unitCost)) : 0;
        
        if (effectiveAvailable <= reorderPoint) {
            const baseOrderQty = Math.max(0, targetStock - effectiveAvailable);
            const suggestedQty = eoq > 0 ? Math.max(baseOrderQty, Math.round(eoq)) : Math.ceil(baseOrderQty);

            if (suggestedQty <= 0) return;

            const reasoning: string[] = [];
            let priority: 'critical' | 'high' | 'medium' | 'low' = 'medium';
            const daysUntilStockout = dailyUsage > 0 ? effectiveAvailable / dailyUsage : Infinity;
            
            if (daysUntilStockout < leadTime / 2) {
                reasoning.push(`Critical: Only ${daysUntilStockout.toFixed(0)} days of stock remaining.`);
                priority = 'critical';
            } else if (daysUntilStockout < leadTime) {
                reasoning.push(`High priority: Stock may deplete before delivery.`);
                priority = 'high';
            }

            if (pending > 0) reasoning.push(`${pending} units already on order.`);
            reasoning.push(`Reorder Point: ${reorderPoint.toFixed(0)}, Target Stock: ${targetStock.toFixed(0)}`);
            if (eoq > 0) reasoning.push(`EOQ: ${Math.round(eoq)} units.`);
            if (reasoning.length === 0) reasoning.push(`Standard reorder based on usage and lead time.`);
            
            suggestions.push({
                item: item.item,
                warehouse: item.warehouse,
                currentAvailable: item.available,
                suggestedOrderQty: suggestedQty,
                reasoning,
                estimatedCost: suggestedQty * item.unitCost,
                priority,
                economicOrderQty: Math.round(eoq),
                reorderPoint: Math.round(reorderPoint),
                targetStock: Math.round(targetStock),
            });
        }
    });
    
    return suggestions.sort((a, b) => {
        const priorityOrder = { critical: 0, high: 1, medium: 2, low: 3 };
        if (priorityOrder[a.priority] !== priorityOrder[b.priority]) return priorityOrder[a.priority] - priorityOrder[b.priority];
        return b.estimatedCost - a.estimatedCost;
    });
}

interface DataHealthCheck {
    category: string;
    status: 'good' | 'warning' | 'error';
    message: string;
    details?: any;
}

function performDataHealthCheck(lotData: Lot[], itemsData: Item[], usageData: Usage[], inventory: MergedInventoryItem[]): DataHealthCheck[] {
    const checks: DataHealthCheck[] = [];
    const itemsWithoutCost = inventory.filter(i => i.onHand > 0 && i.unitCost === 0);
    if (itemsWithoutCost.length > 0) {
        checks.push({ category: 'Cost Data', status: 'warning', message: `${itemsWithoutCost.length} items have inventory but no cost`, details: itemsWithoutCost.slice(0, 5).map(i => i.item) });
    } else {
        checks.push({ category: 'Cost Data', status: 'good', message: 'All items with inventory have cost data' });
    }
    const lotItems = new Set(lotData.map(l => l.item));
    const itemsMasterItems = new Set(itemsData.map(i => i.item));
    const orphanedLots = Array.from(lotItems).filter(item => !itemsMasterItems.has(item));
    if (orphanedLots.length > 0) {
        checks.push({ category: 'Data Integrity', status: 'warning', message: `${orphanedLots.length} lot items not in items master`, details: orphanedLots.slice(0, 5) });
    } else {
        checks.push({ category: 'Data Integrity', status: 'good', message: 'All lot items found in items master' });
    }
    const usageItems = new Set(usageData.map(u => u.item));
    const itemsWithoutUsage = Array.from(lotItems).filter(item => !usageItems.has(item));
    const usageCoverage = lotItems.size > 0 ? ((lotItems.size - itemsWithoutUsage.length) / lotItems.size) * 100 : 100;
    if (usageCoverage < 80) {
        checks.push({ category: 'Usage Data', status: 'warning', message: `Only ${usageCoverage.toFixed(0)}% of items have usage data`, details: { coverage: usageCoverage, missing: itemsWithoutUsage.length } });
    } else {
        checks.push({ category: 'Usage Data', status: 'good', message: `${usageCoverage.toFixed(0)}% usage data coverage` });
    }
    return checks;
}

function exportInventoryReport(inventory: MergedInventoryItem[], velocityAnalysis: VelocityAnalysis[], anomalies: AnomalyResult[]): string {
    const velocityMap = new Map(velocityAnalysis.map(v => [v.item, v]));
    const rows = inventory.map(item => {
        const velocity = velocityMap.get(item.item);
        const itemAnomalies = anomalies.filter(a => a.item === item.item && a.warehouse === item.warehouse);
        return {
            'Item': item.item, 'Description': item.description, 'Warehouse': item.warehouse,
            'Location': item.location, 'On Hand': item.onHand, 'Available': item.available,
            'Unit Cost': item.unitCost?.toFixed(4), 'Inventory Value': item.inventoryValue?.toFixed(2),
            'Monthly Avg': item.monthlyAvg?.toFixed(1), 'Days Supply': velocity?.daysOfSupply || '',
            'Velocity': velocity?.velocity || '', 'ABC Class': velocity?.classification || '',
            'Anomalies': itemAnomalies.map(a => a.type).join(', ') || 'None'
        };
    });
    if (!(window as any).Papa || rows.length === 0) return "";
    return (window as any).Papa.unparse(rows);
}

// --- App Constants ---
const VENDOR_LEAD_TIMES: { [key: string]: number } = {
    'ML GLOBAL': 14, 'STAR STAINLESS SCREW CO.': 21, 'ELCO': 35, 'FORD': 21, 'EDSON': 10, 'DEFAULT': 14,
};

const VENDOR_DETAILS: { [key: string]: any } = {
    SIMSTR: { name: "SIMPSON STRONG-TIE CO INC", contacts: [{ role: "Main Rep", name: "Shane Smith", email: "shsmith@strongtie.com", phone: "205-913-6421" }, { role: "Customer Service", name: "Random person", email: null, phone: "(800) 999-5099" }, { role: "Large Order Email", name: null, email: "lpp24@strongtie.com", phone: null }, { role: "Sales", name: null, email: "salesdesk24@strongtie.com", phone: null }], notes: ["Shane is a great contact and loves to do deals when asked.", "Simpson is very quick all together up there with Star Stainless speeds if not better."], freightInfo: "**($1,325)**" },
    ELCIND: { name: "BLACK & DECKER INC.", contacts: [{ role: "Main Rep", name: "Duane Baumler", email: "duane.baumler@sbdinc.com", phone: "319-429-3104" }, { role: "Customer Service Rep", name: "Mike", email: "icwestsouth@sbdinc.com", phone: "(860) 302-5304" }, { role: "Customer Service Powers", name: "Random person foreign", email: "ORDERS@POWERS.COM", phone: "800-524-3244" }, { role: "Customer Service SBD", name: "Random person foreign", email: "SBDORDERS@SBDINC.COM", phone: "800-524-3244" }], notes: ["If I need something from Mike within 30 min put HOT! in subject line. Need something at some point just send the email normal. Need something right away call.", "Duane is the main rep in charge of our account. He can help with pricing adjustments.", "Website used to check pricing and availability. Availability is not always 100% so you may need to call a rep."], freightInfo: "**($1,500)**" },
    FRAINT: { name: "FRANKLIN INTERNATIONAL", contacts: [{ role: "Main Rep", name: "Rick Nicholas", email: "ricknicholasjr@franklininternational.com", phone: "610-960-4352" }, { role: "Sales Rep", name: "Tracy Hewlett", email: "tracyhewlett@franklininternational.com", phone: "800-877-4583" }, { role: "Customer Service Rep", name: "Tim Pugno", email: "TimPugno@FranklinInternational.com", phone: "614-445-1299" }, { role: "Customer Service", name: "Random person", email: "concustserv@franklininternational.com", phone: "800-877-4583" }], notes: ["Rick is the go to for any price changes or deals. He is also the lead rep in meetings.", "Tracy seems decent at solving most problems and is our main sales rep.", "Tim is a random rep that ended up being able to get me a OA right away and seems very helpful every call.", "Seems to be 2-3 days till they ship anything."], freightInfo: "**(900 tubes or 75 cases)**" },
    TREMCO: { name: "TREMCO CPG INC", contacts: [{ role: "Sales Rep", name: "Diane Drobny", email: "ddrobny@tremcoinc.com", phone: "(216) 766-5551" }, { role: "Market Manager", name: "Jeff Parmelee", email: "jparmelee@tremcoinc.com", phone: "(330) 212-5551" }, { role: "Technical Sales Rep", name: "Tom Close", email: "TClose@tremcoinc.com", phone: "267.922.3597" }], notes: ["You must call Diane if you need a quick answer otherwise you may wait all day for a response.", "Tremco is phasing out the 626 and Vulkem will take its place 8-27-24."], freightInfo: "**(N/A)**" },
    ITMINT: { name: "ITM-INTERNATIONAL TOOL MFG.", contacts: [{ role: "Sales", name: null, email: "SALES@ITMTOOLS.COM", phone: null }, { role: "Sales Rep", name: "Marilyn Rodriguez", email: null, phone: "(516) 738-0388" }, { role: "Sales Rep", name: "Chun Keat", email: "ckeat@itmtools.com", phone: "(516) 738-0388" }, { role: "Sales Rep", name: "Annette Kempadoo", email: "annette@itmtools.com", phone: "(516) 738-0388" }], notes: ["All reps that we deal with are very quick and helpful when assistance is needed."], freightInfo: "**($750)**" },
    CONFAS: { name: "SFS INTEC, INC.", contacts: [{ role: "General Orders", name: null, email: "order-wyo@sfs.com", phone: null }, { role: "Sales Rep", name: "Sarah Etzel", email: "sarah.etzel@sfs.com", phone: "(563) 259-5214" }, { role: "Regional Rep", name: "Ted Mack", email: "ted.maack@sfs.com", phone: "(610) 451-8780" }, { role: "District Rep", name: "Greg Stephson", email: "greg.stephenson@sfs.com", phone: "(610) 816-9763" }], notes: ["Term bar is only in PA location in Reading.", "Sarah is one of the best reps I deal with on my day to day. Most of the time it is a few minutes to get an answer on something.", "Helps to have SFS part numbers in emails/PO's"], freightInfo: "**($3,500)**" },
    AMESEA: { name: "AMERICAN SEALANTS INC.", contacts: [{ role: "Market Manager", name: "Brian Harruff", email: "bharruff@meridianadhesives.com", phone: "260.438.0318" }, { role: "Sales Rep", name: "Jennifer Ober", email: "jober@meridianadhesives.com", phone: "260-399-5051" }, { role: "Sales Rep", name: "Debbie Herschberger", email: "dherschberger@meridianadhesives.com", phone: "260-489-0728" }], notes: ["Very close with this companies management and are in the process of creating a private labeled product.", "Brian is a great contact and will do his best to get you anything you need.", "Get killed on the freight with these guys would love to get something in place."], freightInfo: "**(N/A)**" },
    STASTA: { name: "STAR STAINLESS SCREW CO.", contacts: [{ role: "Sales Rep", name: "Jason Vanderhee", email: "jason.v@starstainless.com", phone: "(800) 631-3540" }, { role: "Sales Rep", name: "Barbara Bogerman", email: "bbogerman@starstainless.com", phone: null }, { role: "Sales Rep", name: "Kate Tolerico", email: "Ktolerico@starstainless.com", phone: null }], notes: ["Most things 18-8 will be ordered from here.", "Jason is very very quick at getting back to emails", "Barbara is a good back up when Jason is out she is just a lot slower."], freightInfo: "**(5000 lbs)**" },
    PORFAS: { name: "BRIGHTON-BEST INTERNATIONAL, INC.", contacts: [{ role: "Regional Sales", name: "Michael White", email: "mwhite@brightonbest.com", phone: "732-484-2270" }, { role: "Regional Sales", name: "Gary Wilson", email: "gwilson@brightonbest.com", phone: null }, { role: "Sales Rep", name: "Deborah Pearson", email: "DPEARSON@BRIGHTONBEST.COM", phone: "800-935-2378" }], notes: ["Deborah is very good at finding anything that you need. Can also help with most pricing issues and freight.", "Michael is the head rep for our account here and you will need to contact him for anything really important."], freightInfo: "**(Fasteners only: $1,600, Rods only: $2,400, Fasteners and Rod: $3,000, National PPD: $2,400)**" },
    NOVFAS: { name: "NOVA FASTENERS CO.", contacts: [{ role: "Sales Rep", name: "Jeff", email: "JEFFM75737@AOL.COM", phone: "(800) 874-7407" }], notes: ["Jeff has always been really helpful even if that is him responding from his cell phone has well. Seems available 9 times out of 10."], freightInfo: "**($2,000)**" },
    SPI: { name: "SPI LLC", contacts: [{ role: "Sales Rep", name: "Kelly Rhoads", email: "krhoads@spi-co.com", phone: "856-541-5806" }, { role: "Sales Rep", name: "Xavier Runcie", email: "xruncie@spi-co.com", phone: "856-541-5806" }, { role: "Sales Rep", name: "Greg Viola", email: "gviola@spi-co.com", phone: "856-796-0742" }], notes: ["SPI tends to keep good stock on many of the standard items that we buy from K-Flex good backup.", "Can deliver in SPI truck"], freightInfo: "**($750)**" },
    TEXTRU: { name: "TEX-TRUDE, LP", contacts: [{ role: "Sales Manager", name: "Linda Callas", email: "lcallas@tex-trude.com", phone: "713-481-3410" }, { role: "Shipping", name: "Amy Pendergrass", email: "apendergrass@tex-trude.com", phone: "713-481-3411" }], notes: ["Small shipments need to go Fed-EX they will not ship UPS.", "May be best to call Linda when in need of anything.", "Truckloads—35 cartons (not $35K)"], freightInfo: "**(Prefer truckloads, no freight paid.)**" },
    PRISOU: { name: "PRIME SOURCE", contacts: [{ role: "Main Rep", name: "Tom Flemming", email: "flemingt@primesourcebp.com", phone: "(800) 488-5517" }, { role: "Inside Rep", name: "Alyssa Green", email: "greenal@primesourcebp.com", phone: "800-676-7777 EXT: 52010" }], notes: ["We as FSI does not do a ton of business with prime source. Typically either certain nails and drywall screws. Possibly 3M products but will need to two step.", "Both Tom and Alyssa are both very helpful at trying to get you there best answer.", "Also apart of net plus *."], freightInfo: "**($750)**" },
    HAWFAS: { name: "HAWK FASTENER SERVICES, L.L.C.", contacts: [], notes: [], freightInfo: "**(N/A)**" },
    EDSMAN: { name: "EDSON MANUFACTURING INC", contacts: [], notes: [], freightInfo: "**($2,000)**" },
    PECCOR: { name: "PECORA CORPORATION", contacts: [], notes: [], freightInfo: "**($12,500)**" },
    CONPRO: { name: "DAP PRODUCTS INC.", contacts: [], notes: [], freightInfo: "**($5,000)**" },
    STAEXT: { name: "STAR EXTRUDED SHAPES, INC.", contacts: [], notes: [], freightInfo: "**(N/A)**" },
    FOMPRO: { name: "ICP ADHESIVES & SEALANTS INC", contacts: [], notes: [], freightInfo: "**(1 Pallet)**" },
    LELAND: { name: "LELAND INDUSTRIES, INC.", contacts: [], notes: [], freightInfo: "**(N/A)**" },
    KANCOR: { name: "KANEBRIDGE CORP.", contacts: [], notes: [], freightInfo: "**(N/A)**" },
    FORFAS: { name: "FORD FASTENERS, INC.", contacts: [], notes: [], freightInfo: "**($2,000)**" },
    MILTOO: { name: "MILWAUKEE ELECTRIC TOOL CORP", contacts: [], notes: [], freightInfo: "**($750)**" },
    TANTEC: { name: "TANGENT TECHNOLOGIES, LLC", contacts: [], notes: [], freightInfo: "**(N/A)**" },
    IOWPLA: { name: "PLASTIC RECYCLING OF IOWA FALLS INC", contacts: [], notes: [], freightInfo: "**(N/A)**" },
    CARCCW: { name: "CARLISLE CCW", contacts: [], notes: ["$35,000 truck load pricing"], freightInfo: "**(N/A)**" },
    EPSPLA: { name: "ENGINEERED PLASTICS SYSTEMS", contacts: [], notes: [], freightInfo: "**(N/A)**" },
    CLEFOR: { name: "CLEVELAND CITY FORGE", contacts: [], notes: [], freightInfo: "**(N/A)**" },
    STRSER: { name: "NEFCO CORPORATION", contacts: [], notes: ["Can deliver in NEFCO truck"], freightInfo: "**(N/A)**" },
    MFMBUI: { name: "MFM BUILDING PRODUCTS CORP.", contacts: [], notes: ["Prefer stock orders of 35K"], freightInfo: "**(1 pallet)**" },
    JLFOAM: { name: "J & K FOAM FABRICATING, INC.", contacts: [], notes: [], freightInfo: "**(N/A)**" },
    INTUSA: { name: "INTERCORP USA", contacts: [], notes: [], freightInfo: "**(N/A)**" },
    EJOFAS: { name: "EJOT FASTENING SYSTEMS LP", contacts: [], notes: [], freightInfo: "**($2,500)**" },
    GALIND: { name: "TRU-CUT", contacts: [], notes: [], freightInfo: "**($1,500)**" },
    PANAME: { name: "PAN AMERICAN SCREW LLC - 30", contacts: [], notes: [], freightInfo: "**(N/A)**" },
    TENRYU: { name: "TENRYU", contacts: [], notes: [], freightInfo: "**($750)**" },
    MANPRO: { name: "MANUS PRODUCTS", contacts: [], notes: [], freightInfo: "**(N/A)**" },
    EMPIND: { name: "EMPIRE INDUSTRIES", contacts: [], notes: [], freightInfo: "**($2,000)**" },
    SPETEC: { name: "SPECIFIED TECHNOLOGIES, INC.", contacts: [], notes: [], freightInfo: "**($5,000)**" },
    KFLEX: { name: "K-FLEX USA", contacts: [], notes: [], freightInfo: "**(30 cartons)**" },
    STEFAS: { name: "STELFAST INC.", contacts: [], notes: [], freightInfo: "**($1,500)**" }
};


// --- Data Sanitization & Mapping ---
const lotMapping = { item: ['Item', 'item'], description: ['Description', 'description'], warehouse: ['WH', 'wh', 'Warehouse'], location: ['Location', 'location'], onHand: ['On Hand', 'onHand'], committed: ['Committed', 'committed'], available: ['Available', 'available'], vendor: ['Vendor', 'vendor'], unitCost: ['Unit Loaded Cost', 'Avg Cost', 'unitCost'] };
const itemsMapping = { item: ['Item', 'item'], description: ['Description', 'description'], rawUnitCost: ['Unit Loaded Cost', 'Avg Cost', 'unitCost'], packSize: ['Pack Size', 'packSize'], primaryVendor: ['Primary Vendor', 'primaryVendor'], category: ['Categories', 'Item Category', 'category'], rpl: ['RPL', 'rpl'], vendorCode: ['Vendor Code', 'vendorCode'] };
const usageMapping = { item: ['Item', 'item'], warehouse: ['WH', 'wh', 'Warehouse'], monthlyAvg: ['MO Avg', 'monthlyAvg'], min: ['Min', 'min'], max: ['Max', 'max'] };
const poMapping = { po: ['PO', 'po'], vendorName: ['Vendor Name', 'vendorName'], warehouse: ['WH', 'wh', 'Warehouse'], ordDate: ['Ord Date', 'ordDate'], shipDate: ['Ship Date', 'shipDate'], status: ['Status', 'status'], openTotal: ['Open Total', 'openTotal'], item: ['Item', 'item'], openQty: ['Open', 'open'] };
const salesMapping = { orderDate: ['Order Date'], wantedDate: ['Wanted Date'], warehouse: ['WH'], order: ['Order'], customerName: ['Customer Name'], item: ['Item'], description: ['Description'], qty: ['Qty'] };
const vendorsMapping = { vendorCode: ['Vendor Code', 'Vendor'], vendorName: ['Vendor Name', 'Name'] };

const allMappings = { lot: lotMapping, items: itemsMapping, usage: usageMapping, po: poMapping, sales: salesMapping, vendors: vendorsMapping };

const sanitizeRow = (row: any, mapping: any) => {
    const sanitized: { [key: string]: any } = {};
    const headerMap = new Map<string, string>();
    for (const key of Object.keys(row)) { headerMap.set(String(key).trim().toLowerCase(), key); }
    for (const key in mapping) {
        const possibleHeaders = mapping[key];
        let value: any = null;
        for (const header of possibleHeaders) {
            const normalizedHeader = String(header).trim().toLowerCase();
            const originalHeader = headerMap.get(normalizedHeader);
            if (originalHeader && row[originalHeader] !== undefined && row[originalHeader] !== null) { value = row[originalHeader]; break; }
        }
        sanitized[key] = value;
    }
    return sanitized;
};

const sanitizeData = (data: any[], type: string) => {
    const mappings: { [key: string]: any } = { lot: lotMapping, items: itemsMapping, usage: usageMapping, po: poMapping, sales: salesMapping, vendors: vendorsMapping };
    const mapping = mappings[type];
    if (!mapping) return data;
    const sanitizedRows = data.map(row => sanitizeRow(row, mapping));

    // Post-sanitization type conversion
    if (type === 'lot') {
        return sanitizedRows.map(r => ({ ...r, onHand: toNumber(r.onHand), committed: toNumber(r.committed), available: toNumber(r.available), unitCost: toNumber(r.unitCost) })) as Lot[];
    }
    if (type === 'items') {
        return sanitizedRows.map(r => ({ ...r, rawUnitCost: toNumber(r.rawUnitCost), packSize: toNumber(r.packSize) })) as Item[];
    }
    // Add other type conversions as needed

    return sanitizedRows;
};

// --- Helper Hook for Sorting ---
// FIX: Made the useSortableData hook generic to preserve type information.
const useSortableData = <T extends Record<string, any>>(items: T[], config: { key: string; direction: string; } | null = null) => {
    const [sortConfig, setSortConfig] = useState<{ key: string; direction: string; } | null>(config);

    const sortedItems = useMemo(() => {
        if (!items) return [];
        let sortableItems = [...items];
        if (sortConfig !== null) {
            sortableItems.sort((a, b) => {
                const valA = a[sortConfig.key];
                const valB = b[sortConfig.key];

                const aIsNull = valA == null;
                const bIsNull = valB == null;
                if (aIsNull && bIsNull) return 0;
                if (aIsNull) return 1;
                if (bIsNull) return -1;
                
                const strippedA = String(valA).replace(/[$,]/g, '').trim();
                const strippedB = String(valB).replace(/[$,]/g, '').trim();

                const numA = Number(strippedA);
                const numB = Number(strippedB);

                const aIsNum = strippedA !== '' && !isNaN(numA) && isFinite(numA);
                const bIsNum = strippedB !== '' && !isNaN(numB) && isFinite(numB);

                let comparison = 0;
                if (aIsNum && bIsNum) {
                    if (numA < numB) comparison = -1;
                    else if (numA > numB) comparison = 1;
                } else {
                    comparison = String(valA).localeCompare(String(valB), undefined, { numeric: true, sensitivity: 'base' });
                }

                return sortConfig.direction === 'ascending' ? comparison : -comparison;
            });
        }
        return sortableItems;
    }, [items, sortConfig]);

    const requestSort = (key: string) => {
        let direction = 'ascending';
        if (sortConfig && sortConfig.key === key && sortConfig.direction === 'ascending') {
            direction = 'descending';
        }
        setSortConfig({ key, direction });
    };

    return { items: sortedItems, requestSort, sortConfig };
};


// --- UI Components ---
const LoadingSpinner = ({ message }: { message: string }) => (
    <div className="fixed inset-0 bg-background/80 backdrop-blur-sm flex flex-col items-center justify-center z-50">
        <Loader className="w-12 h-12 text-primary animate-spin" />
        <p className="mt-4 text-lg text-foreground font-medium">{message}</p>
    </div>
);

const KpiCard = ({ title, value, icon: Icon, color }: { title: string, value: string | number, icon: React.ElementType, color: string }) => {
    const colorClasses: { [key: string]: string } = {
        blue: 'text-blue-500', purple: 'text-purple-500', red: 'text-red-500',
        green: 'text-green-500', yellow: 'text-yellow-500', indigo: 'text-indigo-500'
    };
    const bgClasses: { [key: string]: string } = {
        blue: 'bg-blue-100 dark:bg-blue-900/20', purple: 'bg-purple-100 dark:bg-purple-900/20', red: 'bg-red-100 dark:bg-red-900/20',
        green: 'bg-green-100 dark:bg-green-900/20', yellow: 'bg-yellow-100 dark:bg-yellow-900/20', indigo: 'bg-indigo-100 dark:bg-indigo-900/20'
    };
    return (
        <div className="bg-card rounded-xl shadow-sm p-5 border border-border">
             <div className="flex items-center justify-between">
                <p className="text-sm font-medium text-muted-foreground">{title}</p>
                 <div className={`w-8 h-8 rounded-full flex items-center justify-center ${bgClasses[color]}`}>
                     <Icon className={`w-5 h-5 ${colorClasses[color]}`} />
                </div>
            </div>
            <p className="text-2xl font-bold text-foreground mt-2">{value}</p>
        </div>
    );
};

const KpiGrid = ({ kpis }: { kpis: any }) => (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
        <KpiCard title="Inventory Value" value={`$${kpis.totalValue.toLocaleString('en-US', { maximumFractionDigits: 0 })}`} icon={DollarSign} color="blue" />
        <KpiCard title="Total SKUs" value={kpis.totalSkus.toLocaleString()} icon={Package} color="purple" />
        <KpiCard title="Needs Reorder" value={kpis.lowStockItems} icon={AlertTriangle} color="red" />
        <KpiCard title="Open POs" value={kpis.openPOsCount} icon={FileText} color="green" />
        <KpiCard title="Open PO Value" value={`$${kpis.openPOValue.toLocaleString('en-US', { maximumFractionDigits: 0 })}`} icon={DollarSign} color="yellow" />
        <KpiCard title="Active Vendors" value={kpis.activeVendors} icon={Users} color="indigo" />
    </div>
);

interface SortableHeaderCellProps {
    column: { key: string; label: string; sortable: boolean; classes?: string; };
    sortConfig: { key: string; direction: string; } | null;
    requestSort: (key: string) => void;
}

const SortableHeaderCell: React.FC<SortableHeaderCellProps> = ({ column, sortConfig, requestSort }) => {
    const isSorted = sortConfig?.key === column.key;
    const Icon = isSorted ? (sortConfig.direction === 'ascending' ? ChevronUp : ChevronDown) : ArrowUpDown;
    const iconColor = isSorted ? 'text-primary' : 'text-muted-foreground/50';

    return (
        <th className={`table-header ${column.classes || ''}`}>
            {column.sortable ? (
                <button
                    onClick={() => requestSort(column.key)}
                    className={`flex items-center gap-1 w-full group ${column.classes?.includes('text-right') ? 'justify-end' : column.classes?.includes('text-center') ? 'justify-center' : 'justify-start'}`}
                >
                    {column.label}
                    <Icon size={14} className={`${iconColor} group-hover:text-muted-foreground`} />
                </button>
            ) : (
                 <div className={`flex items-center gap-1 ${column.classes?.includes('text-right') ? 'justify-end' : column.classes?.includes('text-center') ? 'justify-center' : 'justify-start'}`}>{column.label}</div>
            )}
        </th>
    );
};

const WarehouseSelector = ({ selected, onChange }: { selected: string, onChange: (value: string) => void }) => (
    <select value={selected} onChange={(e) => onChange(e.target.value)} className="px-3 py-2 border border-input rounded-md text-sm bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-ring w-full">
        <option value="all">All Warehouses</option> <option value="PA">West Chester (PA)</option> <option value="TX">Corsicana (TX)</option> <option value="NE">La Vista (NE)</option>
    </select>
);

const SearchBar = ({ term, onSearch, tab }: { term: string, onSearch: (value: string) => void, tab: string }) => {
    if (['tools', 'dashboard', 'anomalies'].includes(tab)) return null;
    let placeholder = "Search items, descriptions, vendors...";
    if (tab === 'orders') placeholder = "Search by PO#, Vendor...";
    if (tab === 'sales') placeholder = "Search by SO#, Customer, Item...";
    if (tab === 'vendors') placeholder = "Search by Vendor Name or Code...";

    return (
        <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground" />
            <input type="text" placeholder={placeholder} value={term} onChange={(e) => onSearch(e.target.value)} className="w-full pl-10 pr-4 py-2 border border-input rounded-lg focus:outline-none focus:ring-2 focus:ring-ring bg-background text-foreground" />
        </div>
    );
};

const FileUploadBox = (props: { type: string, title: string, description: string, icon: React.ElementType, onUpload: (file: File, type: string) => void, fileInfo: any, disabled: boolean }) => {
    const { type, title, description, icon: Icon, onUpload, fileInfo, disabled } = props;
    return (
        <div className={`border-2 border-dashed rounded-lg p-4 text-center transition-colors ${fileInfo ? 'border-green-400 bg-green-500/10' : 'border-border'} ${!disabled && 'hover:border-primary'} ${disabled ? 'opacity-60' : ''}`}>
            <Icon className="mx-auto h-10 w-10 text-muted-foreground" />
            <p className="mt-2 text-sm font-medium text-foreground">{title}</p>
            <p className="mt-1 text-xs text-muted-foreground">{description}</p>
            <input type="file" accept=".csv" onChange={(e) => e.target.files && e.target.files[0] && onUpload(e.target.files[0], type)} className="hidden" id={`${type}-upload`} disabled={disabled} />
            <label htmlFor={`${type}-upload`} className={`mt-3 inline-flex items-center px-3 py-1.5 border border-transparent text-xs font-medium rounded-md text-primary-foreground ${disabled ? 'bg-muted-foreground cursor-not-allowed' : 'bg-primary hover:bg-primary/90 cursor-pointer'}`}>
                <Upload className="w-4 h-4 mr-2" /> Choose File
            </label>
            {fileInfo && (<div className="mt-2 text-xs text-success truncate" title={fileInfo.name}> ✓ {fileInfo.name} ({fileInfo.count}) </div>)}
        </div>
    );
};

const UploadTab = ({ handleFileUpload, filesLoaded, papaLoaded, handleMassUpload }: { handleFileUpload: any, filesLoaded: any, papaLoaded: boolean, handleMassUpload: any }) => (
    <div className="max-w-6xl mx-auto py-8">
        <div className="bg-blue-500/10 border border-blue-500/20 rounded-lg p-4 mb-8">
            <div className="flex items-start">
                <AlertCircle className="w-5 h-5 text-blue-400 mr-3 mt-1 flex-shrink-0" />
                <div>
                    <p className="text-sm text-blue-300 font-medium mb-2">Instructions for Uploading FSI Files:</p>
                    <ul className="text-sm text-blue-400 space-y-1 list-disc list-inside">
                        <li><strong>Recommended:</strong> Use the "Upload Multiple Files" button to select all your CSVs at once.</li>
                        <li><strong>Required:</strong> You must upload at least the "Lot CSV" and "Usage Report" for the dashboard to work.</li>
                        <li><strong>For Best Results:</strong> Upload all available reports, especially the new "Vendors Report", for the most accurate data.</li>
                    </ul>
                </div>
            </div>
        </div>
        {!papaLoaded && (<div className="text-center p-4 text-yellow-300 bg-yellow-500/10 rounded-md"> Initializing data parser... </div>)}
        <div className="text-center mb-8">
            <input type="file" multiple accept=".csv" onChange={(e) => e.target.files && handleMassUpload(e.target.files)} id="mass-upload" className="hidden" disabled={!papaLoaded} />
            <label htmlFor="mass-upload" className={`inline-flex items-center gap-2 px-6 py-3 border border-transparent text-base font-medium rounded-md shadow-sm text-primary-foreground ${!papaLoaded ? 'bg-muted-foreground cursor-not-allowed' : 'bg-primary hover:bg-primary/90 cursor-pointer'}`}>
                <Files size={20} /> Upload Multiple Files (Recommended)
            </label>
            <p className="text-xs text-muted-foreground mt-2">Select all your CSV reports at once. The app will identify them automatically.</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 mt-4">
            <FileUploadBox type="lot" title="Lot CSV" description="WH Inventory & Unit Costs" icon={Package} onUpload={handleFileUpload} fileInfo={filesLoaded.lot} disabled={!papaLoaded} />
            <FileUploadBox type="usage" title="Usage Report" description="Monthly History" icon={BarChart} onUpload={handleFileUpload} fileInfo={filesLoaded.usage} disabled={!papaLoaded} />
            <FileUploadBox type="items" title="Items Report" description="Costs, Vendors, & Pack Size" icon={FileText} onUpload={handleFileUpload} fileInfo={filesLoaded.items} disabled={!papaLoaded} />
            <FileUploadBox type="po" title="Purchasing History" description="Open & Closed POs" icon={Truck} onUpload={handleFileUpload} fileInfo={filesLoaded.po} disabled={!papaLoaded} />
            <FileUploadBox type="sales" title="Sales Orders" description="Open Sales Orders" icon={Users} onUpload={handleFileUpload} fileInfo={filesLoaded.sales} disabled={!papaLoaded} />
            <FileUploadBox type="vendors" title="Vendors Report" description="Vendor Codes & Names" icon={Users} onUpload={handleFileUpload} fileInfo={filesLoaded.vendors} disabled={!papaLoaded} />
        </div>
    </div>
);

const InventoryTab = ({ inventory, calculateReorderQty, callGeminiAPI, velocityAnalysis, anomalies, showNotification, salesData }: { inventory: MergedInventoryItem[], calculateReorderQty: any, callGeminiAPI: any, velocityAnalysis: VelocityAnalysis[], anomalies: AnomalyResult[], showNotification: any, salesData: SalesOrder[] }) => {
    const [viewMode, setViewMode] = useState('item');
    const [quickFilter, setQuickFilter] = useState('all');
    const velocityMap = useMemo(() => new Map(velocityAnalysis.map(v => [v.item, v])), [velocityAnalysis]);

    const filteredInventory = useMemo(() => {
        let result = inventory;
        if (quickFilter === 'low') return result.filter(i => calculateReorderQty(i).needsReorder);
        if (quickFilter === 'over') return result.filter(i => i.available > (i.monthlyAvg || 0) * 6);
        if (quickFilter === 'dead') return result.filter(i => velocityMap.get(i.item)?.velocity === 'dead');
        return result;
    }, [inventory, quickFilter, calculateReorderQty, velocityMap]);

    const handleExport = () => {
        const csv = exportInventoryReport(inventory, velocityAnalysis, anomalies);
        if (csv) {
            const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
            const link = document.createElement("a");
            link.setAttribute("href", URL.createObjectURL(blob));
            link.setAttribute("download", `FSI_Inventory_Report_${new Date().toISOString().split('T')[0]}.csv`);
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            showNotification('Full inventory report exported.');
        } else {
            showNotification('Could not generate export.', 'error');
        }
    };

    return (
        <div>
            <div className="flex justify-between items-center mb-4 flex-wrap gap-4">
                <div className="flex gap-1 bg-secondary p-1 rounded-lg">
                    <ViewModeButton id="item" label="Item View" icon={Eye} active={viewMode} setter={setViewMode} />
                    <ViewModeButton id="warehouse" label="Warehouse View" icon={Warehouse} active={viewMode} setter={setViewMode} />
                    <ViewModeButton id="category" label="Category View" icon={LayoutGrid} active={viewMode} setter={setViewMode} />
                </div>
                 <div className="flex gap-2 items-center">
                    <div className="flex gap-2 border-r border-border pr-2 mr-2">
                        <QuickFilterButton id="all" label="All" active={quickFilter} setter={setQuickFilter} />
                        <QuickFilterButton id="low" label="Low Stock" active={quickFilter} setter={setQuickFilter} />
                        <QuickFilterButton id="over" label="Overstock" active={quickFilter} setter={setQuickFilter} />
                        <QuickFilterButton id="dead" label="Dead Stock" active={quickFilter} setter={setQuickFilter} />
                    </div>
                    <button onClick={handleExport} className="action-button bg-green-600 hover:bg-green-700 text-white text-sm"><Download size={16}/> Export Full Report</button>
                </div>
            </div>
            {viewMode === 'item' && <ItemView inventory={filteredInventory} calculateReorderQty={calculateReorderQty} callGeminiAPI={callGeminiAPI} velocityMap={velocityMap} salesData={salesData} />}
            {viewMode === 'warehouse' && <WarehouseView inventory={inventory} calculateReorderQty={calculateReorderQty} />}
            {viewMode === 'category' && <CategoryView inventory={inventory} calculateReorderQty={calculateReorderQty} />}
        </div>
    );
};

const ViewModeButton = ({ id, label, icon: Icon, active, setter }: { id: string, label: string, icon: React.ElementType, active: string, setter: (id: string) => void }) => (
    <button onClick={() => setter(id)} className={`px-3 py-1.5 text-sm font-medium flex items-center gap-2 rounded-md transition-colors ${active === id ? 'bg-card text-primary shadow-sm' : 'text-muted-foreground hover:bg-card/80 hover:text-foreground'}`}>
        <Icon size={16} /> {label}
    </button>
);

const QuickFilterButton = ({ id, label, active, setter }: { id: string, label: string, active: string, setter: (id: string) => void }) => (
    <button onClick={() => setter(id)} className={`px-3 py-1.5 text-xs font-semibold rounded-full transition-colors ${active === id ? 'bg-primary text-primary-foreground' : 'bg-secondary text-foreground hover:bg-muted'}`}>
        {label}
    </button>
);

const ItemView = ({ inventory, calculateReorderQty, callGeminiAPI, velocityMap, salesData }: { inventory: MergedInventoryItem[], calculateReorderQty: any, callGeminiAPI: any, velocityMap: Map<string, VelocityAnalysis>, salesData: SalesOrder[] }) => {
    const [currentPage, setCurrentPage] = useState(1);
    const [expandedRows, setExpandedRows] = useState(new Set<string>());
    const ITEMS_PER_PAGE = 25;
    const [analysisResult, setAnalysisResult] = useState("");
    const [isAnalyzing, setIsAnalyzing] = useState(false);

    const salesOrdersByItemAndWarehouse = useMemo(() => {
        const map = new Map<string, SalesOrder[]>();
        salesData.forEach(so => {
            const key = `${so.item}-${so.warehouse}`;
            if (!map.has(key)) {
                map.set(key, []);
            }
            map.get(key)!.push(so);
        });
        return map;
    }, [salesData]);

    const enrichedInventory = useMemo(() => inventory.map(item => {
        const velocityInfo = velocityMap.get(item.item);
        return { ...item, classification: velocityInfo?.classification || 'Z', velocity: velocityInfo?.velocity || null };
    }), [inventory, velocityMap]);

    const { items: sortedInventory, requestSort, sortConfig } = useSortableData(enrichedInventory, { key: 'inventoryValue', direction: 'descending' });
    
    useEffect(() => setCurrentPage(1), [inventory]);

    const handleAnalysis = async () => {
        setIsAnalyzing(true); setAnalysisResult("");
        const topValueItems = [...inventory].sort((a, b) => b.inventoryValue - a.inventoryValue).slice(0, 5);
        const lowSupplyItems = inventory.filter(i => calculateReorderQty(i).daysOfSupply < 15);
        const prompt = `You are an expert inventory analyst for FSI. Analyze the following summary and provide a brief, actionable, bulleted analysis (3-4 points max). Highlight risks (low stock) or opportunities (overstock).\n\n- Total Items: ${new Set(inventory.map(i => i.item)).size}\n- Total Value: $${inventory.reduce((sum, i) => sum + i.inventoryValue, 0).toLocaleString()}\n- Top 5 Items by Value: ${topValueItems.map(i => `${i.item} ($${i.inventoryValue.toLocaleString()})`).join(', ')}\n- Critical Low Stock (<15 days): ${lowSupplyItems.length > 0 ? lowSupplyItems.map(i => i.item).join(', ') : 'None'}`;
        const result = await callGeminiAPI(prompt);
        setAnalysisResult(result); setIsAnalyzing(false);
    };

    const paginatedInventory = sortedInventory.slice((currentPage - 1) * ITEMS_PER_PAGE, currentPage * ITEMS_PER_PAGE);
    const totalPages = Math.ceil(sortedInventory.length / ITEMS_PER_PAGE);
    const toggleRowExpansion = (id: string) => { const newExpanded = new Set(expandedRows); if (newExpanded.has(id)) newExpanded.delete(id); else newExpanded.add(id); setExpandedRows(newExpanded); };

    const columns = [
        { key: 'item', label: 'Item', sortable: true }, { key: 'description', label: 'Description', sortable: true },
        { key: 'warehouse', label: 'WH', sortable: true, classes: "text-center" }, { key: 'available', label: 'Available', sortable: true, classes: "text-right" },
        { key: 'classification', label: 'ABC', sortable: true, classes: "text-center" }, { key: 'velocity', label: 'Velocity', sortable: true, classes: "text-center" },
        { key: 'stockLevel', label: 'Stock Level', sortable: false }, { key: 'status', label: 'Status', sortable: false, classes: "text-center" }, { key: 'details', label: 'Details', sortable: false, classes: "text-center" }
    ];

    if (inventory.length === 0) return <div className="text-center p-8 text-muted-foreground">No inventory data matches your search.</div>

    return (
        <div>
            <div className="flex justify-end mb-4">
                <button onClick={handleAnalysis} disabled={isAnalyzing} className="action-button bg-purple-600 hover:bg-purple-700 text-white disabled:bg-purple-400">
                    {isAnalyzing ? <Loader size={16} className="animate-spin" /> : '✨'} Analyze Current View
                </button>
            </div>
            {analysisResult && (
                <div className="mb-4 p-4 border border-border rounded-lg bg-secondary">
                    <h4 className="font-bold text-foreground mb-2">Inventory Analysis ✨</h4>
                    <div className="prose prose-sm max-w-none text-muted-foreground" dangerouslySetInnerHTML={{ __html: analysisResult.replace(/\n/g, '<br />') }} />
                </div>
            )}
            <div className="overflow-x-auto border border-border rounded-lg">
                <table className="w-full text-sm">
                    <thead className="bg-secondary">
                        <tr>{columns.map(col => (<SortableHeaderCell key={col.key} column={col} sortConfig={sortConfig} requestSort={requestSort} />))}</tr>
                    </thead>
                    <tbody>
                        {paginatedInventory.map(item => {
                            const reorderInfo = calculateReorderQty(item);
                            const isExpanded = expandedRows.has(item.id);
                            const committedSOs = salesOrdersByItemAndWarehouse.get(`${item.item}-${item.warehouse}`) || [];
                            return (
                                <React.Fragment key={item.id}>
                                    <tr className="border-b border-border hover:bg-muted/50">
                                        <td className="table-cell font-medium text-foreground">{item.item}</td>
                                        <td className="table-cell max-w-xs truncate" title={item.description ?? ''}>{item.description}</td>
                                        <td className="table-cell text-center">{item.warehouse}</td>
                                        <td className="table-cell text-right font-bold">{item.available?.toLocaleString()}</td>
                                        <td className="table-cell text-center"><span className={`font-bold text-lg ${item.classification === 'A' ? 'text-red-500' : item.classification === 'B' ? 'text-yellow-500' : 'text-gray-400'}`}>{item.classification}</span></td>
                                        <td className="table-cell text-center"><VelocityBadge velocity={item.velocity} /></td>
                                        <td className="table-cell w-32"><StockLevelBar item={item} reorderInfo={reorderInfo} /></td>
                                        <td className="table-cell text-center"><StatusBadge reorderInfo={reorderInfo} item={item} /></td>
                                        <td className="table-cell text-center"><button onClick={() => toggleRowExpansion(item.id)} className="text-muted-foreground hover:text-primary">{isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}</button></td>
                                    </tr>
                                    {isExpanded && (
                                        <tr>
                                            <td colSpan={columns.length} className="p-0 bg-secondary/80">
                                                <div className="p-3 grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-x-4 gap-y-2 text-xs">
                                                    <DetailItem label="Vendor" value={item.vendor || 'N/A'} />
                                                    <DetailItem label="Location(s)" value={item.location || 'N/A'} />
                                                    <DetailItem label="On Hand" value={item.onHand?.toLocaleString()} />
                                                    <DetailItem label="Committed" value={item.committed?.toLocaleString()} />
                                                    <DetailItem label="Reorder Point" value={reorderInfo.reorderPoint.toFixed(0)} highlight={true} />
                                                    <DetailItem label="Target Stock" value={reorderInfo.targetStock.toFixed(0)} highlight={true} />
                                                    <DetailItem label="Unit Cost" value={`$${item.unitCost?.toFixed(3)}`} />
                                                    <DetailItem label="Inv. Value" value={`$${item.inventoryValue?.toLocaleString(undefined, { minimumFractionDigits: 2 })}`} />
                                                </div>
                                                {item.committed > 0 && committedSOs.length > 0 && (
                                                    <div className="p-3 border-t border-border">
                                                        <h5 className="font-bold text-xs mb-2 text-foreground">Committed Sales Orders</h5>
                                                        <div className="max-h-24 overflow-y-auto text-xs space-y-1">
                                                            {committedSOs.map(so => (
                                                                <div key={so.order} className="grid grid-cols-3 gap-2">
                                                                    <span>SO#: <span className="font-medium">{so.order}</span></span>
                                                                    <span>Qty: <span className="font-medium">{so.qty}</span></span>
                                                                    <span>Wanted: <span className="font-medium">{so.wantedDate}</span></span>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    </div>
                                                )}
                                            </td>
                                        </tr>
                                    )}
                                </React.Fragment>
                            );
                        })}
                    </tbody>
                </table>
            </div>
            <Pagination currentPage={currentPage} totalPages={totalPages} onPageChange={setCurrentPage} totalItems={sortedInventory.length} itemsPerPage={ITEMS_PER_PAGE} />
        </div>
    );
};

const StockLevelBar = ({ item, reorderInfo }: { item: MergedInventoryItem, reorderInfo: any }) => {
    const { reorderPoint, targetStock } = reorderInfo;
    const max = Math.max(item.available, targetStock, reorderPoint, item.max || 0) * 1.2;
    if (max === 0) return <div className="h-4 bg-gray-200 rounded-full" />;
    const availablePercent = (item.available / max) * 100;
    const reorderPercent = (reorderPoint / max) * 100;
    let color = 'bg-green-500';
    if (item.available <= reorderPoint) color = 'bg-red-500';
    else if (item.available <= reorderPoint * 1.25) color = 'bg-yellow-500';
    return (
        <div className="w-full bg-muted rounded-full h-4 relative" title={`Available: ${item.available}\nReorder Point: ${reorderPoint.toFixed(0)}`}>
            <div className={`h-4 rounded-full ${color}`} style={{ width: `${availablePercent}%` }}></div>
            <div className="absolute top-0 h-4 border-r-2 border-red-400" style={{ left: `${reorderPercent}%` }}></div>
        </div>
    );
};

const WarehouseView = ({ inventory, calculateReorderQty }: { inventory: MergedInventoryItem[], calculateReorderQty: any }) => {
    const summary = useMemo(() => {
        const data: { [key: string]: any } = { PA: { value: 0, skus: 0, low: 0, over: 0 }, TX: { value: 0, skus: 0, low: 0, over: 0 }, NE: { value: 0, skus: 0, low: 0, over: 0 } };
        inventory.forEach(item => {
            if (!data[item.warehouse]) return;
            data[item.warehouse].value += item.inventoryValue; data[item.warehouse].skus += 1;
            if (calculateReorderQty(item).needsReorder) data[item.warehouse].low += 1;
            if (item.available > (item.monthlyAvg || 0) * 6) data[item.warehouse].over += 1;
        });
        return Object.entries(data);
    }, [inventory, calculateReorderQty]);
    return (<div className="grid grid-cols-1 md:grid-cols-3 gap-6">{summary.map(([wh, data]) => (<div key={wh} className="border border-border rounded-lg p-4 bg-card"><h3 className="font-bold text-lg text-foreground">{wh === 'PA' ? 'West Chester (PA)' : wh === 'TX' ? 'Corsicana (TX)' : 'La Vista (NE)'}</h3><div className="mt-4 space-y-2 text-sm"><SummaryRow label="Total Inventory Value" value={`$${data.value.toLocaleString(undefined, { maximumFractionDigits: 0 })}`} /><SummaryRow label="Unique SKUs" value={data.skus.toLocaleString()} /><SummaryRow label="Low Stock Items" value={data.low.toLocaleString()} color="text-red-500" /><SummaryRow label="Overstocked Items" value={data.over.toLocaleString()} color="text-yellow-500" /></div></div>))}</div>);
};

const CategoryView = ({ inventory, calculateReorderQty }: { inventory: MergedInventoryItem[], calculateReorderQty: any }) => {
    const summary = useMemo(() => {
        const data: { [key: string]: any } = {};
        inventory.forEach(item => {
            const category = item.category || 'Uncategorized';
            if (!data[category]) data[category] = { value: 0, skus: 0, low: 0, over: 0, items: [] };
            data[category].value += item.inventoryValue; data[category].skus += 1;
            if (calculateReorderQty(item).needsReorder) data[category].low += 1;
            if (item.available > (item.monthlyAvg || 0) * 6) data[category].over += 1;
            data[category].items.push(item.item);
        });
        return Object.entries(data).sort((a, b) => b[1].value - a[1].value);
    }, [inventory, calculateReorderQty]);
    return (<div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">{summary.map(([cat, data]) => (<div key={cat} className="border border-border rounded-lg p-4 bg-card"><h3 className="font-bold text-md truncate" title={cat}>{cat}</h3><div className="mt-4 space-y-2 text-sm"><SummaryRow label="Total Inventory Value" value={`$${data.value.toLocaleString(undefined, { maximumFractionDigits: 0 })}`} /><SummaryRow label="Unique SKUs" value={data.skus.toLocaleString()} /><SummaryRow label="Low Stock Items" value={data.low.toLocaleString()} color="text-red-500" /><SummaryRow label="Overstocked Items" value={data.over.toLocaleString()} color="text-yellow-500" /></div></div>))}</div>);
}

const SummaryRow = ({ label, value, color = 'text-foreground' }: { label: string, value: string | number, color?: string }) => (<div className="flex justify-between"><span className="text-muted-foreground">{label}</span><span className={`font-medium ${color}`}>{value}</span></div>)

const parseFreightGoal = (freightInfo: string): number => {
    if (!freightInfo) return 0;
    const match = freightInfo.match(/\(\$?([\d,.]+)\)/);
    if (match && match[1]) return parseFloat(match[1].replace(/,/g, ''));
    const dollarMatch = freightInfo.match(/\$?([\d,.]+)/);
    if (dollarMatch && dollarMatch[1]) return parseFloat(dollarMatch[1].replace(/,/g, ''));
    return 0;
};

const FreightProgressBar = ({ value, goal }: { value: number, goal: number }) => {
    if (goal <= 0) return null;
    const percentage = Math.min((value / goal) * 100, 100);
    let colorClass = 'bg-red-500';
    if (percentage >= 100) colorClass = 'bg-green-500';
    else if (percentage > 50) colorClass = 'bg-yellow-500';
    return (<div className="w-full bg-muted rounded-full h-2 mt-1" title={`${percentage.toFixed(0)}% to freight goal`}><div className={`${colorClass} h-2 rounded-full`} style={{ width: `${percentage}%` }}></div></div>);
};

const ReorderWorksheet = ({ smartReorderSuggestions, mergedInventory, showNotification, callGeminiAPI, copyToClipboard, searchTerm, selectedWarehouse }: { smartReorderSuggestions: SmartReorderSuggestion[], mergedInventory: MergedInventoryItem[], showNotification: any, callGeminiAPI: any, copyToClipboard: any, searchTerm: string, selectedWarehouse: string }) => {
    const [editedQuantities, setEditedQuantities] = useState<{ [key: string]: number }>({});
    const [draftingVendor, setDraftingVendor] = useState<string | null>(null);
    const [emailDraft, setEmailDraft] = useState("");
    const [expandedRows, setExpandedRows] = useState(new Set<string>());

    const toggleRowExpansion = (id: string) => {
        const newExpanded = new Set(expandedRows);
        if (newExpanded.has(id)) newExpanded.delete(id); else newExpanded.add(id);
        setExpandedRows(newExpanded);
    };

    const enrichedReorderItems = useMemo(() => {
        const inventoryMap = new Map(mergedInventory.map(i => [`${i.item}-${i.warehouse}`, i]));
        let items = smartReorderSuggestions
            .map(suggestion => {
                const inventoryItem = inventoryMap.get(`${suggestion.item}-${suggestion.warehouse}`);
                if (!inventoryItem) {
                    console.warn(`Could not find inventory master data for reorder suggestion: ${suggestion.item} @ ${suggestion.warehouse}. Suggestion will be hidden.`);
                    return null;
                }
                return { ...inventoryItem, ...suggestion };
            })
            .filter((item): item is (MergedInventoryItem & SmartReorderSuggestion) => item !== null);

        if (selectedWarehouse !== 'all') {
            items = items.filter(item => item.warehouse === selectedWarehouse);
        }
        if (searchTerm) {
            const searchLower = searchTerm.toLowerCase();
            items = items.filter(item =>
                item.item?.toLowerCase().includes(searchLower) ||
                item.description?.toLowerCase().includes(searchLower) ||
                item.vendor?.toLowerCase().includes(searchLower)
            );
        }
        return items;
    }, [smartReorderSuggestions, mergedInventory, searchTerm, selectedWarehouse]);

    const itemsByVendor = useMemo(() => {
        return enrichedReorderItems.reduce((acc: { [key: string]: any[] }, item) => {
            const vendor = item.vendor || 'Unknown Vendor';
            if (!acc[vendor]) acc[vendor] = [];
            acc[vendor].push(item);
            return acc;
        }, {});
    }, [enrichedReorderItems]);

    const handleQtyChange = (itemId: string, value: string) => {
        const numValue = parseInt(value, 10);
        setEditedQuantities(prev => ({ ...prev, [itemId]: isNaN(numValue) ? 0 : numValue }));
    };

    const handleDraftEmail = async (vendor: string, items: any[]) => {
        setDraftingVendor(vendor); setEmailDraft("");
        const itemsList = items.map(item => `- ${item.item} (${item.description || 'N/A'}): Qty ${editedQuantities[item.id] ?? item.suggestedOrderQty}`).join('\n');
        const prompt = `Act as a purchasing associate named Andrew Derrick from FSI. Write a professional, concise email to a vendor named ${vendor}. Ask for a formal quote and estimated lead time for the following list of items. Keep it friendly and to the point.\n\nItems:\n${itemsList}`;
        const result = await callGeminiAPI(prompt);
        setEmailDraft(result); setDraftingVendor(null);
    };

    const exportByVendor = (vendor: string, items: any[]) => {
        const dataToExport = items.map(item => ({ 'FSI Part #': item.item, 'Description': item.description || '', 'Warehouse': item.warehouse, 'Order Quantity': editedQuantities[item.id] ?? item.suggestedOrderQty, 'Unit Cost': item.unitCost, 'Total Value': (editedQuantities[item.id] ?? item.suggestedOrderQty) * item.unitCost }));
        if (!(window as any).Papa) return;
        const csv = (window as any).Papa.unparse(dataToExport);
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement("a");
        link.setAttribute("href", URL.createObjectURL(blob));
        link.setAttribute("download", `PO_Suggestion_${vendor}_${new Date().toISOString().split('T')[0]}.csv`);
        link.click();
        showNotification(`Exported PO suggestion for ${vendor}.`);
    };

    if (enrichedReorderItems.length === 0) return <div className="text-center p-8 text-muted-foreground">No items need reordering based on current analysis.</div>;

    return (
        <div className="space-y-6">
            {emailDraft && (<div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-40" onClick={() => setEmailDraft("")}><div className="bg-card rounded-lg shadow-xl p-6 w-full max-w-2xl" onClick={e => e.stopPropagation()}><h3 className="text-lg font-bold mb-4 text-foreground">✨Email Draft</h3><textarea className="w-full h-64 p-2 border border-border rounded-md font-mono text-sm bg-secondary text-foreground" value={emailDraft} readOnly /><div className="flex justify-end gap-2 mt-4"><button onClick={() => copyToClipboard(emailDraft)} className="action-button bg-primary text-primary-foreground"><Copy size={16} /> Copy</button><button onClick={() => setEmailDraft("")} className="action-button bg-secondary text-secondary-foreground">Close</button></div></div></div>)}
            {Object.entries(itemsByVendor).map(([vendor, items]: [string, any[]]) => {
                const totalValue = items.reduce((sum, item) => sum + ((editedQuantities[item.id] ?? item.suggestedOrderQty) * (item.unitCost || 0)), 0);
                const vendorCode = items[0]?.vendorCode;
                const vendorDetails = VENDOR_DETAILS[vendorCode];
                const freightInfo = vendorDetails?.freightInfo;
                const freightGoal = parseFreightGoal(freightInfo);
                return (
                    <div key={vendor} className="border border-border rounded-lg bg-card overflow-hidden">
                        <div className="bg-secondary p-3 flex flex-wrap justify-between items-center border-b border-border gap-4">
                            <div className="flex-shrink-0"><h3 className="font-bold text-foreground">{vendor}</h3><p className="text-sm text-muted-foreground">{items.length} items to reorder</p></div>
                            <div className="flex-grow grid grid-cols-2 gap-x-4 md:gap-x-8 items-center min-w-[300px]">
                                <div className="text-right"><p className={`font-bold text-lg ${totalValue >= freightGoal && freightGoal > 0 ? 'text-green-500' : 'text-foreground'}`}>${totalValue.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p><p className="text-xs text-muted-foreground">Total Order Value</p></div>
                                {freightInfo && (<div className="text-right"><p className="font-semibold text-sm text-muted-foreground truncate" title={freightInfo}>{freightInfo}</p><p className="text-xs text-muted-foreground">Freight Goal</p><FreightProgressBar value={totalValue} goal={freightGoal} /></div>)}
                            </div>
                            <div className="flex gap-2 flex-shrink-0"><button onClick={() => handleDraftEmail(vendor, items)} disabled={draftingVendor === vendor} className="action-button bg-purple-600 hover:bg-purple-700 text-white disabled:bg-purple-400">{draftingVendor === vendor ? <Loader size={16} className="animate-spin" /> : '✨'} Draft Email</button><button onClick={() => exportByVendor(vendor, items)} className="action-button bg-green-600 hover:bg-green-700 text-white"><Download size={16} /> Export PO</button></div>
                        </div>
                        <div className="divide-y divide-border">
                            {items.map(item => {
                                const finalQty = editedQuantities[item.id] ?? item.suggestedOrderQty;
                                const estimatedCost = finalQty * (item.unitCost || 0);
                                const isExpanded = expandedRows.has(item.id);
                                return (
                                    <div key={item.id}>
                                        <div className="p-3 grid grid-cols-12 gap-4 items-center hover:bg-muted/50 cursor-pointer" onClick={() => toggleRowExpansion(item.id)}>
                                            <div className="col-span-1 flex items-center gap-3">
                                                <PriorityBadge priority={item.priority} />
                                                <ChevronRight size={18} className={`text-muted-foreground transition-transform ${isExpanded ? 'rotate-90' : ''}`} />
                                            </div>
                                            <div className="col-span-4">
                                                <p className="font-medium text-foreground truncate" title={item.item}>{item.item}</p>
                                                <p className="text-sm text-muted-foreground truncate" title={item.description ?? ''}>{item.description || 'No Description'}</p>
                                            </div>
                                            <div className="col-span-3">
                                                <StockLevelBar item={item} reorderInfo={item} />
                                                <div className="text-xs text-muted-foreground mt-1 flex justify-between">
                                                    <span>Avail: <span className="font-bold text-foreground">{item.currentAvailable.toLocaleString()}</span></span>
                                                    <span>WH: <span className="font-bold text-foreground">{item.warehouse}</span></span>
                                                </div>
                                            </div>
                                            <div className="col-span-2 text-center" onClick={e => e.stopPropagation()}>
                                                 <label className="text-xs text-muted-foreground block text-center mb-1">Order Qty</label>
                                                 <input type="number" value={finalQty} onChange={(e) => handleQtyChange(item.id, e.target.value)} className="w-24 p-1 border border-input rounded-md text-center bg-background text-foreground font-bold" />
                                            </div>
                                            <div className="col-span-2 text-right">
                                                <p className="font-bold text-lg text-foreground">${estimatedCost.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
                                                <p className="text-xs text-muted-foreground">Est. Cost</p>
                                            </div>
                                        </div>
                                        {isExpanded && (
                                            <div className="p-4 bg-secondary border-t border-border">
                                                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-4">
                                                    <div>
                                                        <h4 className="font-semibold text-sm mb-2 text-foreground">AI Reasoning</h4>
                                                        <ul className="list-disc list-inside text-sm space-y-1 text-muted-foreground">
                                                            {item.reasoning.map((r: string, i: number) => <li key={i}><span className="text-foreground">{r}</span></li>)}
                                                        </ul>
                                                    </div>
                                                    <div>
                                                        <h4 className="font-semibold text-sm mb-2 text-foreground">Inventory Details</h4>
                                                        <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                                                            <DetailItem label="Unit Cost" value={`$${(item.unitCost || 0).toFixed(4)}`} />
                                                            <DetailItem label="Lead Time" value={`${item.leadTime || 'N/A'} days`} />
                                                            <DetailItem label="Reorder Point" value={item.reorderPoint.toLocaleString()} />
                                                            <DetailItem label="Target Stock" value={item.targetStock.toLocaleString()} />
                                                            <DetailItem label="Avg Monthly Use" value={item.monthlyAvg?.toFixed(1) || 'N/A'} />
                                                            {item.economicOrderQty > 0 && <DetailItem label="EOQ" value={item.economicOrderQty.toLocaleString()} />}
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                );
            })}
        </div>
    );
};


const OrdersTab = ({ orders, searchTerm, poStatusFilter, dateRange, selectedWarehouse }: { orders: PurchaseOrder[], searchTerm: string, poStatusFilter: string, dateRange: { start: string, end: string }, selectedWarehouse: string }) => {
    const [expandedVendors, setExpandedVendors] = useState<Set<string>>(new Set());

    const filteredOrders = useMemo(() => {
        let filtered = orders;
        if (poStatusFilter !== 'All') { filtered = filtered.filter(po => po.status === poStatusFilter); }
        if (selectedWarehouse !== 'all') { filtered = filtered.filter(po => po.warehouse === selectedWarehouse); }
        if (dateRange.start) {
            try {
                const startDate = new Date(dateRange.start);
                startDate.setMinutes(startDate.getMinutes() + startDate.getTimezoneOffset());
                filtered = filtered.filter(po => {
                    try { return new Date(po.ordDate) >= startDate; } catch (e) { return true; }
                });
            } catch (e) { console.error("Invalid start date", e); }
        }
        if (dateRange.end) {
            try {
                const endDate = new Date(dateRange.end);
                endDate.setHours(23, 59, 59, 999);
                endDate.setMinutes(endDate.getMinutes() + endDate.getTimezoneOffset());
                filtered = filtered.filter(po => {
                    try { return new Date(po.ordDate) <= endDate; } catch (e) { return true; }
                });
            } catch (e) { console.error("Invalid end date", e); }
        }
        if (searchTerm) {
            const search = searchTerm.toLowerCase();
            filtered = filtered.filter(po => po.po?.toString().toLowerCase().includes(search) || po.vendorName?.toLowerCase().includes(search));
        }
        return filtered;
    }, [orders, searchTerm, poStatusFilter, dateRange, selectedWarehouse]);

    const { items: sortedOrders, requestSort, sortConfig } = useSortableData(filteredOrders, { key: 'ordDate', direction: 'descending' });

    const ordersByVendor = useMemo(() => {
        return sortedOrders.reduce((acc, order) => {
            const vendor = order.vendorName || 'Unknown Vendor';
            if (!acc[vendor]) {
                acc[vendor] = { pos: [], totalOpenValue: 0 };
            }
            acc[vendor].pos.push(order);
            if (order.status === 'Open') {
                acc[vendor].totalOpenValue += (order.openTotal || 0);
            }
            return acc;
        }, {} as { [key: string]: { pos: PurchaseOrder[], totalOpenValue: number } });
    }, [sortedOrders]);

    const toggleVendorExpansion = (vendorName: string) => {
        setExpandedVendors(prev => {
            const newSet = new Set(prev);
            if (newSet.has(vendorName)) {
                newSet.delete(vendorName);
            } else {
                newSet.add(vendorName);
            }
            return newSet;
        });
    };

    const columns = [
        { key: 'po', label: 'PO #', sortable: true },
        { key: 'warehouse', label: 'WH', sortable: true },
        { key: 'ordDate', label: 'Order Date', sortable: true },
        { key: 'shipDate', label: 'Ship Date', sortable: true },
        { key: 'status', label: 'Status', sortable: true },
        { key: 'openTotal', label: 'Open Value', sortable: true, classes: 'text-right' }
    ];

    if (orders.length === 0) return <div className="text-center p-8 text-muted-foreground">No Purchase Order data uploaded.</div>
    if (filteredOrders.length === 0) return <div className="text-center p-8 text-muted-foreground">No POs match your search/filter criteria.</div>

    return (
        <div className="space-y-4">
            {/* FIX: Explicitly type `data` to resolve type inference issue with Object.entries. */}
            {Object.entries(ordersByVendor).map(([vendor, data]: [string, { pos: PurchaseOrder[], totalOpenValue: number }]) => {
                const isExpanded = expandedVendors.has(vendor);
                return (
                    <div key={vendor} className="bg-card border border-border rounded-lg overflow-hidden">
                        <div className="p-3 flex justify-between items-center cursor-pointer hover:bg-secondary/50" onClick={() => toggleVendorExpansion(vendor)}>
                            <div className="flex items-center gap-3">
                                <ChevronDown size={20} className={`transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`} />
                                <div>
                                    <h3 className="font-bold text-lg text-foreground">{vendor}</h3>
                                    <p className="text-sm text-muted-foreground">{data.pos.length} Purchase Order(s)</p>
                                </div>
                            </div>
                            <div className="text-right">
                                <p className="font-bold text-xl text-foreground">${data.totalOpenValue.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
                                <p className="text-xs text-muted-foreground">Total Open Value</p>
                            </div>
                        </div>
                        {isExpanded && (
                            <div className="overflow-x-auto border-t border-border">
                                <table className="w-full text-sm">
                                    <thead className="bg-secondary">
                                        <tr>
                                            {columns.map(col => (<SortableHeaderCell key={col.key} column={col} sortConfig={sortConfig} requestSort={requestSort} />))}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data.pos.map(po => (
                                            <tr key={`${po.po}-${po.item}`} className="border-b border-border last:border-0 hover:bg-muted/50">
                                                <td className="table-cell font-medium text-foreground">{po.po}</td>
                                                <td className="table-cell">{po.warehouse}</td>
                                                <td className="table-cell">{po.ordDate}</td>
                                                <td className="table-cell">{po.shipDate || 'N/A'}</td>
                                                <td className="table-cell"><span className={`status-badge ${po.status === 'Open' ? 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300' : 'bg-gray-100 text-gray-800 dark:bg-gray-700 dark:text-gray-300'}`}>{po.status}</span></td>
                                                <td className="table-cell text-right font-medium">${(po.openTotal || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
};

const SalesOrdersTab = ({ salesData, searchTerm, dateRange, selectedWarehouse }: { salesData: SalesOrder[], searchTerm: string, dateRange: { start: string, end: string }, selectedWarehouse: string }) => {
    const [currentPage, setCurrentPage] = useState(1); const ITEMS_PER_PAGE = 15;
    
    const filteredOrders = useMemo(() => {
        if (!salesData) return [];
        let filtered = salesData;

        if (selectedWarehouse !== 'all') { filtered = filtered.filter(so => so.warehouse === selectedWarehouse); }
        if (dateRange.start) {
            try {
                const startDate = new Date(dateRange.start);
                startDate.setMinutes(startDate.getMinutes() + startDate.getTimezoneOffset());
                filtered = filtered.filter(so => {
                    try { return new Date(so.wantedDate) >= startDate; } catch (e) { return true; }
                });
            } catch(e) { console.error("Invalid start date", e) }
        }
        if (dateRange.end) {
            try {
                const endDate = new Date(dateRange.end);
                endDate.setHours(23, 59, 59, 999);
                endDate.setMinutes(endDate.getMinutes() + endDate.getTimezoneOffset());
                filtered = filtered.filter(so => {
                    try { return new Date(so.wantedDate) <= endDate; } catch (e) { return true; }
                });
            } catch(e) { console.error("Invalid end date", e) }
        }

        if (searchTerm) {
            const search = searchTerm.toLowerCase();
            filtered = filtered.filter(so => so.order?.toString().toLowerCase().includes(search) || so.customerName?.toString().toLowerCase().includes(search) || so.item?.toString().toLowerCase().includes(search));
        }
        return filtered;
    }, [salesData, searchTerm, dateRange, selectedWarehouse]);
    
    const { items: sortedOrders, requestSort, sortConfig } = useSortableData(filteredOrders, { key: 'wantedDate', direction: 'ascending' });
    useEffect(() => setCurrentPage(1), [filteredOrders]);
    const paginatedOrders = sortedOrders.slice((currentPage - 1) * ITEMS_PER_PAGE, currentPage * ITEMS_PER_PAGE);
    const totalPages = Math.ceil(sortedOrders.length / ITEMS_PER_PAGE);
    const columns = [ { key: 'status', label: 'Status', sortable: false, classes: "text-center" }, { key: 'wantedDate', label: 'Wanted Date', sortable: true }, { key: 'order', label: 'SO #', sortable: true }, { key: 'customerName', label: 'Customer', sortable: true }, { key: 'item', label: 'Item', sortable: true }, { key: 'description', label: 'Description', sortable: true }, { key: 'qty', label: 'Qty', sortable: true, classes: 'text-right' } ];

    if (salesData.length === 0) return <div className="text-center p-8 text-muted-foreground">No Sales Order data uploaded.</div>
    if (filteredOrders.length === 0) return <div className="text-center p-8 text-muted-foreground">No sales orders match your search.</div>

    return (
        <div className="bg-card p-4 rounded-lg border border-border">
            <div className="overflow-x-auto">
                <table className="w-full text-sm">
                    <thead className="bg-secondary"><tr>{columns.map(col => (<SortableHeaderCell key={col.key} column={col} sortConfig={sortConfig} requestSort={requestSort} />))}</tr></thead>
                    <tbody>
                        {paginatedOrders.map((order, index) => {
                            const today = new Date(); today.setHours(0, 0, 0, 0); const wantedDate = new Date(order.wantedDate); const isLate = wantedDate < today;
                            return (
                                <tr key={`${order.order}-${order.item}-${index}`} className="border-b border-border last:border-0 hover:bg-muted/50">
                                    <td className="table-cell text-center">{isLate ? <span className="status-badge bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300">LATE</span> : <span className="status-badge bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300">On Time</span>}</td>
                                    <td className={`table-cell font-medium ${isLate ? 'text-red-500' : 'text-foreground'}`}>{order.wantedDate}</td><td className="table-cell font-medium text-foreground">{order.order}</td>
                                    <td className="table-cell max-w-xs truncate">{order.customerName}</td><td className="table-cell">{order.item}</td><td className="table-cell max-w-xs truncate">{order.description}</td><td className="table-cell text-right">{order.qty}</td>
                                </tr>
                            )
                        })}
                    </tbody>
                </table>
            </div>
            <Pagination currentPage={currentPage} totalPages={totalPages} onPageChange={setCurrentPage} totalItems={sortedOrders.length} itemsPerPage={ITEMS_PER_PAGE} />
        </div>
    );
};

const VendorDetailPanel = ({ vendorCode, inventory, topN = 5 }: { vendorCode: string, inventory: MergedInventoryItem[], topN?: number }) => {
    const details = VENDOR_DETAILS[vendorCode];
    const topItems = useMemo(() => {
        if (!vendorCode) return [];
        return inventory.filter(item => item.vendorCode === vendorCode).sort((a, b) => (b.inventoryValue || 0) - (a.inventoryValue || 0)).slice(0, topN);
    }, [vendorCode, inventory, topN]);
    if (!details && topItems.length === 0) return <div className="p-4 text-sm text-muted-foreground">No additional details available for this vendor.</div>;
    return (
        <div className="p-4 grid grid-cols-1 md:grid-cols-3 gap-6 text-sm">
            <div className="md:col-span-1 space-y-4"><h4 className="font-bold text-foreground">Contact Info</h4>{details?.contacts?.length > 0 ? (<ul className="space-y-3">{details.contacts.map((contact: any, index: number) => (<li key={index}><p className="font-semibold text-foreground">{contact.name} {contact.role && <span className="text-xs font-normal text-muted-foreground">({contact.role})</span>}</p>{contact.email && <a href={`mailto:${contact.email}`} className="text-primary hover:underline">{contact.email}</a>}{contact.phone && <p className="text-muted-foreground">{contact.phone}</p>}</li>))}</ul>) : <p className="text-muted-foreground">No contact info available.</p>}</div>
            <div className="md:col-span-1 space-y-4"><h4 className="font-bold text-foreground">Notes & Freight Info</h4>{details?.notes?.length > 0 && (<div><h5 className="font-semibold mb-1 text-foreground">Notes:</h5><ul className="list-disc list-inside space-y-1 text-muted-foreground">{details.notes.map((note: string, index: number) => <li key={index}>{note}</li>)}</ul></div>)}{details?.freightInfo && (<div><h5 className="font-semibold mb-1 text-foreground">Freight:</h5><p className="text-muted-foreground">{details.freightInfo}</p></div>)}{(!details?.notes || details.notes.length === 0) && !details?.freightInfo && (<p className="text-muted-foreground">No notes or freight info.</p>)}</div>
            <div className="md:col-span-1 space-y-4"><h4 className="font-bold text-foreground">Top Purchased Items</h4>{topItems.length > 0 ? (<ul className="space-y-2">{topItems.map(item => (<li key={item.id} className="flex justify-between"><span className="truncate pr-4" title={item.item}>{item.item}</span><span className="font-medium text-muted-foreground">${(item.inventoryValue || 0).toLocaleString()}</span></li>))}</ul>) : <p className="text-muted-foreground">No purchasing data available.</p>}</div>
        </div>
    );
};

const VendorsTab = ({ inventory, itemsData, vendorsData, calculateReorderQty, searchTerm }: { inventory: MergedInventoryItem[], itemsData: Item[], vendorsData: Vendor[], calculateReorderQty: any, searchTerm: string }) => {
    const [expandedVendor, setExpandedVendor] = useState<string | null>(null);
    const vendorsSummary = useMemo(() => {
        const vendorMap: { [key: string]: any } = {};
        const initializeVendor = (code: string, name: string) => { if (!code || vendorMap[code]) return; vendorMap[code] = { name: name || `Vendor ${code}`, code, skuCount: 0, inventoryValue: 0, lowStockItems: 0, _lowStockSkus: new Set() }; };
        if (vendorsData.length > 0) { vendorsData.forEach(v => initializeVendor(v.vendorCode, v.vendorName)); }
        Object.keys(VENDOR_DETAILS).forEach(code => initializeVendor(code, VENDOR_DETAILS[code].name));
        itemsData.forEach(item => { if (item.vendorCode) { initializeVendor(item.vendorCode, VENDOR_DETAILS[item.vendorCode]?.name || item.primaryVendor); } });
        inventory.forEach(invItem => { if (invItem.vendorCode) { initializeVendor(invItem.vendorCode, invItem.vendor || VENDOR_DETAILS[invItem.vendorCode]?.name); } });
        
        const itemVendorLink = new Map<string, string>();
        itemsData.forEach(item => { if (item.item && item.vendorCode) itemVendorLink.set(item.item, item.vendorCode); });
        
        inventory.forEach(invItem => {
            const vendorCode = invItem.vendorCode || itemVendorLink.get(invItem.item);
            if (vendorCode && vendorMap[vendorCode]) { 
                const vendor = vendorMap[vendorCode]; 
                vendor.inventoryValue += (invItem.inventoryValue || 0); 
                if (calculateReorderQty(invItem).needsReorder && !vendor._lowStockSkus.has(invItem.item)) { 
                    vendor.lowStockItems++; 
                    vendor._lowStockSkus.add(invItem.item); 
                } 
            }
        });

        // Build a map to resolve vendor codes from vendor names for SKU counting
        const vendorNameToCodeMap = new Map<string, string>();
        if (vendorsData.length > 0) {
            vendorsData.forEach(v => { if (v.vendorName && v.vendorCode) vendorNameToCodeMap.set(String(v.vendorName).toUpperCase(), v.vendorCode) });
        }
        Object.entries(VENDOR_DETAILS).forEach(([code, details]: [string, any]) => {
            if (!vendorNameToCodeMap.has(details.name.toUpperCase())) vendorNameToCodeMap.set(details.name.toUpperCase(), code);
        });
        itemsData.forEach(item => {
            const name = item.primaryVendor?.toUpperCase();
            if (name && item.vendorCode && !vendorNameToCodeMap.has(name)) vendorNameToCodeMap.set(name, item.vendorCode);
        });

        const uniqueSkusByVendor = new Map<string, Set<string>>();
        itemsData.forEach(item => {
            let vendorCode = item.vendorCode;
            if (!vendorCode && item.primaryVendor) {
                vendorCode = vendorNameToCodeMap.get(item.primaryVendor.toUpperCase());
            }

            if(vendorCode) {
                if(!uniqueSkusByVendor.has(vendorCode)) uniqueSkusByVendor.set(vendorCode, new Set());
                uniqueSkusByVendor.get(vendorCode)!.add(item.item);
            }
        });

        Object.keys(vendorMap).forEach(code => {
            vendorMap[code].skuCount = uniqueSkusByVendor.get(code)?.size || 0;
        });

        let result = Object.values(vendorMap).map(vendor => { delete vendor._lowStockSkus; return vendor; });
        if (searchTerm) { const searchLower = searchTerm.toLowerCase(); result = result.filter(vendor => vendor.name?.toLowerCase().includes(searchLower) || vendor.code?.toLowerCase().includes(searchLower)); }
        return result;
    }, [inventory, itemsData, vendorsData, calculateReorderQty, searchTerm]);
    
    const { items: sortedVendors, requestSort, sortConfig } = useSortableData(vendorsSummary, { key: 'inventoryValue', direction: 'descending' });

    const toggleVendor = (vendorCode: string) => { setExpandedVendor(prev => prev === vendorCode ? null : vendorCode); };

    const columns = [
        { key: 'name', label: 'Vendor', sortable: true },
        { key: 'code', label: 'Vendor Code', sortable: true },
        { key: 'inventoryValue', label: 'Inventory Value', sortable: true, classes: 'text-right' },
        { key: 'skuCount', label: 'Unique SKUs', sortable: true, classes: 'text-right' },
        { key: 'lowStockItems', label: 'Low Stock Items', sortable: true, classes: 'text-right' }
    ];

    return (
        <div className="overflow-x-auto border border-border rounded-lg bg-card">
            <table className="w-full text-sm">
                <thead className="bg-secondary">
                    <tr>
                        <th className="table-header w-12"></th>
                        {columns.map(col => <SortableHeaderCell key={col.key} column={col} sortConfig={sortConfig} requestSort={requestSort} />)}
                    </tr>
                </thead>
                <tbody>
                    {sortedVendors.map(vendor => (
                        <React.Fragment key={vendor.code}>
                            <tr className="border-b border-border last:border-0 hover:bg-muted/50 cursor-pointer" onClick={() => toggleVendor(vendor.code)}>
                                <td className="table-cell text-center"><ChevronRight className={`transition-transform ${expandedVendor === vendor.code ? 'rotate-90' : ''}`} size={16}/></td>
                                <td className="table-cell font-medium text-foreground">{vendor.name}</td><td className="table-cell text-muted-foreground">{vendor.code}</td>
                                <td className="table-cell text-right font-medium">${vendor.inventoryValue.toLocaleString(undefined, {maximumFractionDigits: 0})}</td><td className="table-cell text-right">{vendor.skuCount}</td>
                                <td className={`table-cell text-right font-bold ${vendor.lowStockItems > 0 ? 'text-red-500' : ''}`}>{vendor.lowStockItems}</td>
                            </tr>
                            {expandedVendor === vendor.code && (<tr><td colSpan={columns.length + 1} className="p-0 bg-secondary/50"><VendorDetailPanel vendorCode={vendor.code} inventory={inventory} /></td></tr>)}
                        </React.Fragment>
                    ))}
                </tbody>
            </table>
        </div>
    );
};

const SalesSupportTab = ({ inventory, showNotification, callGeminiAPI, copyToClipboard, poData }: { inventory: MergedInventoryItem[], showNotification: any, callGeminiAPI: any, copyToClipboard: any, poData: PurchaseOrder[] }) => {
    const [paSearch, setPaSearch] = useState(''); const [basePart, setBasePart] = useState(''); const [partSegments, setPartSegments] = useState<string[]>([]); const [generatedDesc, setGeneratedDesc] = useState(''); const [isGenerating, setIsGenerating] = useState(false); const [newPartNumber, setNewPartNumber] = useState(''); const [similarParts, setSimilarParts] = useState<string[]>([]); const [isChecking, setIsChecking] = useState(false);
    const paResults = useMemo(() => {
        if (!paSearch || paSearch.length < 3) return []; const search = paSearch.toUpperCase(); const results: { [key: string]: any } = {};
        inventory.forEach(item => { if (item.item?.toUpperCase().includes(search)) { if (!results[item.item]) { results[item.item] = { description: item.description, unitCost: item.unitCost, warehouses: {}, inbound: [] }; } results[item.item].warehouses[item.warehouse] = item.available; } });
        poData.forEach(line => { if (line.status === 'Open' && line.item?.toUpperCase().includes(search) && results[line.item]) { results[line.item].inbound.push({ po: line.po, qty: line.openQty, shipDate: line.shipDate }); } });
        return Object.entries(results);
    }, [paSearch, inventory, poData]);
    const handleTemplateChange = (e: React.ChangeEvent<HTMLInputElement>) => { const value = e.target.value.toUpperCase(); setBasePart(value); if (value) { setPartSegments(value.split('-')); } else { setPartSegments([]); } };
    useEffect(() => { setNewPartNumber(partSegments.map(s => s.trim()).filter(Boolean).join('-')); }, [partSegments]);
    const handleSegmentChange = (index: number, value: string) => { const newSegments = [...partSegments]; newSegments[index] = value.toUpperCase(); setPartSegments(newSegments); };
    const handleGenerateDesc = async () => { if (!newPartNumber) return; setIsGenerating(true); setGeneratedDesc(''); const basePartInfo = inventory.find(item => item.item?.toUpperCase() === basePart.toUpperCase()); const oldDesc = basePartInfo?.description || 'a standard hardware component'; const newAttrsText = partSegments.map((seg, i) => `Segment ${i + 1}: ${seg}`).join(', '); const prompt = `You are an ERP data specialist for FSI. Your task is to create a new product description based on a template. The template description for a similar part is: "${oldDesc}" The new part has these attributes: ${newAttrsText} The new part number is: ${newPartNumber} Generate a new description that matches the style and format of the template, but incorporates the new attributes. Be concise and accurate, suitable for an ERP system. If the template description is generic, create a plausible description based on the new part number segments.`; const result = await callGeminiAPI(prompt); setGeneratedDesc(result); setIsGenerating(false); };
    const handleSimilarityCheck = async () => { if (!newPartNumber) return; setIsChecking(true); setSimilarParts([]); const inventoryList = inventory.map(i => `"${i.item}": "${i.description}"`).join('\n'); const prompt = `You are an ERP data specialist for FSI. Your task is to find similar parts to prevent creating duplicates. A new part is being proposed: - New Part #: "${newPartNumber}" - New Attributes: Segments are [${partSegments.join(', ')}] Search the following inventory list and identify up to 3 existing parts that are the closest match. For each match, provide the part number and a brief explanation of why it's similar. Format the output as a simple list. If no good matches are found, say so. Inventory List: ${inventoryList.slice(0, 15000)}`; const result = await callGeminiAPI(prompt); setSimilarParts(result.split('\n').filter(line => line.trim().length > 0)); setIsChecking(false); }
    return (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="p-4 border border-border rounded-lg bg-card"><h3 className="font-bold text-lg mb-2 flex items-center"><Search size={20} className="mr-2 text-blue-500" />Price & Availability Checker</h3><p className="text-sm text-muted-foreground mb-4">Quickly check stock and inbound POs for Sales.</p><input type="text" placeholder="Enter FSI Part #..." value={paSearch} onChange={e => setPaSearch(e.target.value)} className="w-full p-2 border border-input rounded-md bg-background" /><div className="mt-4 space-y-3 max-h-[60vh] overflow-y-auto">{paResults.map(([item, data]) => { const customerPrice = (data.unitCost * 1.4).toFixed(2); const availabilityText = ['PA', 'TX', 'NE'].map(wh => `${wh}: ${data.warehouses[wh]?.toLocaleString() || 0} avail.`).join(' | '); const inboundText = data.inbound.length > 0 ? `\nInbound: ${data.inbound.map((po: any) => `${po.qty} on PO ${po.po} (est. ${po.shipDate || 'TBD'})`).join(', ')}` : ''; const teamsMessage = `Part: ${item}\nDesc: ${data.description}\n${availabilityText}${inboundText}\nCustomer Price: ~$${customerPrice}/ea`; return (<div key={item} className="p-3 border border-border rounded-lg bg-secondary"><div className="flex justify-between items-start"><div className="text-sm"><p className="font-bold text-foreground">{item}</p><p className="text-muted-foreground">{data.description}</p><div className="flex gap-4 mt-2 text-xs">{['PA', 'TX', 'NE'].map(wh => <p key={wh}><span className="font-bold">{wh}:</span> {data.warehouses[wh]?.toLocaleString() || <span className="text-gray-400">0</span>}</p>)}</div>{data.inbound.length > 0 && <div className="mt-2 text-xs text-blue-500"><p className="font-bold">Inbound on POs:</p>{data.inbound.map((po: any) => <p key={po.po}>- PO {po.po}: {po.qty} (Est Ship: {po.shipDate || 'TBD'})</p>)}</div>}</div><button onClick={() => copyToClipboard(teamsMessage)} className="action-button bg-primary text-primary-foreground text-xs"><Copy size={14} /> Copy for Teams</button></div></div>); })}</div></div>
            <div className="p-4 border border-border rounded-lg bg-card"><h3 className="font-bold text-lg mb-2 flex items-center"><Wand2 size={20} className="mr-2 text-purple-500" />Part Number Generator</h3><p className="text-sm text-muted-foreground mb-4">Create a new part number and AI-generated description from any template.</p><input type="text" placeholder="Enter any string as a template (e.g., F-SCREW-HEX-1-Z)..." value={basePart} onChange={handleTemplateChange} className="w-full p-2 border border-input rounded-md bg-background" />{basePart && (<div className="mt-4 space-y-3"><div className="grid grid-cols-2 md:grid-cols-4 gap-3">{partSegments.map((segment, index) => (<div key={index}><label className="text-xs text-muted-foreground capitalize">Segment {index + 1}</label><input type="text" value={segment} onChange={(e) => handleSegmentChange(index, e.target.value)} className="w-full p-2 border border-input rounded-md text-sm bg-background font-mono" /></div>))}</div><div className="p-2 border border-border rounded-md bg-yellow-500/10 text-center"><p className="text-xs text-yellow-400">New Part Number</p><p className="font-mono font-bold text-lg">{newPartNumber}</p></div><button onClick={handleSimilarityCheck} disabled={isChecking || !newPartNumber} className="action-button bg-secondary text-secondary-foreground w-full disabled:opacity-50">{isChecking ? <Loader size={16} className="animate-spin" /> : ' '} Check for Similar Parts</button>{similarParts.length > 0 && (<div className="p-2 border rounded-md bg-orange-500/10 text-sm"><p className="font-bold mb-1">Similar Parts Found:</p><ul className="list-disc list-inside text-xs">{similarParts.map((line, i) => <li key={i}>{line}</li>)}</ul></div>)}<button onClick={handleGenerateDesc} disabled={isGenerating || !newPartNumber} className="action-button bg-purple-600 hover:bg-purple-700 text-white w-full disabled:opacity-50">{isGenerating ? <Loader size={16} className="animate-spin" /> : '✨'} Generate Description</button>{generatedDesc && (<div className="p-2 border rounded-md bg-green-500/10"><textarea value={generatedDesc} readOnly className="w-full h-24 p-2 text-sm bg-transparent border-none focus:ring-0" /><button onClick={() => copyToClipboard(generatedDesc)} className="action-button bg-primary text-primary-foreground text-xs w-full"><Copy size={14} /> Copy Description</button></div>)}</div>)}</div>
        </div>
    );
};

const AdvancedFilters = ({ activeTab, poStatusFilter, onPoStatusChange, dateRange, onDateChange }: { activeTab: string, poStatusFilter: string, onPoStatusChange: (status: string) => void, dateRange: {start: string, end: string}, onDateChange: (setter: (prevState: any) => any) => void }) => {
    if (activeTab !== 'orders' && activeTab !== 'sales') return null;

    const handleDateChange = (part: 'start' | 'end', value: string) => {
        onDateChange(prev => ({ ...prev, [part]: value }));
    };

    const dateInputClasses = "px-2 py-1.5 border border-input rounded-md text-sm bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-ring";

    return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {activeTab === 'orders' && (
                <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-muted-foreground">Status:</span>
                    <QuickFilterButton id="All" label="All" active={poStatusFilter} setter={onPoStatusChange} />
                    <QuickFilterButton id="Open" label="Open" active={poStatusFilter} setter={onPoStatusChange} />
                    <QuickFilterButton id="Closed" label="Closed" active={poStatusFilter} setter={onPoStatusChange} />
                </div>
            )}
             <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-muted-foreground">Date:</span>
                <input type="date" value={dateRange.start} onChange={e => handleDateChange('start', e.target.value)} className={dateInputClasses} />
                <span className="text-muted-foreground">-</span>
                <input type="date" value={dateRange.end} onChange={e => handleDateChange('end', e.target.value)} className={dateInputClasses} />
            </div>
        </div>
    );
};


const DetailItem = ({ label, value, highlight = false }: { label: string, value: string | number, highlight?: boolean }) => (<div><p className="text-muted-foreground">{label}</p><p className={`font-medium ${highlight ? 'text-primary' : 'text-foreground'}`}>{value}</p></div>);
const StatusBadge = ({ reorderInfo, item }: { reorderInfo: any, item: MergedInventoryItem }) => { if (reorderInfo.needsReorder) return <span className="status-badge bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300">Reorder</span>; if (item.available > (item.monthlyAvg || 0) * 6) return <span className="status-badge bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300">Overstock</span>; return <span className="status-badge bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300">OK</span>; };
const VelocityBadge = ({ velocity }: { velocity?: 'fast' | 'medium' | 'slow' | 'dead' | null }) => { const styles: {[key: string]: string} = { fast: 'bg-green-100 text-green-800 dark:bg-green-900/20 dark:text-green-300', medium: 'bg-blue-100 text-blue-800 dark:bg-blue-900/20 dark:text-blue-300', slow: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/20 dark:text-yellow-300', dead: 'bg-gray-100 text-gray-800 dark:bg-gray-700 dark:text-gray-300' }; if (!velocity) return null; return <span className={`status-badge ${styles[velocity]}`}>{velocity}</span> };
const PriorityBadge = ({ priority }: { priority: 'critical' | 'high' | 'medium' | 'low' }) => { const styles = { critical: 'bg-red-500', high: 'bg-orange-500', medium: 'bg-yellow-500', low: 'bg-blue-500' }; return <span className={`block w-3 h-3 rounded-full ${styles[priority]}`} title={`Priority: ${priority}`}></span> };

const Pagination = ({ currentPage, totalPages, onPageChange, totalItems, itemsPerPage }: { currentPage: number, totalPages: number, onPageChange: (page: number) => void, totalItems: number, itemsPerPage: number }) => {
    if (totalPages <= 1) return null; const startItem = (currentPage - 1) * itemsPerPage + 1; const endItem = Math.min(currentPage * itemsPerPage, totalItems);
    return (<div className="flex justify-between items-center mt-4 px-2 py-2"><p className="text-sm text-muted-foreground">Showing <span className="font-medium text-foreground">{startItem}</span> to <span className="font-medium text-foreground">{endItem}</span> of <span className="font-medium text-foreground">{totalItems}</span> results</p><div className="flex items-center gap-2"><button onClick={() => onPageChange(currentPage - 1)} disabled={currentPage === 1} className="pagination-button">Previous</button><span className="text-sm text-muted-foreground">Page {currentPage} of {totalPages}</span><button onClick={() => onPageChange(currentPage + 1)} disabled={currentPage === totalPages} className="pagination-button">Next</button></div></div>);
};
const Notification = (props: { message: string, type: string, onClose: () => void }) => {
    const { message, type, onClose } = props;
    const styles: { [key: string]: string } = { success: 'bg-green-500 text-white', error: 'bg-red-500 text-white', info: 'bg-blue-500 text-white', warning: 'bg-yellow-500 text-white' };
    const icons: { [key: string]: React.ReactElement } = { success: <CheckCircle />, error: <AlertCircle />, info: <AlertCircle />, warning: <AlertTriangle /> };
    return (<div className={`fixed bottom-5 right-5 z-50 flex items-center p-4 rounded-lg shadow-lg ${styles[type]}`}><div className="mr-3">{icons[type]}</div><div className="text-sm font-medium">{message}</div><button onClick={onClose} className="ml-4 -mr-2 p-1.5 rounded-md hover:bg-white/20"><XCircle size={20} /></button></div>);
};

const AnomalyDetectionPanel = ({ anomalies, setActiveTab }: { anomalies: AnomalyResult[], setActiveTab: (tab: string) => void}) => {
    const [selectedSeverity, setSelectedSeverity] = useState<'all' | 'high' | 'medium' | 'low'>('all');
    
    const filteredAnomalies = anomalies.filter(a => selectedSeverity === 'all' || a.severity === selectedSeverity);
    
    const severityColors: {[key: string]: string} = {
        high: 'border-red-500 bg-red-500/10 text-red-300',
        medium: 'border-yellow-500 bg-yellow-500/10 text-yellow-300',
        low: 'border-blue-500 bg-blue-500/10 text-blue-300'
    };
    
    const severityIcons: {[key: string]: string} = { high: '🚨', medium: '⚠️', low: 'ℹ️' };
    
    return (
        <div className="bg-card rounded-lg shadow-sm p-4 border border-border">
            <div className="flex justify-between items-center mb-4">
                <h3 className="font-bold text-lg flex items-center gap-2">
                    <ShieldAlert className="text-orange-500" /> Anomaly Detection
                </h3>
                <div className="flex gap-1">
                    {(['all', 'high', 'medium', 'low'] as const).map(severity => (
                        <button key={severity} onClick={() => setSelectedSeverity(severity)}
                            className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${selectedSeverity === severity ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground hover:bg-muted'}`}>
                            {severity === 'all' ? `All (${anomalies.length})` : severity}
                        </button>
                    ))}
                </div>
            </div>
            {filteredAnomalies.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                    <CheckCircle className="mx-auto h-12 w-12 text-green-500 mb-2" />
                    <p>No anomalies detected</p>
                </div>
            ) : (
                <div className="space-y-3 max-h-96 overflow-y-auto pr-2">
                    {filteredAnomalies.slice(0, 10).map((anomaly, idx) => (
                        <div key={idx} className={`border-l-4 rounded-r-lg p-3 ${severityColors[anomaly.severity]}`}>
                            <div className="flex justify-between items-start">
                                <div className="flex-1">
                                    <div className="flex items-center gap-2 mb-1 flex-wrap">
                                        <span className="text-lg">{severityIcons[anomaly.severity]}</span>
                                        <span className="font-semibold text-sm">{anomaly.item}</span>
                                        <span className="text-xs text-current opacity-80">@ {anomaly.warehouse}</span>
                                        {anomaly.location && <span className="text-xs text-current opacity-70">- {anomaly.location}</span>}
                                    </div>
                                    <p className="text-sm mb-2 text-current opacity-90">{anomaly.message}</p>
                                    <p className="text-xs italic text-current opacity-70">→ {anomaly.suggestedAction}</p>
                                </div>
                                <span className="text-xs px-2 py-1 bg-white/10 rounded-full capitalize">{anomaly.type.replace(/_/g, ' ')}</span>
                            </div>
                        </div>
                    ))}
                    {filteredAnomalies.length > 10 && (<p className="text-center text-sm text-muted-foreground py-2">Showing 10 of {filteredAnomalies.length} anomalies. <button onClick={() => setActiveTab('anomalies')} className="text-primary underline">View All</button></p>)}
                </div>
            )}
        </div>
    );
};

const VelocityDashboard = ({ velocityAnalysis }: { velocityAnalysis: VelocityAnalysis[] }) => {
    const { velocity, abc, totalValue } = useMemo(() => {
        const velocitySummary = { fast: 0, medium: 0, slow: 0, dead: 0 };
        const abcSummary = { A: 0, B: 0, C: 0 };
        let totalVal = 0;
        velocityAnalysis.forEach(item => {
            velocitySummary[item.velocity]++;
            abcSummary[item.classification]++;
            totalVal += item.currentValue;
        });
        return { velocity: velocitySummary, abc: abcSummary, totalValue: totalVal };
    }, [velocityAnalysis]);
    
    const velocityColors: {[key: string]: string} = { fast: 'bg-green-500', medium: 'bg-yellow-500', slow: 'bg-orange-500', dead: 'bg-red-500' };
    
    return (
        <div className="bg-card rounded-lg shadow-sm p-4 border border-border">
            <h3 className="text-lg font-bold flex items-center gap-2 mb-4">
                <Activity className="text-blue-500" /> Velocity & ABC Analysis
            </h3>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
                {Object.entries(velocity).map(([vel, count]) => (
                    <div key={vel} className="bg-secondary rounded-lg p-3">
                        <div className="flex items-center justify-between"><span className="text-sm text-muted-foreground capitalize">{vel}</span><div className={`w-3 h-3 rounded-full ${velocityColors[vel]}`} /></div>
                        <p className="text-2xl font-bold mt-1">{count}</p><p className="text-xs text-muted-foreground">SKUs</p>
                    </div>
                ))}
            </div>
            <div>
                <h4 className="text-sm font-semibold text-muted-foreground mb-2">ABC Classification (by SKU Count)</h4>
                <div className="flex h-8 rounded-lg overflow-hidden bg-secondary">
                    <div className="bg-red-500 flex items-center justify-center text-white text-xs font-bold" style={{ width: `${(abc.A / velocityAnalysis.length) * 100}%` }} title={`Class A: ${abc.A} SKUs`}>A ({abc.A})</div>
                    <div className="bg-yellow-500 flex items-center justify-center text-white text-xs font-bold" style={{ width: `${(abc.B / velocityAnalysis.length) * 100}%` }} title={`Class B: ${abc.B} SKUs`}>B ({abc.B})</div>
                    <div className="bg-blue-500 flex items-center justify-center text-white text-xs font-bold" style={{ width: `${(abc.C / velocityAnalysis.length) * 100}%` }} title={`Class C: ${abc.C} SKUs`}>C ({abc.C})</div>
                </div>
            </div>
        </div>
    );
};

const LowStockWatchlist = ({ inventory, setActiveTab }: { inventory: MergedInventoryItem[], setActiveTab: (tab: string) => void }) => {
    const lowStockItems = useMemo(() => {
        const items = inventory.map(item => {
            let reason = '';
            let priority = 3; // 1-critical, 2-concerning, 3-info
            if (item.available <= 0) {
                reason = 'No Stock Available';
                priority = 1;
            } else if (item.monthlyAvg > 0 && item.onHand > 0 && (item.onHand / item.monthlyAvg) < 0.2) {
                reason = '< 20% of Monthly Use';
                priority = 2;
            } else if (item.onHand < 10 && item.onHand > 0) {
                reason = '< 10 Units On Hand';
                priority = 2;
            }

            if (reason) {
                return { ...item, lowStockReason: reason, lowStockPriority: priority };
            }
            return null;
        }).filter((item): item is MergedInventoryItem & { lowStockReason: string; lowStockPriority: number } => item !== null);

        // Sort by priority, then by item code
        return items.sort((a, b) => {
            if (a.lowStockPriority !== b.lowStockPriority) {
                return a.lowStockPriority - b.lowStockPriority;
            }
            return a.item.localeCompare(b.item);
        });
    }, [inventory]);

    if (lowStockItems.length === 0) {
        return null; // Don't render if there's nothing to show
    }

    return (
        <div className="bg-card rounded-lg shadow-sm p-4 border border-border">
            <div className="flex justify-between items-center mb-4">
                <h3 className="font-bold text-lg flex items-center gap-2">
                    <TrendingDown className="text-red-500" /> Low Stock Watchlist
                </h3>
                <button onClick={() => setActiveTab('reorder')} className="action-button bg-primary hover:bg-primary/90 text-primary-foreground text-xs px-3 py-1.5">
                    Go to Reorder
                    <ChevronRight size={14} />
                </button>
            </div>
            <div className="space-y-2 max-h-96 overflow-y-auto pr-2">
                {lowStockItems.slice(0, 15).map(item => (
                    <div key={item.id} className="grid grid-cols-12 gap-2 items-center text-sm p-2 rounded-md hover:bg-secondary">
                        <div className="col-span-4">
                            <p className="font-medium text-foreground truncate" title={item.item}>{item.item}</p>
                            <p className="text-xs text-muted-foreground truncate" title={item.description ?? ''}>{item.description}</p>
                        </div>
                        <div className="col-span-1 text-center text-xs text-muted-foreground">{item.warehouse}</div>
                        <div className="col-span-2 text-right">
                             <p className="font-bold text-red-500">{item.onHand.toLocaleString()}</p>
                             <p className="text-xs text-muted-foreground">On Hand</p>
                        </div>
                         <div className="col-span-2 text-right">
                             <p className="font-medium">{item.available.toLocaleString()}</p>
                             <p className="text-xs text-muted-foreground">Available</p>
                        </div>
                        <div className="col-span-3 text-center">
                            <span className={`status-badge text-xs ${item.lowStockPriority === 1 ? 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300' : 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300'}`}>
                                {item.lowStockReason}
                            </span>
                        </div>
                    </div>
                ))}
                 {lowStockItems.length > 15 && (<p className="text-center text-sm text-muted-foreground py-2">Showing 15 of {lowStockItems.length} items.</p>)}
            </div>
        </div>
    );
};

const DashboardTab = ({ kpis, dataHealth, anomalies, velocityAnalysis, setActiveTab, inventory }: { kpis: any, dataHealth: DataHealthCheck[], anomalies: AnomalyResult[], velocityAnalysis: VelocityAnalysis[], setActiveTab: (tab: string) => void, inventory: MergedInventoryItem[] }) => {
    const healthStatusColors = { good: 'text-green-500', warning: 'text-yellow-500', error: 'text-red-500' };
    const healthStatusIcons = { good: <CheckCircle size={18}/>, warning: <AlertTriangle size={18}/>, error: <XCircle size={18}/> };

    return (
        <div className="space-y-6">
            <KpiGrid kpis={kpis} />
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-1 p-4 border border-border rounded-lg bg-card">
                    <h3 className="font-bold text-lg mb-3 flex items-center"><LayoutDashboard size={20} className="mr-2"/>Data Health Status</h3>
                    <ul className="space-y-2">{dataHealth.map((check, i) => (<li key={i} className="flex items-start gap-3 text-sm"><span className={healthStatusColors[check.status]}>{healthStatusIcons[check.status]}</span><div><p className="font-medium text-foreground">{check.category}</p><p className="text-muted-foreground">{check.message}</p></div></li>))}</ul>
                </div>
                <div className="lg:col-span-2 space-y-6">
                    <VelocityDashboard velocityAnalysis={velocityAnalysis} />
                    <AnomalyDetectionPanel anomalies={anomalies} setActiveTab={setActiveTab} />
                    <LowStockWatchlist inventory={inventory} setActiveTab={setActiveTab} />
                </div>
            </div>
        </div>
    );
};

const AnomaliesTab = ({ anomalies }: { anomalies: AnomalyResult[] }) => {
    const [filter, setFilter] = useState('all');
    const filteredAnomalies = useMemo(() => {
        if (filter === 'all') return anomalies;
        return anomalies.filter(a => a.severity === filter);
    }, [anomalies, filter]);

    const { items: sortedAnomalies, requestSort, sortConfig } = useSortableData(filteredAnomalies, { key: 'severity', direction: 'ascending' });
    
    const columns = [
        { key: 'severity', label: 'Severity', sortable: true }, { key: 'type', label: 'Type', sortable: true },
        { key: 'item', label: 'Item', sortable: true }, { key: 'warehouse', label: 'Warehouse', sortable: true },
        { key: 'message', label: 'Message', sortable: true }, { key: 'suggestedAction', label: 'Suggested Action', sortable: true }
    ];

    if (anomalies.length === 0) return <div className="text-center p-8 text-muted-foreground">No anomalies detected in the current dataset. Great job!</div>;
    
    return (
        <div className="bg-card p-4 rounded-lg border border-border">
            <div className="flex gap-2 mb-4">
                <QuickFilterButton id="all" label="All" active={filter} setter={setFilter} />
                <QuickFilterButton id="high" label="High" active={filter} setter={setFilter} />
                <QuickFilterButton id="medium" label="Medium" active={filter} setter={setFilter} />
                <QuickFilterButton id="low" label="Low" active={filter} setter={setFilter} />
            </div>
            <div className="overflow-x-auto">
                <table className="w-full text-sm">
                    <thead className="bg-secondary">
                        <tr>{columns.map(col => (<SortableHeaderCell key={col.key} column={col} sortConfig={sortConfig} requestSort={requestSort} />))}</tr>
                    </thead>
                    <tbody>
                        {sortedAnomalies.map((anomaly, i) => (
                            <tr key={i} className="border-b border-border last:border-0 hover:bg-muted/50">
                                <td className="table-cell"><span className={`status-badge capitalize ${anomaly.severity === 'high' ? 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300' : anomaly.severity === 'medium' ? 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300' : 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300'}`}>{anomaly.severity}</span></td>
                                <td className="table-cell font-medium capitalize">{anomaly.type.replace('_', ' ')}</td>
                                <td className="table-cell font-medium text-foreground">{anomaly.item}</td>
                                <td className="table-cell">{anomaly.warehouse}</td>
                                <td className="table-cell max-w-sm truncate" title={anomaly.message}>{anomaly.message}</td>
                                <td className="table-cell max-w-sm truncate" title={anomaly.suggestedAction}>{anomaly.suggestedAction}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
};

// FIX: Refactored NavItem to use a props interface and React.FC for proper typing.
interface NavItemProps {
    id: string;
    label: string;
    icon: React.ElementType;
    activeTab: string;
    setActiveTab: (id: string) => void;
    dataLoaded: boolean;
    isCollapsed: boolean;
}

const NavItem: React.FC<NavItemProps> = ({ id, label, icon: Icon, activeTab, setActiveTab, dataLoaded, isCollapsed }) => {
    const disabled = !dataLoaded && !['upload'].includes(id);
    const isActive = activeTab === id;
    
    return (
        <button onClick={() => setActiveTab(id)} disabled={disabled}
            className={`flex items-center w-full text-sm font-medium rounded-md transition-colors ${isCollapsed ? 'justify-center px-2 py-2' : 'px-3 py-2 gap-3'}
            ${isActive ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}
            ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
            aria-label={label}>
            <Icon size={20} />
            {!isCollapsed && <span>{label}</span>}
        </button>
    );
};

const Sidebar = ({ activeTab, setActiveTab, dataLoaded, isCollapsed, setIsCollapsed }: { activeTab: string, setActiveTab: (id: string) => void, dataLoaded: boolean, isCollapsed: boolean, setIsCollapsed: (isCollapsed: boolean) => void }) => {
    const navItems = [
        { id: 'upload', label: 'Upload Data', icon: UploadCloud },
        { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
        { id: 'inventory', label: 'Inventory', icon: Package },
        { id: 'anomalies', label: 'Anomalies', icon: ShieldAlert },
        { id: 'reorder', label: 'Reorder', icon: ShoppingCart },
        { id: 'orders', label: 'Purchases', icon: Truck },
        { id: 'sales', label: 'Sales Orders', icon: Users },
        { id: 'vendors', label: 'Vendors', icon: Building },
        { id: 'tools', label: 'Sales Tools', icon: Wand2 }
    ];

    return (
        <aside className={`flex flex-col bg-card border-r border-border transition-all duration-300 ${isCollapsed ? 'w-20' : 'w-64'}`}>
            <div className={`flex items-center border-b border-border ${isCollapsed ? 'justify-center h-16' : 'px-4 h-16'}`}>
                <Package2 size={28} className="text-primary" />
                {!isCollapsed && <span className="text-lg font-bold ml-2">FSI Dashboard</span>}
            </div>
            <nav className="flex-1 px-3 py-4 space-y-2">
                {navItems.map(item => <NavItem key={item.id} id={item.id} label={item.label} icon={item.icon} activeTab={activeTab} setActiveTab={setActiveTab} dataLoaded={dataLoaded} isCollapsed={isCollapsed} />)}
            </nav>
            <div className="border-t border-border p-3">
                <button onClick={() => setIsCollapsed(!isCollapsed)} className="flex items-center w-full text-sm font-medium rounded-md transition-colors text-muted-foreground hover:bg-muted hover:text-foreground px-3 py-2 gap-3">
                    <PanelLeft size={20} className={`transition-transform duration-300 ${isCollapsed ? 'rotate-180' : ''}`} />
                    {!isCollapsed && <span>Collapse</span>}
                </button>
            </div>
        </aside>
    );
};


// --- Main Dashboard Component ---
const FSIDashboard = () => {
    const [activeTab, setActiveTab] = useState('upload');
    const [selectedWarehouse, setSelectedWarehouse] = useState('all');
    const [searchTerm, setSearchTerm] = useState('');
    const [notification, setNotification] = useState({ message: '', type: '', show: false });
    const [isLoading, setIsLoading] = useState(true);
    const [processingMessage, setProcessingMessage] = useState('Initializing...');
    const [papaLoaded, setPapaLoaded] = useState(false);
    const [initialRedirectDone, setInitialRedirectDone] = useState(false);
    const [theme, setTheme] = useState(localStorage.getItem('theme') || 'system');
    const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
    
    // Advanced filter state
    const [poStatusFilter, setPoStatusFilter] = useState('Open');
    const [dateRange, setDateRange] = useState({ start: '', end: '' });

    const [itemsData, setItemsData] = useState<Item[]>([]);
    const [lotData, setLotData] = useState<Lot[]>([]);
    const [usageData, setUsageData] = useState<Usage[]>([]);
    const [poData, setPoData] = useState<PurchaseOrder[]>([]);
    const [salesData, setSalesData] = useState<SalesOrder[]>([]);
    const [vendorsData, setVendorsData] = useState<Vendor[]>([]);
    const [lastUpdated, setLastUpdated] = useState<string | null>(null);
    const [filesLoaded, setFilesLoaded] = useState<{ [key: string]: any }>({});
    const [mergedInventory, setMergedInventory] = useState<MergedInventoryItem[]>([]);

    const [anomalies, setAnomalies] = useState<AnomalyResult[]>([]);
    const [velocityAnalysis, setVelocityAnalysis] = useState<VelocityAnalysis[]>([]);
    const [smartReorderSuggestions, setSmartReorderSuggestions] = useState<SmartReorderSuggestion[]>([]);
    const [dataHealth, setDataHealth] = useState<DataHealthCheck[]>([]);
    
    const tabTitles: { [key: string]: string } = { upload: 'Upload Data', dashboard: 'Dashboard', inventory: 'Inventory Overview', anomalies: 'Anomaly Detection', reorder: 'Reorder Worksheet', orders: 'Purchase Orders', sales: 'Sales Orders', vendors: 'Vendors', tools: 'Sales Support Tools' };

    useEffect(() => {
        const applyTheme = () => {
            const root = window.document.documentElement;
            const systemPrefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
            if (theme === 'dark' || (theme === 'system' && systemPrefersDark)) {
                root.classList.add('dark');
            } else {
                root.classList.remove('dark');
            }
        };
        applyTheme();
        localStorage.setItem('theme', theme);
    }, [theme]);
    
    const toggleTheme = () => {
        setTheme(prevTheme => prevTheme === 'light' ? 'dark' : 'light');
    };

    const callGeminiAPI = async (prompt: string): Promise<string> => {
        try {
            if (!process.env.API_KEY) {
                throw new Error("API_KEY environment variable not set.");
            }
            const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
            const response: GenerateContentResponse = await ai.models.generateContent({ model: 'gemini-2.5-flash', contents: prompt });
            return response.text;
        } catch (e: any) {
            const errorMessage = e.message || "An unexpected error occurred.";
            console.error("Gemini API Error:", e);
            showNotification(`API Error: ${errorMessage}`, 'error');
            return `Error: ${errorMessage}`;
        }
    };
    const showNotification = (message: string, type = 'success') => { setNotification({ message, type, show: true }); setTimeout(() => setNotification({ message: '', type: '', show: false }), 4000); };
    const copyToClipboard = (text: string) => { const ta = document.createElement("textarea"); ta.value = text; ta.style.position = "fixed"; ta.style.left = "-9999px"; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); showNotification('Copied to clipboard!', 'info'); } catch (err) { showNotification('Failed to copy text.', 'error'); } document.body.removeChild(ta); };

    useEffect(() => {
        if ((window as any).Papa) {
            setPapaLoaded(true);
            setIsLoading(false);
            return;
        }
        const script = document.createElement('script');
        script.src = 'https://cdnjs.cloudflare.com/ajax/libs/PapaParse/5.3.2/papaparse.min.js';
        script.async = true;
        script.onload = () => {
            setPapaLoaded(true);
            setIsLoading(false);
        };
        script.onerror = () => {
            showNotification('Error loading data parser. Please refresh.', 'error');
            setIsLoading(false);
        };
        document.body.appendChild(script);
    }, []);

    useEffect(() => {
        if (isLoading) return;
        setProcessingMessage('Checking for saved data...');
        try {
            const savedData = localStorage.getItem('fsiDashboardData');
            if (savedData) {
                const data = JSON.parse(savedData);
                setItemsData(data.itemsData || []); setLotData(data.lotData || []); setUsageData(data.usageData || []); setPoData(data.poData || []);
                setSalesData(data.salesData || []); setVendorsData(data.vendorsData || []); setLastUpdated(data.lastUpdated); setFilesLoaded(data.filesLoaded || {});
                if ((data.lotData || []).length > 0 && (data.usageData || []).length > 0) { showNotification('Restored previous session data.', 'info'); setActiveTab('dashboard'); setInitialRedirectDone(true); }
            }
        } catch (error) { showNotification('Could not load saved data.', 'error'); localStorage.removeItem('fsiDashboardData'); }
        setProcessingMessage('');
    }, [isLoading]);

    useEffect(() => {
        if (lotData.length === 0 || usageData.length === 0) { setMergedInventory([]); return; }
        setProcessingMessage('Aggregating inventory data...');
        const timerId = setTimeout(() => {
            const result = runInventoryMergeLogic(lotData, itemsData, usageData, vendorsData, VENDOR_DETAILS, VENDOR_LEAD_TIMES);
            setMergedInventory(result); setProcessingMessage('');
        }, 10);
        return () => clearTimeout(timerId);
    }, [lotData, itemsData, usageData, vendorsData]);

    useEffect(() => {
        if (mergedInventory.length > 0) {
            setProcessingMessage('Running advanced analysis...');
            const timerId = setTimeout(() => {
                setAnomalies(detectInventoryAnomalies(mergedInventory, itemsData));
                setVelocityAnalysis(analyzeInventoryVelocity(mergedInventory));
                setSmartReorderSuggestions(generateSmartReorderSuggestions(mergedInventory, poData, salesData, VENDOR_LEAD_TIMES));
                setDataHealth(performDataHealthCheck(lotData, itemsData, usageData, mergedInventory));
                setProcessingMessage('');
            }, 10);
            return () => clearTimeout(timerId);
        }
    }, [mergedInventory, poData, salesData, lotData, itemsData, usageData]);

    const saveData = useCallback(() => {
        setProcessingMessage('Saving data...');
        try {
            const dataToSave = { itemsData, lotData, usageData, poData, salesData, vendorsData, lastUpdated, filesLoaded };
            localStorage.setItem('fsiDashboardData', JSON.stringify(dataToSave));
            showNotification('Session data saved successfully!');
        } catch (error) { showNotification('Error saving data.', 'error'); }
        setProcessingMessage('');
    }, [itemsData, lotData, usageData, poData, salesData, vendorsData, lastUpdated, filesLoaded]);

    const clearData = () => {
        setItemsData([]); setLotData([]); setUsageData([]); setPoData([]); setSalesData([]); setVendorsData([]);
        setLastUpdated(null); setFilesLoaded({}); setInitialRedirectDone(false);
        localStorage.removeItem('fsiDashboardData'); setActiveTab('upload'); showNotification('All data has been cleared.');
    };

    const handleFileUpload = (file: File, type: string) => {
        if (!papaLoaded) {
            showNotification('Data parser is not ready. Please wait.', 'info');
            return;
        }
        setProcessingMessage(`Parsing ${file.name}...`);
        (window as any).Papa.parse(file, {
            header: true,
            dynamicTyping: false,
            skipEmptyLines: true,
            complete: (results: any) => {
                const nonCriticalErrors = results.errors.filter((e: any) => e.code === 'TooFewFields' || e.code === 'TooManyFields');
                const criticalErrors = results.errors.filter((e: any) => e.code !== 'TooFewFields' && e.code !== 'TooManyFields');
                const hasData = results.data && results.data.length > 0;

                if (hasData) {
                    const sanitized = sanitizeData(results.data, type);
                    const actions: { [key: string]: any } = {
                        items: setItemsData,
                        lot: (data: any[]) => setLotData(dedupeLots(data)),
                        usage: setUsageData,
                        po: setPoData,
                        sales: setSalesData,
                        vendors: setVendorsData
                    };
                    actions[type]?.(sanitized);
                    setLastUpdated(new Date().toLocaleString());
                    setFilesLoaded((prev: any) => ({ ...prev, [type]: { name: file.name, count: sanitized.length } }));
                }

                if (criticalErrors.length > 0) {
                    const errorSummary = `Critical errors in ${file.name}. Data may be incomplete. See console.`;
                    showNotification(errorSummary, 'error');
                    console.error(`Critical PapaParse Errors for ${file.name}:`, criticalErrors);
                } else if (hasData) {
                    if (nonCriticalErrors.length > 0) {
                        const warningSummary = `Loaded ${results.data.length} rows from ${file.name}. Some rows were skipped.`;
                        showNotification(warningSummary, 'warning');
                        console.log(`Non-critical parsing issues for ${file.name} (skipped rows):`, nonCriticalErrors);
                    } else {
                        showNotification(`${file.name} (${results.data.length} rows) loaded as ${type.toUpperCase()}.`, 'success');
                    }
                } else {
                    showNotification(`${file.name} appears to be empty or has no valid data.`, 'info');
                }
                setProcessingMessage('');
            },
            error: (error: any) => {
                const errorMsg = `Failed to parse ${file.name}. Please check file format.`;
                showNotification(errorMsg, 'error');
                console.error(`Error parsing ${type} file:`, error);
                setProcessingMessage('');
            }
        });
    };

    const handleMassUpload = async (files: FileList) => {
        if (!papaLoaded) {
            showNotification('Data parser is not ready. Please wait.', 'info');
            return;
        }
        setProcessingMessage('Identifying and processing files...');
        const fileList = Array.from(files);

        const identificationPromises = fileList.map(file =>
            new Promise<{ file: File; type: string | null; error?: string }>(resolve => {
                (window as any).Papa.parse(file, {
                    header: true, preview: 1, skipEmptyLines: true,
                    complete: (results: any) => {
                        if (results.errors.length > 0 || !results.meta.fields || results.meta.fields.length === 0) {
                            return resolve({ file, type: null, error: results.errors[0]?.message || 'File is empty or has no headers.' });
                        }
                        const headers = results.meta.fields.map((h: string) => String(h).trim().toLowerCase());
                        let bestMatch = { type: null as string | null, score: 0 };
                        for (const [type, mapping] of Object.entries(allMappings)) {
                            let score = 0;
                            const allPossibleHeadersForType = new Set(Object.values(mapping).flat().map((h: string) => h.trim().toLowerCase()));
                            headers.forEach(header => { if (allPossibleHeadersForType.has(header)) { score++; } });
                            if (score > bestMatch.score) { bestMatch = { type, score }; }
                        }
                        const MIN_MATCH_THRESHOLD = 2;
                        if (bestMatch.type && bestMatch.score >= MIN_MATCH_THRESHOLD) {
                            resolve({ file, type: bestMatch.type });
                        } else {
                            resolve({ file, type: null, error: 'Could not determine file type.' });
                        }
                    },
                    error: (error: any) => resolve({ file, type: null, error: `File reading error: ${error.message}` }),
                });
            })
        );

        const identificationResults = await Promise.all(identificationPromises);
        const filesByType = new Map<string, File[]>();
        const criticalProcessingErrors: string[] = [];
        const nonCriticalProcessingIssues: string[] = [];

        identificationResults.forEach(result => {
            if (result.type) {
                if (!filesByType.has(result.type)) filesByType.set(result.type, []);
                filesByType.get(result.type)!.push(result.file);
            } else {
                criticalProcessingErrors.push(`Identification failed for ${result.file.name}: ${result.error || 'Unknown error'}`);
            }
        });

        const parseFile = (file: File) => new Promise<{ data: any[], errors: any[] }>((resolve) => {
            (window as any).Papa.parse(file, {
                header: true, dynamicTyping: false, skipEmptyLines: true,
                complete: (results: any) => resolve({ data: results.data, errors: results.errors }),
                error: (err: any) => resolve({ data: [], errors: [{ message: err.message, code: 'ReadError' }] }),
            });
        });

        const filesWithData = new Set<string>();

        for (const [type, filesToParse] of filesByType.entries()) {
            setProcessingMessage(`Parsing ${type} data (${filesToParse.length} file(s))...`);
            const parsingPromises = filesToParse.map(parseFile);
            const parsedFileResults = await Promise.all(parsingPromises);
            let combinedDataForType: any[] = [];

            parsedFileResults.forEach((result, index) => {
                const fileName = filesToParse[index].name;
                const nonCriticalErrors = result.errors.filter((e: any) => e.code === 'TooFewFields' || e.code === 'TooManyFields');
                const criticalErrors = result.errors.filter((e: any) => e.code !== 'TooFewFields' && e.code !== 'TooManyFields');

                if (result.data && result.data.length > 0) {
                    combinedDataForType = combinedDataForType.concat(result.data);
                    filesWithData.add(fileName);
                }

                criticalErrors.forEach((error: any) => {
                    criticalProcessingErrors.push(`In ${fileName}: ${error.message}` + (error.row ? ` on row ${error.row + 2}` : ''));
                });
                nonCriticalProcessingIssues.forEach((error: any) => {
                    nonCriticalProcessingIssues.push(`In ${fileName}: ${error.message}` + (error.row ? ` on row ${error.row + 2}` : ''));
                });
            });

            if (combinedDataForType.length > 0) {
                const sanitized = sanitizeData(combinedDataForType, type);
                const stateUpdateActions: { [key: string]: (data: any) => void } = {
                    items: setItemsData,
                    lot: (data: any[]) => setLotData(dedupeLots(data)),
                    usage: setUsageData, po: setPoData, sales: setSalesData, vendors: setVendorsData,
                };
                stateUpdateActions[type]?.(sanitized);
                setFilesLoaded(prev => ({ ...prev, [type]: { name: filesToParse.length > 1 ? `${filesToParse.length} files` : filesToParse[0].name, count: sanitized.length } }));
            }
        }
        
        setProcessingMessage('');
        const totalProcessedCount = filesWithData.size;

        if (criticalProcessingErrors.length > 0) {
            const errorSummary = `Processed ${totalProcessedCount} file(s) with critical errors. See console.`;
            showNotification(errorSummary, 'error');
            console.error("Mass upload critical errors:", [...new Set(criticalProcessingErrors)]);
        } else if (nonCriticalProcessingIssues.length > 0) {
            const warningSummary = `Processed ${totalProcessedCount} file(s). Some rows were skipped. See console.`;
            showNotification(warningSummary, 'warning');
            console.log("Mass upload non-critical issues (skipped rows):", [...new Set(nonCriticalProcessingIssues)]);
        } else if (totalProcessedCount > 0) {
            showNotification(`Successfully processed data from ${totalProcessedCount} file(s).`, 'success');
        } else {
            showNotification('Files were identified, but contained no valid data rows to process.', 'info');
        }

        if (filesWithData.size > 0) {
            setLastUpdated(new Date().toLocaleString());
        }
    };

    const dataLoaded = lotData.length > 0 && usageData.length > 0;
    useEffect(() => { if (dataLoaded && !initialRedirectDone) { setActiveTab('dashboard'); setInitialRedirectDone(true); } }, [dataLoaded, initialRedirectDone]);

    const calculateReorderQty = useCallback((item: MergedInventoryItem) => {
        if (item.rpl === 'No') { return { suggested: 0, daysOfSupply: Infinity, needsReorder: false, reorderPoint: 0, targetStock: 0 }; }
        const dailyUsage = (item.monthlyAvg || 0) / 30, leadTime = item.leadTime || VENDOR_LEAD_TIMES.DEFAULT, safetyStockDays = 7;
        const reorderPoint = Math.max(item.min || 0, (dailyUsage * leadTime) + (dailyUsage * safetyStockDays));
        const targetStock = reorderPoint + (item.monthlyAvg || 0); const suggested = Math.ceil(Math.max(0, targetStock - item.available));
        const daysOfSupply = dailyUsage > 0 ? Math.floor(item.available / dailyUsage) : Infinity; const needsReorder = item.available <= reorderPoint && suggested > 0;
        return { suggested, daysOfSupply, needsReorder, reorderPoint, targetStock };
    }, []);

    const inventoryForViewTab = useMemo(() => {
        const inventoryItemsSet = new Set(mergedInventory.map(i => i.item));
        
        const zeroInventoryItems: MergedInventoryItem[] = itemsData
            .filter(itemMaster => !inventoryItemsSet.has(itemMaster.item))
            .map((itemMaster, index) => {
                const packSize = Math.max(1, toNumber(itemMaster.packSize));
                const rawItemCost = toNumber(itemMaster.rawUnitCost);
                const unitCost = rawItemCost / packSize;
                const vendorCode = itemMaster.vendorCode;
                const vendor = VENDOR_DETAILS[vendorCode!]?.name || itemMaster.primaryVendor;

                return {
                    id: `zero-${itemMaster.item}-${index}`,
                    item: itemMaster.item,
                    description: itemMaster.description,
                    warehouse: '---', // Clear indicator for no warehouse
                    location: undefined,
                    locations: [],
                    onHand: 0,
                    committed: 0,
                    available: 0,
                    vendor: vendor,
                    vendorCode: vendorCode,
                    unitCost: unitCost,
                    inventoryValue: 0,
                    monthlyAvg: 0,
                    min: 0,
                    max: 0,
                    leadTime: VENDOR_LEAD_TIMES[vendor!] || VENDOR_LEAD_TIMES.DEFAULT,
                    category: itemMaster.category,
                    rpl: itemMaster.rpl !== undefined ? itemMaster.rpl : 'Yes',
                };
            });

        return [...mergedInventory, ...zeroInventoryItems];
    }, [mergedInventory, itemsData]);

    const filteredInventory = useMemo(() => {
        if (!inventoryForViewTab || inventoryForViewTab.length === 0) return [];
        let filtered = inventoryForViewTab;
        if (selectedWarehouse !== 'all') {
            filtered = filtered.filter(item => item.warehouse === selectedWarehouse);
        }
        if (searchTerm) {
            const searchLower = searchTerm.toLowerCase();
            filtered = filtered.filter(item =>
                item.item?.toLowerCase().includes(searchLower) ||
                item.description?.toLowerCase().includes(searchLower) ||
                item.vendor?.toLowerCase().includes(searchLower)
            );
        }
        return filtered;
    }, [inventoryForViewTab, selectedWarehouse, searchTerm]);

    const kpis = useMemo(() => {
        const inventoryForKpi = mergedInventory.filter(item => selectedWarehouse === 'all' || item.warehouse === selectedWarehouse);
        const suggestionsForKpi = smartReorderSuggestions.filter(s => selectedWarehouse === 'all' || s.warehouse === selectedWarehouse);
        const openPOsForKpi = poData.filter(po => po.status === 'Open' && (selectedWarehouse === 'all' || po.warehouse === selectedWarehouse));

        const totalValue = inventoryForKpi.reduce((sum, item) => sum + (item.inventoryValue || 0), 0);
        const totalSkus = new Set(inventoryForKpi.map(i => i.item)).size;
        const openPOsCount = new Set(openPOsForKpi.map(po => po.po)).size;
        const openPOValue = openPOsForKpi.reduce((sum, po) => sum + (parseFloat(String(po.openTotal || 0).replace(/[$,]/g, '')) || 0), 0);
        const activeVendors = new Set(inventoryForKpi.map(i => i.vendor).filter(Boolean)).size;
        return { totalValue, totalSkus, lowStockItems: suggestionsForKpi.length, openPOsCount, openPOValue, activeVendors };
    }, [mergedInventory, poData, smartReorderSuggestions, selectedWarehouse]);
    

    return (
        <div className="flex h-screen bg-background text-foreground">
            {(isLoading || processingMessage) && <LoadingSpinner message={processingMessage || 'Loading...'} />}
            {notification.show && <Notification message={notification.message} type={notification.type} onClose={() => setNotification({ ...notification, show: false })} />}
            
            <Sidebar 
                activeTab={activeTab} 
                setActiveTab={setActiveTab}
                dataLoaded={dataLoaded}
                isCollapsed={isSidebarCollapsed}
                setIsCollapsed={setIsSidebarCollapsed}
            />

            <div className="flex-1 flex flex-col overflow-hidden">
                <header className="flex items-center justify-between p-4 border-b border-border flex-shrink-0">
                    <div>
                        <h1 className="text-xl font-bold text-foreground">{tabTitles[activeTab]}</h1>
                        <p className="text-sm text-muted-foreground">Last Updated: {lastUpdated || 'Not yet'}</p>
                    </div>
                    <div className="flex items-center gap-2">
                         <button onClick={toggleTheme} className="p-2 rounded-full hover:bg-secondary transition-colors" aria-label="Toggle theme">
                            {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
                        </button>
                        <button onClick={saveData} className="action-button bg-primary text-primary-foreground"><Save size={16}/> Save Session</button>
                        <button onClick={clearData} className="action-button bg-destructive text-destructive-foreground"><Trash2 size={16}/> Clear Data</button>
                    </div>
                </header>

                 {dataLoaded && activeTab !== 'upload' && activeTab !== 'dashboard' && (
                    <div className="p-4 border-b border-border bg-background/95 backdrop-blur-sm sticky top-0 z-10">
                        <div className="flex flex-wrap items-center gap-4">
                            <div className="flex-grow min-w-[250px] max-w-lg"><SearchBar term={searchTerm} onSearch={setSearchTerm} tab={activeTab} /></div>
                            <AdvancedFilters activeTab={activeTab} poStatusFilter={poStatusFilter} onPoStatusChange={setPoStatusFilter} dateRange={dateRange} onDateChange={setDateRange} />
                            <div className="flex-grow md:flex-grow-0"><WarehouseSelector selected={selectedWarehouse} onChange={setSelectedWarehouse} /></div>
                        </div>
                    </div>
                )}


                <main className="flex-1 overflow-y-auto p-4 sm:p-6">
                    {activeTab === 'upload' && <UploadTab handleFileUpload={handleFileUpload} filesLoaded={filesLoaded} papaLoaded={papaLoaded} handleMassUpload={handleMassUpload} />}
                    {dataLoaded ? (
                        <>
                            {activeTab === 'dashboard' && <DashboardTab kpis={kpis} dataHealth={dataHealth} anomalies={anomalies} velocityAnalysis={velocityAnalysis} setActiveTab={setActiveTab} inventory={mergedInventory} />}
                            {activeTab === 'inventory' && <InventoryTab inventory={filteredInventory} calculateReorderQty={calculateReorderQty} callGeminiAPI={callGeminiAPI} velocityAnalysis={velocityAnalysis} anomalies={anomalies} showNotification={showNotification} salesData={salesData} />}
                            {activeTab === 'anomalies' && <AnomaliesTab anomalies={anomalies} />}
                            {activeTab === 'reorder' && <ReorderWorksheet smartReorderSuggestions={smartReorderSuggestions} mergedInventory={mergedInventory} showNotification={showNotification} callGeminiAPI={callGeminiAPI} copyToClipboard={copyToClipboard} searchTerm={searchTerm} selectedWarehouse={selectedWarehouse} />}
                            {activeTab === 'orders' && <OrdersTab orders={poData} searchTerm={searchTerm} poStatusFilter={poStatusFilter} dateRange={dateRange} selectedWarehouse={selectedWarehouse} />}
                            {activeTab === 'sales' && <SalesOrdersTab salesData={salesData} searchTerm={searchTerm} dateRange={dateRange} selectedWarehouse={selectedWarehouse} />}
                            {activeTab === 'vendors' && <VendorsTab inventory={mergedInventory} itemsData={itemsData} vendorsData={vendorsData} calculateReorderQty={calculateReorderQty} searchTerm={searchTerm} />}
                            {activeTab === 'tools' && <SalesSupportTab inventory={mergedInventory} showNotification={showNotification} callGeminiAPI={callGeminiAPI} copyToClipboard={copyToClipboard} poData={poData}/>}
                        </>
                    ) : ( activeTab !== 'upload' && <div className="text-center p-8 text-muted-foreground">Please upload Lot and Usage data to begin.</div> )}
                </main>
            </div>
        </div>
    );
};

const root = ReactDOM.createRoot(document.getElementById('root') as HTMLElement);
root.render(<React.StrictMode><FSIDashboard /></React.StrictMode>);