import { listen, type EventCallback, type UnlistenFn } from "@tauri-apps/api/event";

/**
 * 安全的异步 Tauri 事件订阅封装：若在 `listen()` Promise resolve 之前调用清理函数，
 * resolve 后会立即执行 `unlisten()`，防止组件快速卸载导致的监听器泄漏。
 *
 * Safe async Tauri event subscription wrapper: if cleanup runs before `listen()`
 * resolves, the resolved `UnlistenFn` is invoked immediately to prevent leaks.
 */
export function listenSafe<T>(
  event: string,
  handler: EventCallback<T>,
  listenImpl: typeof listen = listen,
): () => void {
  let disposed = false;
  let unlisten: UnlistenFn | null = null;

  void listenImpl<T>(event, handler).then((fn) => {
    if (disposed) {
      fn();
    } else {
      unlisten = fn;
    }
  });

  return () => {
    disposed = true;
    if (unlisten) {
      unlisten();
      unlisten = null;
    }
  };
}
