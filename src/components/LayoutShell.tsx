import type { ReactNode } from 'react';
import { Archive, Box, Calculator, Coins, HardDriveDownload, Package } from 'lucide-react';
import type { WorkspaceTab } from '../types/cargo';
import { OfflineBanner, PWAInstallButton } from './PWAInstallButton';

interface LayoutShellProps {
  activeTab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
  totalCbmLabel: string;
  ratesConfigured: boolean;
  storagePersistedLabel?: string;
  children: ReactNode;
}

interface NavItem {
  id: WorkspaceTab;
  label: string;
  shortLabel: string;
  icon: typeof Calculator;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'calculator', label: 'Поставки', shortLabel: 'Поставки', icon: Calculator },
  { id: 'catalog', label: 'Справочники', shortLabel: 'Каталог', icon: Package },
  { id: 'cbm', label: 'Объём CBM', shortLabel: 'CBM', icon: Box },
  { id: 'rates', label: 'Курсы валют', shortLabel: 'Валюты', icon: Coins },
  { id: 'archive', label: 'Архив расчётов', shortLabel: 'Архив', icon: Archive },
  { id: 'backup', label: 'Экспорт и копия', shortLabel: 'Экспорт', icon: HardDriveDownload },
];

const TAB_TITLES: Record<WorkspaceTab, string> = {
  calculator: 'Поставки и расчёт себестоимости',
  catalog: 'Справочники (товары, поставщики, категории)',
  cbm: 'Расчёт объёма (CBM)',
  rates: 'Курсы валют (CNY · USD · UZS)',
  archive: 'Архив расчётов',
  backup: 'Резервное копирование и экспорт',
};

export function LayoutShell({
  activeTab,
  onTabChange,
  totalCbmLabel,
  ratesConfigured,
  storagePersistedLabel,
  children,
}: LayoutShellProps) {
  const activeNavItem = NAV_ITEMS.find((item) => item.id === activeTab);

  return (
    <div className="min-h-screen bg-[#0B0B0C] text-[#F2F0EB] flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-[#131315] border-r border-[#27272B]">
        <div className="h-14 flex items-center px-6 border-b border-[#27272B]">
          <button
            type="button"
            onClick={() => onTabChange('calculator')}
            className="text-[15px] font-semibold tracking-tight text-[#F2F0EB] hover:text-[#B89A62] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B89A62] rounded"
          >
            Cargo Calculator
          </button>
        </div>

        <nav aria-label="Основная навигация" className="flex-1 px-3 py-5 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onTabChange(item.id)}
                className={`w-full min-h-[44px] flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors duration-150 whitespace-nowrap ${
                  isActive
                    ? 'bg-[#222225] text-[#F2F0EB]'
                    : 'text-[#929292] hover:text-[#F2F0EB] hover:bg-[#1C1C1F]'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 transition-colors ${
                    isActive ? 'text-[#B89A62]' : 'text-[#737378]'
                  }`}
                  strokeWidth={isActive ? 2 : 1.75}
                />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="px-6 py-4 border-t border-[#27272B] text-xs text-[#929292] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span>Маршрут</span>
            <span className="font-medium text-[#D6D3CD]">Китай → Узбекистан</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span>Черновик CBM</span>
            <span className="font-mono tabular-nums text-[#F2F0EB]">{totalCbmLabel}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span>Курсы валют</span>
            <span className={ratesConfigured ? 'font-medium text-[#6FA67E]' : 'text-[#C99D55]'}>
              {ratesConfigured ? 'Заданы' : 'Не заданы'}
            </span>
          </div>
          {storagePersistedLabel && (
            <div className="flex items-center justify-between gap-2">
              <span>Хранилище</span>
              <span className="text-[#B5B3AE] truncate">{storagePersistedLabel}</span>
            </div>
          )}
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        <OfflineBanner />

        {/* Desktop Header */}
        <header className="hidden lg:flex items-center justify-between gap-8 h-14 px-8 bg-[#0B0B0C]/90 backdrop-blur-md border-b border-[#27272B] sticky top-0 z-20">
          <div className="flex items-center gap-2.5 text-sm text-[#929292] min-w-0">
            <span className="whitespace-nowrap">Рабочая область</span>
            <span aria-hidden="true" className="text-[#45454D]">
              /
            </span>
            <h1 className="font-medium text-[#F2F0EB] truncate">{TAB_TITLES[activeTab]}</h1>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => onTabChange(activeTab === 'rates' ? 'calculator' : 'rates')}
              className="min-h-[38px] px-4 py-1.5 text-xs font-medium rounded-lg border border-[#323238] bg-[#171719] text-[#D6D3CD] hover:border-[#B89A62]/60 hover:text-[#F2F0EB] transition-colors whitespace-nowrap shrink-0"
            >
              {activeTab === 'rates' ? 'К расчёту' : 'Курсы валют'}
            </button>
          </div>
        </header>

        {/* Mobile Compact Header */}
        <header className="lg:hidden sticky top-0 z-30 h-11 px-3.5 bg-[#131315]/95 backdrop-blur-md border-b border-[#27272B] flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onTabChange('calculator')}
            className="text-[13px] font-semibold tracking-tight text-[#F2F0EB] whitespace-nowrap shrink-0"
          >
            Cargo Calculator
          </button>
          <div className="flex items-center gap-2 min-w-0">
            <PWAInstallButton />
            <span className="text-xs font-medium text-[#929292] truncate">
              {activeNavItem?.shortLabel ?? TAB_TITLES[activeTab]}
            </span>
          </div>
        </header>

        {/* Scrollable Viewport */}
        <main className="flex-1 w-full max-w-7xl mx-auto px-3.5 py-3.5 sm:px-6 sm:py-5 lg:px-8 lg:py-8 pb-20 lg:pb-12">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Мобильная навигация"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#131315]/95 backdrop-blur-md border-t border-[#27272B] pb-safe"
      >
        <div className="grid grid-cols-6 h-14">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onTabChange(item.id)}
                className={`min-h-[44px] flex flex-col items-center justify-center gap-1 px-0.5 transition-colors ${
                  isActive ? 'text-[#B89A62]' : 'text-[#848489] active:text-[#F2F0EB]'
                }`}
              >
                <Icon className="w-[19px] h-[19px] shrink-0" strokeWidth={isActive ? 2.1 : 1.65} />
                <span className="text-[10px] font-medium leading-none whitespace-nowrap truncate max-w-full">
                  {item.shortLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
