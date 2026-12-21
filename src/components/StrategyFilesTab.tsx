import React, { useMemo, useState } from 'react';
import { Copy, Download, Terminal } from 'lucide-react';
import { generatePythonStrategyBundle } from '../quant/pythonTemplates';
import { BacktestConfig } from '../quant/types';

interface StrategyFilesTabProps {
  config: BacktestConfig;
}

export const StrategyFilesTab: React.FC<StrategyFilesTabProps> = ({
  config,
}) => {
  const files = useMemo(() => generatePythonStrategyBundle(config), [config]);
  const [selectedName, setSelectedName] = useState(files[0].filename);
  const [copiedFile, setCopiedFile] = useState<string | null>(null);

  const activeFile =
    files.find((f) => f.filename === selectedName) ?? files[0];

  const downloadFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadAll = () => {
    // Generate a single self-extracting shell installer containing all 7 files cleanly
    const parts = files
      .map(
        (f) =>
          `cat << 'EOF_APEXQUANT_${f.filename.replace(/[^a-zA-Z0-9]/g, '_')}' > "${f.filename}"\n${f.content}\nEOF_APEXQUANT_${f.filename.replace(/[^a-zA-Z0-9]/g, '_')}`
      )
      .join('\n\n');
    const installer = `#!/usr/bin/env bash\n# ApexQuant 一键部署全部每日自动运行策略文件\nset -euo pipefail\nmkdir -p apexquant_strategy && cd apexquant_strategy\n\n${parts}\n\nchmod +x run_daily.sh\necho "已生成全部 7 个每日自动运行策略文件。运行 ./run_daily.sh 即可安装依赖并配置15:35定时任务。"\n`;
    downloadFile('deploy_apexquant_strategy.sh', installer);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopiedFile(activeFile.filename);
      setTimeout(() => setCopiedFile(null), 2000);
    } catch {
      setCopiedFile(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            每日收盘自动运行 Python 生产策略代码库 (AkShare + Scikit-Learn + QMT/Webhook)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            所有脚本参数已实时同步您当前看板中的风控阈值与动量周期，部署至本地或云服务器后可每日 15:35 自动拉取行情并推送指令。
          </p>
        </div>

        <button
          type="button"
          onClick={handleDownloadAll}
          className="px-4 py-2 text-xs font-medium rounded-md bg-blue-700 text-white hover:bg-blue-800 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          一键下载完整策略部署包 (.sh)
        </button>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* File List */}
        <div className="xl:col-span-4 bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
          {files.map((f) => {
            const active = f.filename === activeFile.filename;
            return (
              <button
                key={f.filename}
                type="button"
                onClick={() => setSelectedName(f.filename)}
                className={`w-full text-left p-4 transition-colors ${
                  active ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`text-xs font-mono font-semibold ${
                      active ? 'text-blue-800' : 'text-slate-900'
                    }`}
                  >
                    {f.filename}
                  </span>
                  <span className="text-[11px] font-mono text-slate-400">
                    {f.language}
                  </span>
                </div>
                <div className="text-xs font-medium text-slate-800 mt-1">
                  {f.title}
                </div>
                <div className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                  {f.description}
                </div>
              </button>
            );
          })}
        </div>

        {/* Code Viewer */}
        <div className="xl:col-span-8 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 bg-slate-50">
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-slate-500" />
              <span className="text-xs font-mono font-semibold text-slate-900">
                {activeFile.filename}
              </span>
              <span className="text-xs text-slate-500 hidden sm:inline">
                · {activeFile.title}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopy}
                className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <Copy className="w-3.5 h-3.5" />
                {copiedFile === activeFile.filename ? '已复制' : '复制代码'}
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadFile(activeFile.filename, activeFile.content)
                }
                className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                下载此文件
              </button>
            </div>
          </div>

          <pre className="p-4 text-xs font-mono text-slate-800 bg-white overflow-x-auto max-h-[560px] leading-relaxed">
            <code>{activeFile.content}</code>
          </pre>
        </div>
      </div>
    </div>
  );
};
