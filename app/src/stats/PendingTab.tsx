import { ConfirmQueue } from "./PendingQueue";

export function PendingTab(props: {
  onChanged: () => void;
  blocked?: boolean;
  onKeysActive?: (on: boolean, selection: boolean) => void;
  dataVersion?: number;
}) {
  return <ConfirmQueue {...props} />;
}
