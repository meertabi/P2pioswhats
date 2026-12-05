import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Edit3,
  Eye,
  EyeOff,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { ExclusiveEmojiItem } from '../types/index.ts';
import { adminApiRequest } from '../lib/api.ts';
import { fetchExclusiveCatalog } from '../lib/exclusiveEmojis.ts';
import { useToast } from '../context/ToastContext.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';

const SUGGESTED_CATEGORIES = ['Brands', 'Crypto', 'Anime Faces'];

export function AdminExclusivesTab() {
  const { showToast } = useToast();
  const [emojis, setEmojis] = useState<ExclusiveEmojiItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');

  // Create form state
  const [newName, setNewName] = useState('');
  const [newShortcode, setNewShortcode] = useState('');
  const [newCategory, setNewCategory] = useState('Brands');
  const [newKeywords, setNewKeywords] = useState('');
  const [newIsBeta, setNewIsBeta] = useState(false);
  const [newFile, setNewFile] = useState<File | null>(null);
  const [newPreviewUrl, setNewPreviewUrl] = useState<string | null>(null);
  const [submittingNew, setSubmittingNew] = useState(false);

  // Edit state
  const [editingItem, setEditingItem] = useState<ExclusiveEmojiItem | null>(null);
  const [editName, setEditName] = useState('');
  const [editShortcode, setEditShortcode] = useState('');
  const [editCategory, setEditCategory] = useState('Brands');
  const [editKeywords, setEditKeywords] = useState('');
  const [editIsBeta, setEditIsBeta] = useState(false);
  const [editIsActive, setEditIsActive] = useState(true);
  const [editFile, setEditFile] = useState<File | null>(null);
  const [editPreviewUrl, setEditPreviewUrl] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const [reordering, setReordering] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ExclusiveEmojiItem | null>(null);

  const loadExclusives = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApiRequest<{ emojis: ExclusiveEmojiItem[] }>('/khuljasimsim/exclusives');
      setEmojis(Array.isArray(res.emojis) ? res.emojis : []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load exclusive emojis.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadExclusives();
  }, [loadExclusives]);

  useEffect(() => {
    return () => {
      if (newPreviewUrl) URL.revokeObjectURL(newPreviewUrl);
    };
  }, [newPreviewUrl]);

  useEffect(() => {
    return () => {
      if (editPreviewUrl) URL.revokeObjectURL(editPreviewUrl);
    };
  }, [editPreviewUrl]);

  const categories = useMemo(() => {
    const set = new Set<string>(['All', ...SUGGESTED_CATEGORIES]);
    for (const item of emojis) {
      if (item.category) set.add(item.category);
    }
    return Array.from(set);
  }, [emojis]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return emojis.filter((item) => {
      if (categoryFilter !== 'All' && item.category !== categoryFilter) return false;
      if (!q) return true;
      const hay = `${item.name} ${item.shortcode} ${item.category} ${item.keywords.join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [categoryFilter, emojis, search]);

  const handleNewFileChange = (file: File | null) => {
    if (newPreviewUrl) URL.revokeObjectURL(newPreviewUrl);
    setNewFile(file);
    setNewPreviewUrl(file ? URL.createObjectURL(file) : null);
  };

  const handleEditFileChange = (file: File | null) => {
    if (editPreviewUrl) URL.revokeObjectURL(editPreviewUrl);
    setEditFile(file);
    setEditPreviewUrl(file ? URL.createObjectURL(file) : null);
  };

  const openEditModal = (item: ExclusiveEmojiItem) => {
    if (editPreviewUrl) URL.revokeObjectURL(editPreviewUrl);
    setEditingItem(item);
    setEditName(item.name);
    setEditShortcode(item.shortcode);
    setEditCategory(item.category);
    setEditKeywords(item.keywords.join(', '));
    setEditIsBeta(item.isBeta);
    setEditIsActive(item.isActive);
    setEditFile(null);
    setEditPreviewUrl(null);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFile) {
      showToast('Select a transparent PNG or WebP emoji image first.', 'error');
      return;
    }
    if (!newName.trim()) {
      showToast('Enter an emoji display name.', 'error');
      return;
    }

    setSubmittingNew(true);
    try {
      const form = new FormData();
      form.append('name', newName.trim());
      if (newShortcode.trim()) form.append('shortcode', newShortcode.trim());
      form.append('category', newCategory.trim() || 'Brands');
      form.append('keywords', newKeywords.trim());
      form.append('isBeta', newIsBeta ? 'true' : 'false');
      form.append('isActive', 'true');
      form.append('image', newFile);

      const res = await adminApiRequest<{ ok: boolean; emojis: ExclusiveEmojiItem[] }>(
        '/khuljasimsim/exclusives',
        { method: 'POST', body: form }
      );
      setEmojis(res.emojis || []);
      setNewName('');
      setNewShortcode('');
      setNewKeywords('');
      setNewIsBeta(false);
      handleNewFileChange(null);
      void fetchExclusiveCatalog(true);
      showToast('P2P Exclusive emoji added and published live.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to upload exclusive emoji.', 'error');
    } finally {
      setSubmittingNew(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem) return;
    setSavingEdit(true);
    try {
      const form = new FormData();
      form.append('name', editName.trim());
      form.append('shortcode', editShortcode.trim());
      form.append('category', editCategory.trim() || 'Brands');
      form.append('keywords', editKeywords.trim());
      form.append('isBeta', editIsBeta ? 'true' : 'false');
      form.append('isActive', editIsActive ? 'true' : 'false');
      if (editFile) {
        form.append('image', editFile);
      }

      const res = await adminApiRequest<{ ok: boolean; emojis: ExclusiveEmojiItem[] }>(
        `/khuljasimsim/exclusives/${editingItem.id}`,
        { method: 'PATCH', body: form }
      );
      setEmojis(res.emojis || []);
      setEditingItem(null);
      handleEditFileChange(null);
      void fetchExclusiveCatalog(true);
      showToast('Exclusive emoji updated.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update exclusive emoji.', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleActive = async (item: ExclusiveEmojiItem) => {
    try {
      const res = await adminApiRequest<{ ok: boolean; emojis: ExclusiveEmojiItem[] }>(
        `/khuljasimsim/exclusives/${item.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isActive: !item.isActive }),
        }
      );
      setEmojis(res.emojis || []);
      void fetchExclusiveCatalog(true);
      showToast(
        !item.isActive ? `${item.name} shown in picker.` : `${item.name} hidden from picker.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not toggle emoji visibility.', 'error');
    }
  };

  const handleMove = async (itemId: string, direction: -1 | 1) => {
    const idx = emojis.findIndex((e) => e.id === itemId);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= emojis.length) return;

    const reordered = [...emojis];
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(targetIdx, 0, moved);
    setEmojis(reordered);

    setReordering(true);
    try {
      const res = await adminApiRequest<{ ok: boolean; emojis: ExclusiveEmojiItem[] }>(
        '/khuljasimsim/exclusives/reorder',
        {
          method: 'POST',
          body: JSON.stringify({ orderedIds: reordered.map((e) => e.id) }),
        }
      );
      setEmojis(res.emojis || reordered);
      void fetchExclusiveCatalog(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save emoji order.', 'error');
      void loadExclusives();
    } finally {
      setReordering(false);
    }
  };

  const handleRestoreDefaults = async () => {
    setRestoring(true);
    try {
      const res = await adminApiRequest<{ ok: boolean; restored: number; emojis: ExclusiveEmojiItem[] }>(
        '/khuljasimsim/exclusives/restore-defaults',
        { method: 'POST' }
      );
      setEmojis(res.emojis || []);
      void fetchExclusiveCatalog(true);
      showToast(
        res.restored > 0
          ? `Restored ${res.restored} built-in P2P Exclusive emoji(s).`
          : 'All built-in P2P Exclusive emojis are already present.',
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to restore defaults.', 'error');
    } finally {
      setRestoring(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      const res = await adminApiRequest<{ ok: boolean; emojis: ExclusiveEmojiItem[] }>(
        `/khuljasimsim/exclusives/${target.id}`,
        { method: 'DELETE' }
      );
      setEmojis(res.emojis || []);
      void fetchExclusiveCatalog(true);
      showToast(`Deleted ${target.name}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete emoji.', 'error');
    }
  };

  const suggestedCodePreview = useMemo(() => {
    const raw = (newShortcode.trim() || newName.trim() || 'custom')
      .toLowerCase()
      .replace(/^:+|:+$/g, '')
      .replace(/[^a-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const withPrefix = raw.startsWith('p2p_') ? raw : `p2p_${raw || 'custom'}`;
    return `:${withPrefix.slice(0, 36)}:`;
  }, [newName, newShortcode]);

  return (
    <div className="space-y-6">
      {/* Upload & Live Inline Preview Form */}
      <form
        onSubmit={handleCreateSubmit}
        className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-display font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#00A884]" />
              Add P2P Exclusive Inline Emoji
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Upload transparent PNG or WebP artwork (optimized automatically to 128px WebP; rendered at 22px inline inside encrypted chats).
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRestoreDefaults}
              disabled={restoring}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 min-h-[38px] disabled:opacity-60"
            >
              <RotateCcw className={`w-3.5 h-3.5 ${restoring ? 'animate-spin' : ''}`} />
              Restore Built-in Pack
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* File Dropzone + Dual Light/Dark Live Inline Preview */}
          <div className="lg:col-span-5 space-y-3">
            <label className="block border border-dashed border-slate-300 dark:border-slate-700 hover:border-[#00A884] rounded-xl p-4 cursor-pointer bg-slate-50/70 dark:bg-[#202C33]/60 transition-colors">
              <input
                type="file"
                accept="image/png,image/webp,.png,.webp"
                onChange={(e) => handleNewFileChange(e.target.files?.[0] || null)}
                className="hidden"
              />
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0">
                  {newPreviewUrl ? (
                    <img src={newPreviewUrl} alt="Preview" className="w-9 h-9 object-contain" />
                  ) : (
                    <Upload className="w-5 h-5 text-[#00A884]" />
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                    {newFile ? newFile.name : 'Choose transparent PNG / WebP'}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Max 1 MB · Transparent background recommended
                  </p>
                </div>
              </div>
            </label>

            {/* Live Inline Size Preview (22px inside chat bubbles) */}
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700/70 space-y-2">
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Inline Message Size Preview (22px baseline)
              </p>
              <div className="grid grid-cols-2 gap-2">
                <div className="px-3 py-2 rounded-xl bg-[#D9FDD3] text-slate-900 text-xs leading-relaxed">
                  Hey check this{' '}
                  {newPreviewUrl ? (
                    <img
                      src={newPreviewUrl}
                      alt="Light preview"
                      className="inline-block w-[22px] h-[22px] align-[-0.24em] object-contain mx-0.5"
                    />
                  ) : (
                    <span className="inline-block w-[22px] h-[22px] align-[-0.24em] rounded bg-[#00A884]/20 mx-0.5" />
                  )}{' '}
                  cool!
                </div>
                <div className="px-3 py-2 rounded-xl bg-[#202C33] text-slate-100 border border-slate-700 text-xs leading-relaxed">
                  Hey check this{' '}
                  {newPreviewUrl ? (
                    <img
                      src={newPreviewUrl}
                      alt="Dark preview"
                      className="inline-block w-[22px] h-[22px] align-[-0.24em] object-contain mx-0.5"
                    />
                  ) : (
                    <span className="inline-block w-[22px] h-[22px] align-[-0.24em] rounded bg-[#00A884]/25 mx-0.5" />
                  )}{' '}
                  cool!
                </div>
              </div>
            </div>
          </div>

          {/* Metadata Inputs */}
          <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Emoji Name
              </label>
              <input
                type="text"
                maxLength={48}
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Oreki Confused"
                className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Shortcode Token
              </label>
              <input
                type="text"
                maxLength={40}
                value={newShortcode}
                onChange={(e) => setNewShortcode(e.target.value)}
                placeholder={suggestedCodePreview}
                className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Category
              </label>
              <input
                type="text"
                list="exclusive-categories-list"
                maxLength={32}
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                placeholder="Brands, Crypto, Anime Faces..."
                className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
              <datalist id="exclusive-categories-list">
                {categories
                  .filter((c) => c !== 'All')
                  .map((c) => (
                    <option key={c} value={c} />
                  ))}
              </datalist>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Search Keywords
              </label>
              <input
                type="text"
                maxLength={200}
                value={newKeywords}
                onChange={(e) => setNewKeywords(e.target.value)}
                placeholder="hyouka anime cute smile"
                className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
            </div>

            <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newIsBeta}
                  onChange={(e) => setNewIsBeta(e.target.checked)}
                  className="w-4 h-4 rounded accent-[#00A884]"
                />
                Mark as (Beta) emoji (e.g. Anime Faces)
              </label>

              <button
                type="submit"
                disabled={submittingNew || !newFile}
                className="px-4 py-2.5 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 min-h-[42px]"
              >
                <Plus className="w-4 h-4" />
                {submittingNew ? 'Uploading & Publishing...' : 'Add Exclusive Emoji'}
              </button>
            </div>
          </div>
        </div>
      </form>

      {/* Catalog Management List */}
      <div className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-display font-semibold text-slate-900 dark:text-white">
              P2P Exclusives Catalog ({emojis.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Reorder display sequence, edit metadata or artwork, toggle visibility, or remove emojis.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search catalog..."
                className="pl-8 pr-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-xs font-medium"
            >
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => void loadExclusives()}
              disabled={loading}
              aria-label="Refresh exclusive catalog"
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {loading && emojis.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500">
            Loading P2P Exclusives catalog...
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500">
            No exclusive emojis match your filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-3">Order</th>
                  <th className="py-2.5 px-3">Preview (22px / 36px)</th>
                  <th className="py-2.5 px-3">Name &amp; Shortcode</th>
                  <th className="py-2.5 px-3">Category</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 pl-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                {filtered.map((item) => {
                  const globalIdx = emojis.findIndex((e) => e.id === item.id);
                  const canMove = !search.trim() && categoryFilter === 'All';
                  return (
                    <tr
                      key={item.id}
                      className={`hover:bg-slate-50/80 dark:hover:bg-[#202C33]/50 ${
                        !item.isActive ? 'opacity-55' : ''
                      }`}
                    >
                      <td className="py-2.5 pr-3 font-mono tabular-nums whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <span className="w-6 text-slate-400">#{globalIdx + 1}</span>
                          {canMove && (
                            <>
                              <button
                                type="button"
                                disabled={reordering || globalIdx === 0}
                                onClick={() => void handleMove(item.id, -1)}
                                aria-label={`Move ${item.name} up`}
                                className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-700 disabled:opacity-30"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={reordering || globalIdx === emojis.length - 1}
                                onClick={() => void handleMove(item.id, 1)}
                                aria-label={`Move ${item.name} down`}
                                className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-700 disabled:opacity-30"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div className="inline-flex items-center gap-2.5">
                          <span
                            title="22px inline bubble preview"
                            className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-[#D9FDD3] dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700"
                          >
                            <img
                              src={item.imageUrl}
                              alt={item.name}
                              className="w-[22px] h-[22px] object-contain"
                            />
                          </span>
                          <img
                            src={item.imageUrl}
                            alt={item.name}
                            className="w-9 h-9 object-contain"
                          />
                        </div>
                      </td>

                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                          <span>{item.name}</span>
                          {item.isBeta && (
                            <span className="text-[10px] font-mono text-amber-600 dark:text-amber-400">
                              (beta)
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {item.shortcode}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap text-slate-700 dark:text-slate-300">
                        {item.category}
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => void handleToggleActive(item)}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold ${
                            item.isActive
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {item.isActive ? (
                            <>
                              <Eye className="w-3 h-3" /> Active
                            </>
                          ) : (
                            <>
                              <EyeOff className="w-3 h-3" /> Hidden
                            </>
                          )}
                        </button>
                      </td>

                      <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(item)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(item)}
                            aria-label={`Delete ${item.name}`}
                            className="p-1.5 rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Edit Modal */}
      {editingItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-lg rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 shadow-2xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-display font-bold text-slate-900 dark:text-white">
                Edit Exclusive Emoji
              </h3>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-4 p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700">
              <img
                src={editPreviewUrl || editingItem.imageUrl}
                alt={editName}
                className="w-12 h-12 object-contain shrink-0"
              />
              <div className="flex-1 min-w-0 space-y-1">
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Inline 22px preview:{' '}
                  <img
                    src={editPreviewUrl || editingItem.imageUrl}
                    alt=""
                    className="inline-block w-[22px] h-[22px] align-[-0.24em] object-contain mx-0.5"
                  />
                </p>
                <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#00A884] cursor-pointer hover:underline">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{editFile ? editFile.name : 'Replace PNG / WebP image'}</span>
                  <input
                    type="file"
                    accept="image/png,image/webp,.png,.webp"
                    onChange={(e) => handleEditFileChange(e.target.files?.[0] || null)}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Name
                </label>
                <input
                  type="text"
                  required
                  maxLength={48}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Shortcode
                </label>
                <input
                  type="text"
                  required
                  maxLength={40}
                  value={editShortcode}
                  onChange={(e) => setEditShortcode(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Category
                </label>
                <input
                  type="text"
                  list="exclusive-categories-list"
                  maxLength={32}
                  value={editCategory}
                  onChange={(e) => setEditCategory(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Keywords
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={editKeywords}
                  onChange={(e) => setEditKeywords(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-5 pt-1">
              <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={editIsBeta}
                  onChange={(e) => setEditIsBeta(e.target.checked)}
                  className="w-4 h-4 rounded accent-[#00A884]"
                />
                Beta tag
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={editIsActive}
                  onChange={(e) => setEditIsActive(e.target.checked)}
                  className="w-4 h-4 rounded accent-[#00A884]"
                />
                Active in Emoji Picker
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="px-4 py-2 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Check className="w-3.5 h-3.5" />
                {savingEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete ${deleteTarget?.name || 'emoji'}?`}
        description="Removes this exclusive emoji from the picker and asset catalog. Existing messages containing its shortcode will gracefully show the fallback text."
        confirmLabel="Delete Emoji"
        destructive
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
