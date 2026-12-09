import { ConfirmQueue } from "./PendingQueue";

export function PendingTab(props: {
  onChanged: () => void;
  blocked?: boolean;
  onKeysActive?: (on: boolean) => void;
}) {
  return <ConfirmQueue {...props} />;
}
