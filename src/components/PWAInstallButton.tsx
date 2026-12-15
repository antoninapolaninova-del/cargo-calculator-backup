import { Download, WifiOff } from 'lucide-react';
import { useState } from 'react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="min-h-[30px] lg:min-h-[38px] inline-flex items-center gap-1.5 lg:gap-2 rounded-lg bg-[#B89A62] px-2.5 lg:px-3.5 py-1 lg:py-1.5 text-[11px] lg:text-xs font-semibold text-[#0B0B0C] hover:bg-[#C8AA72] transition-colors whitespace-nowrap shrink-0"
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span className="sm:hidden">Установить</span>
        <span className="hidden sm:inline">Установить PWA</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="min-h-[30px] lg:min-h-[38px] inline-flex items-center gap-1.5 lg:gap-2 rounded-lg border border-[#34343A] bg-[#222225] px-2.5 lg:px-3 py-1 lg:py-1.5 text-[11px] lg:text-xs font-medium text-[#F2F0EB] hover:bg-[#2B2B30] whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5 text-[#B89A62] shrink-0" />
          <span>На экран Домой</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
            <div className="w-full max-w-sm rounded-xl bg-[#171719] p-6 border border-[#2E2E33] space-y-4">
              <h3 className="text-base font-semibold text-[#F2F0EB]">
                Установка на iPhone / iPad
              </h3>
              <p className="text-sm text-[#B5B3AE] leading-relaxed">
                1. Нажмите кнопку <strong className="text-[#F2F0EB]">Поделиться</strong> на панели
                Safari.
                <br />
                2. Выберите пункт <strong className="text-[#F2F0EB]">На экран «Домой»</strong>.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="cc-btn-primary w-full"
              >
                Закрыть
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}

export function OfflineBanner() {
  const isOnline = useOnlineStatus();

  if (isOnline) {
    return null;
  }

  return (
    <div
      role="status"
      className="bg-[#C99D55]/12 border-b border-[#C99D55]/30 px-4 py-2 text-xs text-[#EAD1A3] flex items-center justify-center gap-2"
    >
      <WifiOff className="w-3.5 h-3.5 text-[#C99D55] shrink-0" />
      <span>Автономный режим — используются локально сохранённые данные</span>
    </div>
  );
}
