"use client";

import { Moon, Sun } from 'lucide-react';
import { useAuthStore } from '@/hooks/useAuth';
import { useTheme } from '@/context/ThemeContext';
import { TABS } from './constants';
import { usePathname, useRouter } from 'next/navigation';
import { accountHref } from './accountHref';
import { useLanguage } from '@/context/LanguageContext';

export default function AccountSidebar({ activeTab, onTabChange }) {
  const { user } = useAuthStore();
  const { theme, toggleTheme } = useTheme();
  const { t } = useLanguage();
  const router = useRouter();
  const pathname = usePathname();

  const filteredTabs = TABS.filter((t) => t.roles.includes(user?.role || 'customer'));
  const groupedTabs = [
    ['Account', ['general', 'addresses', 'my-managers']],
    ['Shopping & business', ['store', 'orders', 'wishlist']],
    ['Connections', ['audience', 'network']],
    ['Security & access', ['kyc', 'security', 'close-account']],
    ['Preferences', ['notifications', 'install']],
  ].flatMap(([group, ids]) => filteredTabs.filter(tab => ids.includes(tab.id)).map((tab, index) => ({ ...tab, groupStart: index === 0 ? group : null })));

  const handleTabClick = (tabId) => {
    if (onTabChange) {
      onTabChange(tabId);
    } else {
      router.push(accountHref(pathname, { tab: tabId }));
    }
  };

  return (
    <div className="aura-sidebar lg:col-span-1">
      {/* ── Mobile: horizontal scrollable tab bar (store-page style) ── */}
      <div className="flex lg:hidden items-center gap-2 overflow-x-auto pb-1 no-scrollbar px-1">
        {filteredTabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => handleTabClick(tab.id)}
              className={`${tab.webOnly ? "web-only " : ""}shrink-0 h-10 px-5 flex items-center gap-2 rounded-full border transition-all active:scale-97 ${
                isActive
                  ? 'bg-[var(--text-primary)] border-[var(--text-primary)] text-[var(--bg-primary)] shadow-md'
                  : 'bg-[var(--bg-primary)] text-[var(--text-secondary)] border-[var(--glass-border)] hover:border-[var(--accent)]/40 hover:text-[var(--text-primary)]'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span className="text-fs-13 font-semibold whitespace-nowrap">{t(`tabs.${tab.id}`, tab.label)}</span>
            </button>
          );
        })}
        {/* Theme toggle — icon only */}
        <button
          onClick={toggleTheme}
          className="shrink-0 h-10 w-10 flex items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--bg-primary)] text-[var(--text-secondary)] transition-all hover:border-[var(--accent)]/40 hover:text-[var(--accent)] active:scale-97"
        >
          {theme === 'dark' ? (
            <Moon className="w-3.5 h-3.5" />
          ) : (
            <Sun className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      {/* ── Desktop: vertical sticky list ── */}
      <div className="hidden lg:block sticky top-6 space-y-1.5">
        {/* Theme toggle chip */}
        <button
          onClick={toggleTheme}
          className="w-full flex items-center gap-3 px-3 py-2.5 rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-primary)]/60 hover:bg-[var(--bg-secondary)]/60 transition-all text-[var(--text-secondary)] hover:text-[var(--text-primary)] group"
        >
          <div className="size-7 rounded-xl bg-[var(--accent)]/10 flex items-center justify-center shrink-0 group-hover:bg-[var(--accent)]/20 transition-colors">
            {theme === 'dark' ? (
              <Moon className="w-3.5 h-3.5 text-[var(--accent)]" />
            ) : (
              <Sun className="w-3.5 h-3.5 text-[var(--accent)]" />
            )}
          </div>
          <span className="text-fs-13 font-semibold tracking-tight">
            {theme === 'dark' ? 'Dark Mode' : 'Light Mode'}
          </span>
        </button>

        <nav aria-label="Account navigation" className="space-y-1">
          {groupedTabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <div key={tab.id} className={tab.webOnly ? "web-only" : undefined}>
                {tab.groupStart && <p className="px-3 pt-5 pb-2 text-fs-11 font-medium text-[var(--text-secondary)] opacity-60">{t('nav.sections.' + tab.groupStart.toLowerCase().replace(/[^a-z]+/g, '_'), tab.groupStart)}</p>}
              <button
                aria-current={isActive ? 'page' : undefined}
                onClick={() => handleTabClick(tab.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-2xl transition-all text-left group ${
                  isActive
                    ? 'bg-[var(--accent)] text-white shadow-lg shadow-[var(--accent)]/25'
                    : 'hover:bg-[var(--bg-secondary)]/60 text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <div className={`size-7 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
                  isActive ? 'bg-white/20' : 'bg-[var(--accent)]/10 group-hover:bg-[var(--accent)]/20'
                }`}>
                  <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-white' : 'text-[var(--accent)]'}`} />
                </div>
                <span className="text-fs-13 font-semibold tracking-tight">{t(`tabs.${tab.id}`, tab.label)}</span>
              </button>
              </div>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
