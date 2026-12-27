'use client';

import { Suspense } from 'react';
import { useRouter } from 'next/navigation';
import { useManagerQuery } from '@/hooks/useManagerQuery';
import {
  PageHeader, DataTable, FilterTabs, EmptyState, ErrorState, SkeletonRows,
  formatMoney, timeAgo,
} from '@/components/manager/ui';
import AccountPicker from '@/components/manager/AccountPicker';
import { useUrlState } from '@/components/manager/useUrlState';
import { INBOX_TABS, tasksForTab, tabCounts, ageTone, TASK_TYPE_LABEL } from '@/components/manager/inboxTabs';

const TONE = { neutral: 'm-muted', warn: 'm-warn', bad: 'm-bad' };
const humanize = (s) => String(s || '').replace(/_/g, ' ');

const ORDER_STATUSES = ['placed', 'processing', 'shipped', 'delivered', 'completed', 'cancelled', 'refund_pending', 'refunded'];
const SHIPMENT_STATUSES = ['pending', 'assigned', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'failed', 'cancelled'];

const accountCell = (r) => (
  <span className="flex items-center gap-2.5 min-w-0">
    <span className="m-avatar !size-8 m-fs-12" aria-hidden="true">{(r.account || '?').trim().charAt(0).toUpperCase()}</span>
    <span className="block truncate max-w-[220px] font-semibold" title={r.account}>{r.account || '—'}</span>
  </span>
);
const STATUS_TONE = {
  delivered: 'm-pill-good', completed: 'm-pill-good',
  cancelled: 'm-pill-bad', refunded: 'm-pill-bad', failed: 'm-pill-bad', refund_pending: 'm-pill-warn',
  placed: 'm-pill-warn', pending: 'm-pill-warn',
};
const statusCell = (r) => <span className={`m-pill m-fs-11 !py-0.5 capitalize ${STATUS_TONE[r.status] || 'm-muted'}`}>{humanize(r.status)}</span>;
const ageCell = (r) => <span className={`m-num ${TONE.neutral}`}>{timeAgo(r.at)}</span>;
const byDate = (r) => new Date(r.at).getTime();

const TYPE_DOT = { order: 'bg-amber-500', shipment: 'bg-sky-500', message: 'bg-emerald-500', kyc: 'bg-violet-500', dispute: 'bg-rose-500' };

const QUEUE_COLUMNS = [
  {
    key: 'title',
    header: 'To do',
    mobile: 'primary',
    render: (t) => (
      <span className="flex min-w-0 items-start gap-3">
        <span className={`mt-1.5 size-2.5 shrink-0 rounded-full ${TYPE_DOT[t.type] || 'bg-slate-400'}`} aria-hidden="true" />
        <span className="block min-w-0">
          <span className="block truncate font-semibold">{t.title}</span>
          {t.detail && <span className="block truncate m-fs-12 m-muted">{t.detail}</span>}
          <span className="block m-fs-12 m-muted md:hidden truncate">{t.account}</span>
        </span>
      </span>
    ),
  },
  { key: 'account', header: 'Account', mobile: 'hidden', render: accountCell },
  {
    key: 'at',
    header: 'Waiting',
    align: 'right',
    sortable: true,
    sortValue: byDate,
    mobile: 'meta',
    render: (t) => <span className={`m-num ${TONE[ageTone(t.at)]}`}>{timeAgo(t.at)}</span>,
  },
  {
    key: 'action',
    header: '',
    align: 'right',
    mobile: 'hidden',
    render: (t) => <span className="inline-flex h-8 items-center rounded-full bg-[var(--m-brand)] px-3.5 m-fs-12 font-semibold text-white whitespace-nowrap">{t.action || 'Open'}</span>,
  },
];

