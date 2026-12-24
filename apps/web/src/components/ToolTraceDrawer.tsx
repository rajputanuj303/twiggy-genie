"use client";

import { useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, Wrench, XCircle } from "lucide-react";
import type { ToolTraceEntry } from "@/lib/mcpBridge";

interface ToolTraceDrawerProps {
  traces: ToolTraceEntry[];
}

export function ToolTraceDrawer({ traces }: ToolTraceDrawerProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
        <Wrench className="h-3.5 w-3.5" />
        <span>MCP Tool Trace ({traces.length})</span>
      </div>

      {traces.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-800 p-3 text-xs text-slate-500">
          Tool calls from Genie appear here with sanitized arguments, status, and latency.
        </p>
      ) : (
        <div className="space-y-2">
          {[...traces].reverse().map((t) => {
            const isExpanded = expandedId === t.id;
            return (
              <div
                key={t.id}
                className="rounded-lg border border-slate-800 bg-slate-950/70 text-xs"
              >
                <button
                  type="button"
                  onClick={() => setExpandedId(isExpanded ? null : t.id)}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-slate-800/40"
                >
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
                  )}
                  {t.status === "ok" ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                  )}
                  <span className="truncate font-mono font-medium text-slate-200">
                    {t.toolName}
                  </span>
                  <span className="ml-auto shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                    {t.latencyMs}ms
                  </span>
                </button>
                <div className="border-t border-slate-800/80 px-3 py-1.5 text-[11px] text-slate-400">
                  {t.summary}
                </div>
                {isExpanded && (
                  <div className="space-y-2 border-t border-slate-800/80 p-3">
                    <div>
                      <p className="mb-1 text-[10px] uppercase tracking-wide text-slate-500">
                        Sanitized Args
                      </p>
                      <pre className="overflow-x-auto rounded bg-slate-900 p-2 text-[10px] text-slate-300">
                        {JSON.stringify(t.args, null, 2)}
                      </pre>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
