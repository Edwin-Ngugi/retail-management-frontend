// src/components/StockCountManagement.jsx
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import API from '../api';

export default function StockCountManagement({ items = [], selectedBranch, onReconciliationSuccess }) {
  const storageKey = useMemo(
    () => `stock_count_draft_${selectedBranch || 'default'}`,
    [selectedBranch]
  );

  const readDraft = useCallback((key) => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }, []);

  const [countDate, setCountDate] = useState(() => {
    const draft = readDraft(`stock_count_draft_${selectedBranch || 'default'}`);
    return draft?.countDate || new Date().toISOString().split('T')[0];
  });
  const [auditorName, setAuditorName] = useState(() => {
    const draft = readDraft(`stock_count_draft_${selectedBranch || 'default'}`);
    return draft?.auditorName || '';
  });
  const [notes, setNotes] = useState(() => {
    const draft = readDraft(`stock_count_draft_${selectedBranch || 'default'}`);
    return draft?.notes || '';
  });

  // Physical Counts Map: { [itemId]: physicalCountQuantity }
  const [physicalCounts, setPhysicalCounts] = useState(() => {
    const draft = readDraft(`stock_count_draft_${selectedBranch || 'default'}`);
    return draft?.counts || {};
  });

  const [lastSavedAt, setLastSavedAt] = useState(() => {
    const draft = readDraft(`stock_count_draft_${selectedBranch || 'default'}`);
    return draft?.updatedAt || null;
  });

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');

  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', message: '' });

  // History / Past Stock Count Audits
  const [countHistory, setCountHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [activeTab, setActiveTab] = useState('COUNT'); // 'COUNT' | 'HISTORY'

  const isHydratingBranchRef = useRef(false);
  const safeItems = Array.isArray(items) ? items : [];

  /* ================= RESTORE DRAFT WHEN BRANCH CHANGES ================= */
  useEffect(() => {
    isHydratingBranchRef.current = true;
    const draft = readDraft(storageKey);

    setCountDate(draft?.countDate || new Date().toISOString().split('T')[0]);
    setAuditorName(draft?.auditorName || '');
    setNotes(draft?.notes || '');
    setPhysicalCounts(draft?.counts || {});
    setLastSavedAt(draft?.updatedAt || null);

    const timer = setTimeout(() => {
      isHydratingBranchRef.current = false;
    }, 0);
    return () => clearTimeout(timer);
  }, [storageKey, readDraft]);

  /* ================= AUTO-SAVE DRAFT TO LOCALSTORAGE ================= */
  useEffect(() => {
    if (isHydratingBranchRef.current) return;

    const hasCounts = Object.values(physicalCounts).some(
      (v) => v !== '' && v !== null && v !== undefined
    );
    const hasMeta = Boolean(notes.trim()) || Boolean(auditorName.trim());

    try {
      if (hasCounts || hasMeta) {
        const nowIso = new Date().toISOString();
        localStorage.setItem(
          storageKey,
          JSON.stringify({
            countDate,
            auditorName,
            notes,
            counts: physicalCounts,
            updatedAt: nowIso,
          })
        );
        setLastSavedAt(nowIso);
      } else {
        localStorage.removeItem(storageKey);
        setLastSavedAt(null);
      }
    } catch (err) {
      console.warn('Unable to persist stock count draft to localStorage:', err);
    }
  }, [storageKey, countDate, auditorName, notes, physicalCounts]);

  /* ================= FETCH STOCK COUNT HISTORY ================= */
  const fetchCountHistory = useCallback(async () => {
    if (!selectedBranch) return;
    setLoadingHistory(true);
    try {
      const res = await API.get(`stock-counts/?branch=${encodeURIComponent(selectedBranch)}`);
      const data = Array.isArray(res.data) ? res.data : res.data.results || [];
      setCountHistory(data);
    } catch (err) {
      console.error('Failed to fetch stock count history:', err);
    } finally {
      setLoadingHistory(false);
    }
  }, [selectedBranch]);

  useEffect(() => {
    fetchCountHistory();
  }, [fetchCountHistory]);

  /* ================= FILTERED ITEMS ================= */
  const categories = useMemo(() => {
    const set = new Set();
    safeItems.forEach((item) => {
      if (item.category) set.add(item.category);
    });
    return Array.from(set);
  }, [safeItems]);

  const filteredItems = useMemo(() => {
    return safeItems.filter((item) => {
      const nameMatch =
        (item.name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (item.code || '').toLowerCase().includes(searchQuery.toLowerCase());
      const catMatch = categoryFilter === 'ALL' || item.category === categoryFilter;
      return nameMatch && catMatch;
    });
  }, [safeItems, searchQuery, categoryFilter]);

  /* ================= HANDLERS ================= */
  const handleQuantityChange = (itemId, val) => {
    setPhysicalCounts((prev) => {
      const next = { ...prev };
      if (val === '' || val === null || val === undefined) {
        delete next[itemId];
      } else {
        next[itemId] = val;
      }
      return next;
    });
  };

  const handleClearDraft = () => {
    localStorage.removeItem(storageKey);
    setPhysicalCounts({});
    setAuditorName('');
    setNotes('');
    setLastSavedAt(null);
    setFeedback({ type: '', message: '' });
  };

  // Helper to calculate total count statistics
  const countStats = useMemo(() => {
    let countedItemsCount = 0;
    let totalDiscrepancies = 0;
    let totalShortage = 0;
    let totalSurplus = 0;

    Object.entries(physicalCounts).forEach(([itemId, val]) => {
      if (val !== '' && !isNaN(val)) {
        countedItemsCount++;
        const item = safeItems.find((i) => String(i.id) === String(itemId));
        if (item) {
          const sysQty = Number(item.remaining_stock ?? item.quantity ?? 0);
          const physQty = Number(val);
          const diff = physQty - sysQty;

          if (diff !== 0) {
            totalDiscrepancies++;
            if (diff < 0) totalShortage += Math.abs(diff);
            else totalSurplus += diff;
          }
        }
      }
    });

    return { countedItemsCount, totalDiscrepancies, totalShortage, totalSurplus };
  }, [physicalCounts, safeItems]);

  /* ================= SUBMIT STOCK RECONCILIATION ================= */
  const handleSubmitReconciliation = async (e) => {
    e.preventDefault();
    setFeedback({ type: '', message: '' });

    if (!selectedBranch) {
      setFeedback({ type: 'error', message: 'Please select a branch first.' });
      return;
    }

    // Build payload of counted items
    const auditItems = [];
    Object.entries(physicalCounts).forEach(([itemId, val]) => {
      if (val !== '' && !isNaN(val)) {
        const item = safeItems.find((i) => String(i.id) === String(itemId));
        if (item) {
          const systemQty = Number(item.remaining_stock ?? item.quantity ?? 0);
          const physicalQty = Number(val);
          auditItems.push({
            item: Number(itemId),
            item_id: Number(itemId),
            system_stock: systemQty,
            system_quantity: systemQty,
            physical_count: physicalQty,
            physical_quantity: physicalQty,
            variance: physicalQty - systemQty,
          });
        }
      }
    });

    if (auditItems.length === 0) {
      setFeedback({
        type: 'error',
        message: 'Please enter physical count values for at least one item before reconciling.',
      });
      return;
    }

    setSubmitting(true);

    try {
      const payload = {
        branch: selectedBranch,
        count_date: countDate,
        auditor_name: auditorName.trim(),
        notes: notes.trim(),
        items: auditItems,
        auto_reconcile: true,
      };

      await API.post('stock-counts/', payload);

      // Clear persisted draft ONLY after backend reconciliation succeeds
      localStorage.removeItem(storageKey);
      setPhysicalCounts({});
      setAuditorName('');
      setNotes('');
      setLastSavedAt(null);

      setFeedback({
        type: 'success',
        message: `Stock Audit & Reconciliation completed! Adjusted ${countStats.totalDiscrepancies} discrepant item(s).`,
      });

      fetchCountHistory();
      if (onReconciliationSuccess) onReconciliationSuccess();
    } catch (err) {
      console.error('Failed to submit stock count reconciliation:', err);
      const errMsg =
        err?.response?.data?.detail ||
        err?.response?.data?.error ||
        'Failed to process stock reconciliation.';
      setFeedback({ type: 'error', message: errMsg });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto font-sans space-y-6">
      {/* Header Banner */}
      <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-xs flex flex-wrap justify-between items-center gap-4">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900 tracking-tight">
            Physical Stock Take & Reconciliation
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Compare physical inventory counts against system records and automatically post inventory adjustments.
          </p>
        </div>

        {/* Tab Switcher */}
        <div className="flex bg-slate-100 p-1 rounded-2xl">
          <button
            type="button"
            onClick={() => setActiveTab('COUNT')}
            className={`px-4 py-2 text-xs font-bold rounded-xl transition cursor-pointer ${
              activeTab === 'COUNT'
                ? 'bg-white text-teal-800 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Stock Count Entry
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('HISTORY')}
            className={`px-4 py-2 text-xs font-bold rounded-xl transition cursor-pointer ${
              activeTab === 'HISTORY'
                ? 'bg-white text-teal-800 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Reconciliation History
          </button>
        </div>
      </div>

      {feedback.message && (
        <div
          className={`p-4 rounded-2xl text-xs font-bold border ${
            feedback.type === 'error'
              ? 'bg-rose-50 text-rose-800 border-rose-200'
              : 'bg-emerald-50 text-emerald-800 border-emerald-200'
          }`}
        >
          {feedback.message}
        </div>
      )}

      {/* TAB 1: STOCK COUNT ENTRY */}
      {activeTab === 'COUNT' && (
        <div className="space-y-6">
          {/* Audit Summary Dashboard Badges */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                Items Counted
              </span>
              <span className="text-xl font-black font-mono text-slate-900">
                {countStats.countedItemsCount}
              </span>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                Discrepancies
              </span>
              <span
                className={`text-xl font-black font-mono ${
                  countStats.totalDiscrepancies > 0 ? 'text-amber-600' : 'text-slate-900'
                }`}
              >
                {countStats.totalDiscrepancies}
              </span>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                Total Shortage (-)
              </span>
              <span className="text-xl font-black font-mono text-rose-700">
                -{Number(countStats.totalShortage.toFixed(3))}
              </span>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                Total Surplus (+)
              </span>
              <span className="text-xl font-black font-mono text-emerald-700">
                +{Number(countStats.totalSurplus.toFixed(3))}
              </span>
            </div>
          </div>

          <form onSubmit={handleSubmitReconciliation} className="space-y-6">
            {/* Header Controls & Auditor Info */}
            <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-xs grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs items-end">
              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                  Count Date *
                </label>
                <input
                  type="date"
                  value={countDate}
                  onChange={(e) => setCountDate(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 font-semibold text-slate-900 outline-none focus:ring-2 focus:ring-teal-500 cursor-pointer"
                  required
                />
              </div>

              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                  Audit Notes / Reason
                </label>
                <input
                  type="text"