const RECENT = {
  orders: {
    path: '/manager/orders',
    statuses: ORDER_STATUSES,
    columns: [
      { key: 'account', header: 'Account', sortable: true, mobile: 'primary', render: accountCell },
      { key: 'status', header: 'Status', sortable: true, mobile: 'secondary', render: statusCell },
      { key: 'total', header: 'Total', align: 'right', sortable: true, mobile: 'meta', render: (o) => `${formatMoney(o.total)} XAF` },
      { key: 'at', header: 'Placed', align: 'right', sortable: true, sortValue: byDate, mobile: 'hidden', render: ageCell },
    ],
    empty: 'No orders in this view.',
  },
  deliveries: {
    path: '/manager/shipments',
    statuses: SHIPMENT_STATUSES,
    columns: [
      { key: 'account', header: 'Account', sortable: true, mobile: 'primary', render: accountCell },
      { key: 'status', header: 'Status', sortable: true, mobile: 'secondary', render: statusCell },
      { key: 'at', header: 'Created', align: 'right', sortable: true, sortValue: byDate, mobile: 'meta', render: ageCell },
    ],
    empty: 'No deliveries in this view.',
  },
  messages: {
    path: '/manager/messages',
    columns: [
      {
        key: 'preview',
        header: 'Message',
        mobile: 'primary',
        render: (m) => (
          <span className={`block truncate max-w-[420px] ${m.unread ? 'font-semibold' : 'm-muted'}`}>{m.preview || '(attachment)'}</span>
        ),
      },
      { key: 'account', header: 'Account', sortable: true, mobile: 'secondary', render: accountCell },
      { key: 'at', header: 'Received', align: 'right', sortable: true, sortValue: byDate, mobile: 'meta', render: ageCell },
    ],
    empty: 'No messages in this view.',
  },
};

function InboxView() {
  const router = useRouter();
  const [url, setUrl] = useUrlState({ tab: 'all', view: 'queue', account: '', status: '', unread: '' });
  const recent = RECENT[url.tab];
  const showRecent = url.view === 'recent' && Boolean(recent);

  const tasks = useManagerQuery('/manager/tasks', url.account ? { account: url.account } : null);
  const recentParams = { account: url.account || undefined, status: url.status || undefined, unread: url.unread || undefined };
  const list = useManagerQuery(recent?.path || '/manager/orders', recentParams, { enabled: showRecent });

  const all = tasks.data || [];
  const counts = tabCounts(all);
  const queue = tasksForTab(all, url.tab);
  const open = (row) => row.href && router.push(row.href);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Inbox"
        subtitle={tasks.data ? (all.length ? `${all.length} waiting across your accounts` : 'Nothing waiting on you') : undefined}
        actions={
          <AccountPicker mode="filter" value={url.account || null} onSelect={(id) => setUrl({ account: id })} />
        }
      />

      <section className="m-card overflow-hidden">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between px-4 py-3 border-b border-[var(--m-border)]">
          <FilterTabs
            label="Inbox"
            value={url.tab}
            onChange={(tab) => setUrl({ tab, status: null, unread: null, view: RECENT[tab] ? url.view : null })}
            tabs={INBOX_TABS.map((t) => ({ value: t.value, label: t.label, count: tasks.data ? counts[t.value] : undefined }))}
          />
          {recent && (
            <div className="flex items-center gap-2">
              {showRecent && recent.statuses && (
                <select
                  value={url.status}
                  onChange={(e) => setUrl({ status: e.target.value })}
                  aria-label="Status"
                  className="m-input capitalize"
                >
                  <option value="">Any status</option>
                  {recent.statuses.map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
                </select>
              )}
              {showRecent && url.tab === 'messages' && (
                <label className="flex items-center gap-2 m-muted h-10 px-2">
                  <input type="checkbox" checked={url.unread === 'true'} onChange={(e) => setUrl({ unread: e.target.checked ? 'true' : null })} />
                  Unread only
                </label>
              )}
              <FilterTabs
                label="View"
                value={url.view}
                onChange={(view) => setUrl({ view, status: null, unread: null })}
                tabs={[{ value: 'queue', label: 'Waiting' }, { value: 'recent', label: 'All recent' }]}
              />
            </div>
          )}
        </div>

        {showRecent ? (
          list.loading ? <SkeletonRows rows={6} />
            : list.error ? <div className="p-4"><ErrorState message={list.error} onRetry={list.refetch} /></div>
            : (
              <DataTable
                columns={recent.columns}
                rows={list.data || []}
                rowKey={(r) => String(r.id)}
                onRowClick={open}
                empty={<EmptyState title={recent.empty} />}
              />
            )
        ) : tasks.loading ? (
          <SkeletonRows rows={6} />
        ) : tasks.error ? (
          <div className="p-4"><ErrorState message={tasks.error} onRetry={tasks.refetch} /></div>
        ) : (
          <DataTable
            columns={QUEUE_COLUMNS}
            rows={queue}
            rowKey={(t) => `${t.type}-${t.id}`}
            onRowClick={open}
            empty={
              <EmptyState
                title={all.length ? 'Nothing here' : 'Inbox zero'}
                description={all.length ? 'No items of this kind are waiting.' : 'Nothing is waiting across your accounts.'}
              />
            }
          />
        )}
      </section>
    </div>
  );
}

export default function InboxPage() {
  return (
    <Suspense fallback={<SkeletonRows rows={6} />}>
      <InboxView />
    </Suspense>
  );
}
