import { open } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';

const compact = (text: string, limit = 500) => text.replace(/\s+/g, ' ').trim().slice(0, limit);

const agyFileTools = new Set([
  'write_to_file', 'write_file', 'replace_file_content', 'multi_replace_file_content',
  'edit_file', 'sed_file', 'notebook_edit',
]);

function firstString(record: Record<string, unknown> | undefined, keys: string[]): string | undefined {
  if (!record || typeof record !== 'object') return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}

/** Stateful line parser so incremental streaming text deltas (e.g. agy) are emitted once per step. */
export function createProgressFormatter(): (line: string) => string[] {
  const stepText = new Map<number, string>();
  return (line: string): string[] => {
    let event;
    try { event = JSON.parse(line); }
    catch { return line.trim() ? [`CLI: ${compact(line)}`] : []; }
    if (!event || typeof event !== 'object') return [];
    const item = event.item;
    if (event.type === 'item.completed' && item?.type === 'agent_message' && typeof item.text === 'string') return [compact(item.text, 2000)];
    if (item?.type === 'command_execution') {
      if (event.type === 'item.started') return [`実行: ${compact(item.command ?? '')}`];
      if (event.type === 'item.completed') return [`コマンド${item.status === 'failed' ? '失敗' : '完了'}${item.exit_code != null ? ` (exit ${item.exit_code})` : ''}: ${compact(item.command ?? '', 250)}`];
    }
    if (event.type === 'item.completed' && item?.type === 'file_change') {
      return [`ファイル変更: ${(item.changes ?? []).map((change: { path: string }) => change.path).join(', ')}`];
    }
    if (event.type === 'item.started' && item?.type === 'mcp_tool_call') return [`ツール: ${item.server ?? ''}/${item.tool ?? ''}`];
    if (event.type === 'turn.started') return ['AI が作業を開始しました'];
    if (event.type === 'turn.completed') return ['AI の応答が完了しました'];
    if (event.type === 'error' || event.type === 'turn.failed') return [`エラー: ${compact(event.message ?? event.error?.message ?? line)}`];
    // Claude --output-format stream-json --verbose
    if (event.type === 'assistant') {
      return (event.message?.content ?? []).flatMap((block: { type: string; text?: string; name?: string; input?: { command?: string; file_path?: string } }) => {
        if (block.type === 'text' && block.text) return [compact(block.text, 2000)];
        if (block.type === 'tool_use') return [`ツール: ${block.name ?? ''} ${compact(block.input?.command ?? block.input?.file_path ?? '')}`];
        return [];
      });
    }
    if (event.type === 'result') return [event.is_error ? `AI エラー: ${compact(event.result ?? line)}` : 'AI の応答が完了しました'];
    // Antigravity (agy) --output-format stream-json
    if (event.event === 'init') return ['AI が作業を開始しました'];
    if (event.event === 'step_update' && event.step_update && typeof event.step_update === 'object') {
      const step = event.step_update as {
        step_index?: number;
        state?: string;
        step_type?: string;
        tool_name?: string;
        text_delta?: string;
        tool_info?: { name?: string; parameters?: Record<string, unknown>; output?: string; error?: { type?: string; message?: string } };
      };
      if (step.step_type === 'agent_response') {
        const index = typeof step.step_index === 'number' ? step.step_index : -1;
        if (typeof step.text_delta === 'string' && step.text_delta) {
          const prev = stepText.get(index) ?? '';
          if (prev.length < 4000) stepText.set(index, prev + step.text_delta);
        }
        if (step.state === 'DONE') {
          const text = stepText.get(index) ?? '';
          stepText.delete(index);
          const trimmed = compact(text, 2000);
          return trimmed ? [trimmed] : [];
        }
        return [];
      }
      if (step.step_type === 'tool') {
        const toolName = step.tool_name ?? step.tool_info?.name ?? '';
        const target = firstString(step.tool_info?.parameters, [
          'CommandLine', 'Path', 'TargetFile', 'AbsolutePath', 'DirectoryPath', 'SearchPath', 'Query', 'Url', 'command', 'file_path', 'path',
        ]);
        if (step.state === 'ACTIVE') {
          if (toolName === 'run_command') return [`実行: ${compact(target ?? '')}`];
          return [`ツール: ${toolName}${target ? ` ${compact(target)}` : ''}`];
        }
        if (step.state === 'DONE') {
          if (step.tool_info?.error) {
            return [`ツール失敗: ${toolName} ${compact(step.tool_info.error.message ?? step.tool_info.error.type ?? '')}`.trim()];
          }
          if (toolName === 'run_command') {
            const exitMatch = typeof step.tool_info?.output === 'string' ? /Command exited with code (\d+)\./.exec(step.tool_info.output) : null;
            const exitCode = exitMatch ? Number(exitMatch[1]) : undefined;
            return [`コマンド${exitCode !== undefined && exitCode !== 0 ? '失敗' : '完了'}${exitCode !== undefined ? ` (exit ${exitCode})` : ''}: ${compact(target ?? '', 250)}`];
          }
          if (agyFileTools.has(toolName) && target) return [`ファイル変更: ${target}`];
        }
      }
      return [];
    }
    if (event.event === 'result' && event.result && typeof event.result === 'object') {
      const result = event.result as { status?: string; error?: string };
      return [result.status === 'SUCCESS' ? 'AI の応答が完了しました' : `AI エラー: ${compact(result.error ?? result.status ?? line)}`];
    }
    return [];
  };
}

// Display summaries, not raw JSON, reasoning, or potentially enormous tool output.
export function progressMessages(line: string): string[] {
  return createProgressFormatter()(line);
}

/** Observe the same append-only log used by command(), without changing child stdio. */
export async function followProgress(path: string, emit: (message: string) => void) {
  const file = await open(path, 'a+', 0o600);
  let offset = (await file.stat()).size;
  let pending = '';
  const decoder = new StringDecoder('utf8');
  let lastActivity = Date.now();
  let latest = 'AI の応答待ち';
  const format = createProgressFormatter();
  const report = (line: string) => {
    for (const message of format(line)) { latest = message; emit(message); }
  };
  const read = async () => {
    const end = (await file.stat()).size;
    while (offset < end) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, end - offset));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
      if (!bytesRead) break;
      offset += bytesRead;
      lastActivity = Date.now();
      pending += decoder.write(chunk.subarray(0, bytesRead));
      let newline;
      while ((newline = pending.indexOf('\n')) !== -1) {
        report(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
      }
    }
  };
  // Serialize reads so slow disks never cause duplicate or out-of-order output.
  let reading = Promise.resolve();
  let warned = false;
  const timer = setInterval(() => {
    reading = reading.then(read).catch(error => {
      if (!warned) { emit(`進捗ログの読み取りに失敗: ${String(error)}`); warned = true; }
    });
  }, 500);
  const started = Date.now();
  const heartbeat = setInterval(() => {
    emit(`実行中 ${Math.floor((Date.now() - started) / 60_000)}分 / ログ更新 ${Math.floor((Date.now() - lastActivity) / 1000)}秒前 / 直近: ${compact(latest, 200)}`);
  }, 60_000);
  return {
    async close() {
      clearInterval(timer);
      clearInterval(heartbeat);
      try {
        await reading;
        await read();
        pending += decoder.end();
        if (pending.trim()) report(pending);
      } finally { await file.close(); }
    },
  };
}
