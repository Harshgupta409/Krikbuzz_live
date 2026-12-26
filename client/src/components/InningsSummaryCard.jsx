export default function InningsSummaryCard({ summaries }) {
  if (!Array.isArray(summaries) || summaries.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="Innings summary"
      role="status"
      aria-live="polite"
      className="space-y-3"
    >
      {summaries.map((item) => {
        const isAi = item.source === 'ai';
        const highlights = Array.isArray(item.highlights) ? item.highlights : [];
        return (
          <div
            key={item.innings}
            className="rounded-xl border border-emerald-500/30 bg-slate-900/80 p-3 sm:p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="min-w-0 break-words text-xs font-semibold uppercase tracking-wider text-emerald-300">
                {item.title || `Innings ${item.innings} Summary`}
              </h2>
              <span
                className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-medium ${
                  isAi
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-slate-700/80 text-slate-200'
                }`}
              >
                {isAi ? 'AI · SQL-grounded' : 'SQL summary'}
              </span>
            </div>

            <ul className="mt-2.5 list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-slate-200">
              {highlights.map((line, idx) => (
                <li key={idx} className="break-words">
                  {line}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
