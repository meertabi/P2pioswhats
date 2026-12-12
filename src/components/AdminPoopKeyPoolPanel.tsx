import React, { useCallback, useEffect, useState } from 'react';
import { Layers, Loader2, PlayCircle, RefreshCw } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';

interface PoolSlot {
  slot: number;
  envName: string;
  configured: boolean;
  duplicateOfEarlierSlot: boolean;
  parked: boolean;
  parkedSeconds: number;
  parkedReason: string;
  activeJobs: number;
  requestsInFlight: number;
  requestsPerJob: number;
}

interface PoolResponse {
  capacity: number;
  keys: PoolSlot[];
}

interface TestResult {
  slot: number;
  ok: boolean;
  ms: number;
  error?: string;
}

/** Live view of the Nova (SubQ AI) & Poop (beta) key pools: which key serves how many users, plus one-click key test. */
export function AdminPoopKeyPoolPanel() {
  const { showToast } = useToast();
  const [selectedPool, setSelectedPool] = useState<'nova' | 'poop'>('nova');
  const [pool, setPool] = useState<PoolResponse | null>(null);
  const [testing, setTesting] = useState(false);
  const [tests, setTests] = useState<Record<number, TestResult>>({});

  const endpointPrefix =
    selectedPool === 'nova'
      ? '/khuljasimsim/translate/nova-key-pool'
      : '/khuljasimsim/translate/poop-key-pool';

  const load = useCallback(async () => {
    try {
      const res = await adminApiRequest<PoolResponse>(endpointPrefix);
      setPool(res);
    } catch {
      // keep the last known state
    }
  }, [endpointPrefix]);

  useEffect(() => {
    setTests({});
    void load();
    const id = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(id);
  }, [load]);

  const runTest = async () => {
    setTesting(true);
    try {
      const res = await adminApiRequest<{ results: TestResult[] }>(`${endpointPrefix}/test`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const map: Record<number, TestResult> = {};
      for (const r of res.results || []) map[r.slot] = r;
      setTests(map);
      const okCount = (res.results || []).filter((r) => r.ok).length;
      const label = selectedPool === 'nova' ? 'Nova' : 'Poop';
      showToast(`${okCount} of ${(res.results || []).length} ${label} keys are working.`, okCount ? 'success' : 'error');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Key test failed.', 'error');
    } finally {
      setTesting(false);
    }
  };

  const configured = pool?.keys.filter((k) => k.configured) ?? [];

  return (
    <div className="rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#00A884]" />
            {selectedPool === 'nova' ? 'Nova (SubQ AI) Key Pool' : 'Poop (beta) Key Pool'}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Each new user gets the least busy key. Users who share a key split its {pool?.capacity ?? '…'} parallel requests.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#202C33] p-0.5">
            <button
              type="button"
              onClick={() => setSelectedPool('nova')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                selectedPool === 'nova'
                  ? 'bg-[#00A884] text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Nova (Free ON)
            </button>
            <button
              type="button"
              onClick={() => setSelectedPool('poop')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                selectedPool === 'poop'
                  ? 'bg-amber-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Poop (Free OFF)
            </button>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            disabled={testing || configured.length === 0}
            onClick={() => void runTest()}
            className="px-3 py-1.5 rounded-lg bg-[#00A884] hover:bg-[#008F6F] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlayCircle className="w-3.5 h-3.5" />}
            Test all keys
          </button>
        </div>
      </div>

      <div className="p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        {(pool?.keys ?? []).map((k) => {
          const t = tests[k.slot];
          let status = 'Not set';
          let tone = 'bg-slate-500/10 text-slate-500 dark:text-slate-400';
          if (k.duplicateOfEarlierSlot) {
            status = 'Same as an earlier key';
            tone = 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
          } else if (k.parked) {
            status = `Paused ${k.parkedSeconds}s (${k.parkedReason})`;
            tone = 'bg-red-500/15 text-red-700 dark:text-red-300';
          } else if (k.configured) {
            status = k.activeJobs > 0 ? 'In use' : 'Ready';
            tone = 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
          }
          return (
            <div
              key={k.slot}
              className="p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700/70 space-y-1.5"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-100">Key {k.slot}</span>
                <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${tone}`}>{status}</span>
              </div>
              <code className="block text-[10px] font-mono text-slate-500 dark:text-slate-400">{k.envName}</code>
              {k.configured && (
                <div className="text-[11px] text-slate-600 dark:text-slate-300 space-y-0.5">
                  <div>
                    Active users: <span className="font-mono font-semibold">{k.activeJobs}</span>
                  </div>
                  <div>
                    Requests now: <span className="font-mono font-semibold">{k.requestsInFlight}</span> / {pool?.capacity}
                  </div>
                  <div>
                    Per user: <span className="font-mono font-semibold">{k.requestsPerJob}</span>
                  </div>
                </div>
              )}
              {t && (
                <div
                  className={`text-[11px] font-semibold ${
                    t.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
                  }`}
                  title={t.error || ''}
                >
                  {t.ok ? `Test OK (${(t.ms / 1000).toFixed(1)}s)` : `Test failed: ${(t.error || '').slice(0, 80)}`}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
