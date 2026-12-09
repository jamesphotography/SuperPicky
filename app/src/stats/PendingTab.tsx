import { ConfirmQueue } from "./PendingQueue";

export function PendingTab({ onChanged }: { onChanged: () => void }) {
  return <ConfirmQueue onChanged={onChanged} />;
}
