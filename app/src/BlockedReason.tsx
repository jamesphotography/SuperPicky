/**
 * 工作台文件夹标签里的「为什么不能选片」：原样显示引擎给出的原因，占标签的一整行。
 * 引擎的文案为对话框排版，段落间有空行；这里去掉空行，标签不会太高。
 *
 * Why a folder in the workbench cannot be culled: the engine's own reason, on a row of its own
 * inside the folder's chip. The engine spaces its text for a dialog, so blank lines are dropped here.
 *
 * @param message 引擎 `plan.blocked.message` / The engine's `plan.blocked.message`.
 */
export function BlockedReason({ message }: { message: string }) {
  return (
    <span role="alert" className="basis-full text-2xs whitespace-pre-wrap wrap-anywhere">
      {message.replace(/\n{2,}/g, "\n")}
    </span>
  );
}
