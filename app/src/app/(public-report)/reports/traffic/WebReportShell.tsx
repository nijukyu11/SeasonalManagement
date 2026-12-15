import type { ReactNode } from 'react';

export default function WebReportShell({ children }: { children: ReactNode }) {
  return (
    <div id="traffic-report-root" className="flex min-h-dvh flex-col bg-[#f9f9fd] text-[#1a1c1f]">
      <header className="border-b border-white/10 bg-[#081322] text-white">
        <div className="mx-auto flex min-h-14 max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6 lg:px-8">
          <div className="flex items-center gap-4">
            <a href="/reports/traffic" className="report-focus inline-flex items-center gap-2 rounded-md text-sm font-bold tracking-tight text-white">
              <span className="inline-flex size-6 items-center justify-center rounded bg-[#2c5282] text-xs font-extrabold text-white">A</span>
              <span>AHT · Báo cáo sản lượng</span>
            </a>
            <nav aria-label="Điều hướng báo cáo công khai" className="flex items-center gap-1">
              <a
                href="/reports/traffic"
                aria-current="page"
                className="report-focus rounded-md bg-white/12 px-2.5 py-1.5 text-xs font-semibold text-white"
              >
                Sản lượng khai thác
              </a>
              <a
                href="/reports/traffic/dashboard"
                className="report-focus rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-white/10 hover:text-white"
              >
                KPI khách năm ↗
              </a>
            </nav>
          </div>
          <div id="report-header-meta-slot" className="flex items-center gap-2.5 text-xs text-slate-300" />
        </div>
      </header>
      <main className="flex-1">{children}</main>
      <footer className="mt-auto border-t border-[#d7e0e8] bg-white">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 py-5 text-xs text-[#526274] sm:px-6 lg:px-8">
          <span>Ngày khai thác được tính từ 05:00 đến 04:59 theo giờ Việt Nam (Asia/Ho_Chi_Minh).</span>
          <span>Báo cáo công khai · AHT Operations</span>
        </div>
      </footer>
    </div>
  );
}
